import type { z } from 'zod';
import { errorSchema } from '@starter/contracts';

/** Reads fail fast enough to offer a retry; the page keeps whatever it already shows. */
export const READ_TIMEOUT_MS = 20_000;
/**
 * Mutations wait for real platform latency (an accepted approval has taken over 11 seconds).
 * The BFF's own upstream deadline is shorter, so it answers before the browser gives up.
 */
export const MUTATION_TIMEOUT_MS = 60_000;

/** The server answered with an error envelope. The message format is unchanged for notifications. */
export class RequestFailure extends Error {
  readonly status: number;
  readonly code: string | undefined;
  readonly retryAfterMs: number | undefined;
  constructor(
    message: string,
    details: { status: number; code?: string; retryAfterMs?: number },
  ) {
    super(message);
    this.name = 'RequestFailure';
    this.status = details.status;
    this.code = details.code;
    this.retryAfterMs = details.retryAfterMs;
  }
}

/**
 * No response arrived (deadline or dropped connection). For a mutation the outcome is unknown:
 * re-read the affected resource and continue from its real state; never submit a second operation.
 */
export class RequestInterrupted extends Error {
  constructor(
    readonly mutation: boolean,
    readonly reason: 'timeout' | 'network',
  ) {
    super(
      mutation
        ? 'The connection ended before the result arrived. Checking the current state.'
        : 'This information did not load in time. Use Refresh Existing State to retry.',
    );
    this.name = 'RequestInterrupted';
  }
}

function retryAfterMs(value: string | null) {
  if (!value) return undefined;
  if (/^\d{1,10}$/.test(value)) return Number(value) * 1000;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined;
}

/** Validates every server projection; cookies are first-party and proof material never enters this client. */
export async function request<T>(
  path: string,
  schema: z.ZodType<T>,
  options: {
    body?: unknown;
    csrf?: string;
    key?: string;
    signal?: AbortSignal;
    timeoutMs?: number;
  } = {},
): Promise<T> {
  const mutation = options.body !== undefined;
  const deadline = new AbortController();
  let timedOut = false;
  const timer = setTimeout(
    () => {
      timedOut = true;
      deadline.abort();
    },
    options.timeoutMs ?? (mutation ? MUTATION_TIMEOUT_MS : READ_TIMEOUT_MS),
  );
  const forward = () => deadline.abort(options.signal?.reason);
  if (options.signal?.aborted) forward();
  options.signal?.addEventListener('abort', forward);
  let response: Response;
  let json: unknown;
  try {
    response = await fetch(`/api${path}`, {
      method: mutation ? 'POST' : 'GET',
      credentials: 'same-origin',
      headers: {
        ...(mutation ? { 'Content-Type': 'application/json' } : {}),
        ...(options.csrf ? { 'X-CSRF-Token': options.csrf } : {}),
        ...(options.key ? { 'Idempotency-Key': options.key } : {}),
      },
      body: mutation ? JSON.stringify(options.body) : undefined,
      signal: deadline.signal,
    });
    json = await response.json().catch(() => undefined);
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new RequestInterrupted(mutation, timedOut ? 'timeout' : 'network');
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', forward);
  }
  if (!response.ok) {
    const safe = errorSchema.safeParse(json);
    throw new RequestFailure(
      safe.success
        ? `${safe.data.message} (${safe.data.requestId})`
        : 'Request failed; refresh and try again',
      {
        status: response.status,
        ...(safe.success ? { code: safe.data.code } : {}),
        ...(retryAfterMs(response.headers.get('Retry-After')) !== undefined
          ? { retryAfterMs: retryAfterMs(response.headers.get('Retry-After')) }
          : {}),
      },
    );
  }
  return schema.parse(json);
}
