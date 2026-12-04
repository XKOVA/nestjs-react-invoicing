import {
  Catch,
  HttpException,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import pg from 'pg';
import { ZodError } from 'zod';
import { XKOVAApiError } from '@xkova/sdk';
import { isXKOVAMemberSessionTerminalError } from '@xkova/sdk/member-bff';
import { LocalLockTimeoutError } from '../persistence/local-lock.js';
import { isWalletMonitoringNotReady } from './wallet-readiness.js';

/** PostgreSQL classes that mean local capacity or a bounded local wait, not a failed upstream operation. */
const LOCAL_DATABASE_CODES = new Set([
  '55P03', // lock_not_available (lock_timeout)
  '57014', // query_canceled (statement_timeout)
  '53300', // too_many_connections
  '40P01', // deadlock_detected
  '57P01', // admin_shutdown
  '57P02', // crash_shutdown
  '57P03', // cannot_connect_now
]);
const POOL_TIMEOUT_MESSAGES = new Set([
  'timeout exceeded when trying to connect',
  'Connection terminated due to connection timeout',
]);
const SAFE_CODE = /^[A-Za-z0-9_.-]{1,80}$/;
const SAFE_CORRELATION = /^[A-Za-z0-9_-]{1,80}$/;

export const LOCAL_FAILURE_MESSAGE =
  'The application could not reach its local state in time. Wait a moment, refresh the existing state, then retry.';
export const UPSTREAM_FAILURE_MESSAGE =
  'The upstream operation could not be verified. Refresh the existing state before retrying.';

/** True only for starter-side pool, lock and statement bounds. */
export function isLocalCapacityFailure(error: unknown): boolean {
  if (error instanceof LocalLockTimeoutError) return true;
  if (error instanceof pg.DatabaseError)
    return (
      !!error.code &&
      (LOCAL_DATABASE_CODES.has(error.code) || error.code.startsWith('08'))
    );
  return error instanceof Error && POOL_TIMEOUT_MESSAGES.has(error.message);
}

/** Bounded, nonsecret classification. Never includes messages, bodies, headers, cookies or tokens. */
export function describeFailure(error: unknown) {
  const errorClass =
    error instanceof Error ? error.constructor.name || 'Error' : typeof error;
  const raw =
    error instanceof XKOVAApiError
      ? error.code
      : error instanceof LocalLockTimeoutError ||
          error instanceof MemberSessionEndedError
        ? error.code
        : error instanceof pg.DatabaseError
          ? error.code
          : error instanceof Error && POOL_TIMEOUT_MESSAGES.has(error.message)
            ? 'pool_connect_timeout'
            : undefined;
  return {
    errorClass: SAFE_CODE.test(errorClass) ? errorClass : 'Unknown',
    ...(raw && SAFE_CODE.test(raw) ? { code: raw } : {}),
    ...(error instanceof XKOVAApiError
      ? {
          upstreamStatus: error.status,
          ...(SAFE_CORRELATION.test(error.correlationId ?? '')
            ? { correlationId: error.correlationId }
            : {}),
        }
      : {}),
  };
}

export const SESSION_ENDED_MESSAGE = 'Your session ended. Sign in again.';
export const UPSTREAM_UNAVAILABLE_MESSAGE =
  'This information is temporarily unavailable. Wait before refreshing.';

/**
 * The XKOVA member session behind this browser session has ended and cannot be extended: XKOVA refused
 * it during resolution or refresh, a refresh reported no time left, or its known expiry has passed.
 * A customer-OIDC session lasts only as long as the provider ID token that created it. The member must
 * sign in with the provider again. Mapped to 401 SESSION_ENDED, never to an upstream 502.
 */
export class MemberSessionEndedError extends Error {
  readonly code = 'member_session_ended';
  constructor() {
    super('The member session ended');
    this.name = 'MemberSessionEndedError';
  }
}

/**
 * XKOVA rejected the member session itself (revoked, expired, replayed or inactive), or it has ended.
 * Uses the published SDK classifier rather than matching codes or message text; principal, network
 * and server failures are not session ends.
 */
export function isUpstreamSessionFailure(error: unknown) {
  return (
    error instanceof MemberSessionEndedError ||
    isXKOVAMemberSessionTerminalError(error)
  );
}

export const WALLET_MONITORING_NOT_READY_MESSAGE =
  'Your wallet on this chain is still catching up, so nothing was submitted. Wait until wallet readiness shows this chain ready, then retry the same action.';
/** Used when XKOVA omits a usable Retry-After; matches the platform's documented short wait. */
const WALLET_MONITORING_DEFAULT_RETRY_AFTER = '5';

/**
 * Inside a mutation's catch block: rethrows refusals that are definite rather than ambiguous, so the
 * error filter can answer them precisely. A terminal member-session error becomes 401 SESSION_ENDED; a
 * `wallet_monitoring_not_ready` refusal becomes 503 WALLET_MONITORING_NOT_READY with Retry-After.
 * Callers keep their retained operation key either way. Returns normally for every other error.
 */
export function rethrowDefiniteRefusal(error: unknown) {
  if (isUpstreamSessionFailure(error) || isWalletMonitoringNotReady(error))
    throw error;
}

const CLIENT_ABORTED = Symbol('clientAborted');
/**
 * Records when the browser closes the connection before this response finished (the member left the
 * page or the browser aborted the request). Register once per request, before any handler runs.
 */
export function trackClientAbort(request: Request, response: Response) {
  response.once('close', () => {
    if (!response.writableFinished)
      (request as unknown as Record<symbol, boolean>)[CLIENT_ABORTED] = true;
  });
}
/** True when nobody is waiting for this response any more, so a late failure is not an upstream fault to report. */
export function isClientAborted(request: Request) {
  return (
    (request as unknown as Record<symbol, boolean | undefined>)[
      CLIENT_ABORTED
    ] === true || request.socket?.destroyed === true
  );
}

/** Platform pass-through availability failure; its Retry-After is forwarded only when well formed. */
export function isUpstreamUnavailable(error: unknown) {
  return (
    error instanceof XKOVAApiError &&
    error.status === 503 &&
    error.code === 'service_unavailable'
  );
}
export function validRetryAfter(value: string | undefined) {
  return value &&
    (/^\d{1,10}$/.test(value) ||
      (Number.isFinite(Date.parse(value)) &&
        new Date(value).toUTCString() === value))
    ? value
    : undefined;
}

/**
 * Maps errors to bounded public responses and writes one structured line per failed request.
 * Local capacity failures are 503 and retryable. An upstream member-session rejection is 401: the
 * `endSession` hook deletes the local session and its validation reuse and returns the cleared cookie.
 * A locally detected session end (`MemberSessionEndedError`) is the same 401 SESSION_ENDED.
 * A platform service_unavailable is 503. A `wallet_monitoring_not_ready` refusal is 503
 * WALLET_MONITORING_NOT_READY with Retry-After; the BFF never retries the mutation itself.
 * Other non-HTTP errors keep the upstream 502 message.
 * A failure that arrives after the browser abandoned the request is logged as `request_abandoned`
 * (`failure: client_aborted`) and sends nothing; it is never reported as an upstream 502.
 */
@Catch()
export class SandboxErrors implements ExceptionFilter {
  constructor(
    private readonly write: (line: string) => void = (line) =>
      process.stderr.write(line),
    private readonly endSession?: (
      cookie: string | undefined,
    ) => Promise<string | undefined>,
  ) {}
  async catch(error: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const response = http.getResponse<Response>();
    const request = http.getRequest<Request>();
    const local = isLocalCapacityFailure(error);
    const ended = isUpstreamSessionFailure(error);
    const unavailable = isUpstreamUnavailable(error);
    const monitoring = isWalletMonitoringNotReady(error);
    const requestId = response.getHeader('X-Request-Id');
    const routePath = (request.route as { path?: unknown } | undefined)?.path;
    const route =
      typeof routePath === 'string'
        ? `${request.baseUrl ?? ''}${routePath}`
        : request.path;
    if (isClientAborted(request)) {
      // The browser left before this request finished (the member left the page). A late failure of
      // its upstream call is not an upstream fault, and nobody can receive a response: record it once
      // as an abandoned request and send nothing.
      try {
        this.write(
          `${JSON.stringify({
            event: 'request_abandoned',
            method: request.method,
            route,
            failure: 'client_aborted',
            ...describeFailure(error),
            ...(typeof requestId === 'string' ? { requestId } : {}),
          })}\n`,
        );
      } catch {
        /* Logging must never throw from the filter. */
      }
      if (ended && this.endSession)
        await this.endSession(request.headers?.cookie).catch(() => undefined);
      return;
    }
    const status =
      error instanceof ZodError
        ? 400
        : error instanceof HttpException
          ? error.getStatus()
          : local || unavailable || monitoring
            ? 503
            : ended
              ? 401
              : 502;
    try {
      this.write(
        `${JSON.stringify({
          event: 'request_failed',
          method: request.method,
          route,
          status,
          failure: local
            ? 'local'
            : error instanceof HttpException || error instanceof ZodError
              ? 'request'
              : ended
                ? 'session'
                : 'upstream',
          ...describeFailure(error),
          ...(typeof requestId === 'string' ? { requestId } : {}),
        })}\n`,
      );
    } catch {
      /* Logging must never replace the response. */
    }
    if (ended && this.endSession) {
      try {
        const cleared = await this.endSession(request.headers?.cookie);
        if (cleared) response.setHeader('Set-Cookie', cleared);
      } catch {
        /* The 401 still sends the member to sign in; the record expires on its own. */
      }
    }
    if (local) response.setHeader('Retry-After', '2');
    const retryAfter =
      unavailable && error instanceof XKOVAApiError
        ? validRetryAfter(error.retryAfter)
        : undefined;
    if (retryAfter) response.setHeader('Retry-After', retryAfter);
    if (monitoring)
      response.setHeader(
        'Retry-After',
        (error instanceof XKOVAApiError
          ? validRetryAfter(error.retryAfter)
          : undefined) ?? WALLET_MONITORING_DEFAULT_RETRY_AFTER,
      );
    response.status(status).json({
      code: local
        ? 'LOCAL_STATE_BUSY'
        : ended
          ? 'SESSION_ENDED'
          : unavailable
            ? 'UPSTREAM_UNAVAILABLE'
            : monitoring
              ? 'WALLET_MONITORING_NOT_READY'
              : `HTTP_${status}`,
      message:
        error instanceof HttpException
          ? error.message
          : error instanceof ZodError
            ? 'Unexpected request fields'
            : local
              ? LOCAL_FAILURE_MESSAGE
              : ended
                ? SESSION_ENDED_MESSAGE
                : unavailable
                  ? UPSTREAM_UNAVAILABLE_MESSAGE
                  : monitoring
                    ? WALLET_MONITORING_NOT_READY_MESSAGE
                    : UPSTREAM_FAILURE_MESSAGE,
      requestId,
    });
  }
}
