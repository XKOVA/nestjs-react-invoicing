import { describe, expect, it } from 'vitest';
import { EventEmitter } from 'node:events';
import pg from 'pg';
import type { Request, Response } from 'express';
import { HttpException, type ArgumentsHost } from '@nestjs/common';
import { XKOVAApiError } from '@xkova/sdk';
import {
  SandboxErrors,
  LOCAL_FAILURE_MESSAGE,
  MemberSessionEndedError,
  SESSION_ENDED_MESSAGE,
  UPSTREAM_FAILURE_MESSAGE,
  isClientAborted,
  trackClientAbort,
} from '../../apps/api/src/sandbox/errors.js';
import {
  KeyedMutex,
  LocalLockTimeoutError,
} from '../../apps/api/src/persistence/local-lock.js';

function run(error: unknown, requestOverrides: Record<string, unknown> = {}) {
  const lines: string[] = [];
  const result: {
    status?: number;
    body?: Record<string, unknown>;
    headers: Record<string, string>;
  } = { headers: { 'X-Request-Id': 'req-1' } };
  const response = {
    getHeader: (name: string) => result.headers[name],
    setHeader: (name: string, value: string) => {
      result.headers[name] = value;
    },
    status(code: number) {
      result.status = code;
      return this;
    },
    json(body: Record<string, unknown>) {
      result.body = body;
      return this;
    },
  };
  const request = {
    method: 'GET',
    baseUrl: '',
    path: '/api/live/invoices/secret-looking-id',
    route: { path: '/api/live/invoices/:id' },
    headers: { cookie: '__Host-invoicing-sandbox=opaque-reference' },
    ...requestOverrides,
  };
  const host = {
    switchToHttp: () => ({
      getResponse: () => response,
      getRequest: () => request,
    }),
  } as unknown as ArgumentsHost;
  new SandboxErrors((line) => lines.push(line)).catch(error, host);
  return { ...result, lines: lines.map((line) => JSON.parse(line)) };
}

describe('sandbox error mapping and request logging', () => {
  it('maps pool connect and lock timeouts to a retryable local 503', () => {
    const lock = new pg.DatabaseError(
      'canceling statement due to lock timeout',
      0,
      'error',
    );
    lock.code = '55P03';
    for (const [error, code] of [
      [
        new Error('timeout exceeded when trying to connect'),
        'pool_connect_timeout',
      ],
      [lock, '55P03'],
      [new LocalLockTimeoutError(), 'local_lock_timeout'],
    ] as const) {
      const result = run(error);
      expect(result.status).toBe(503);
      expect(result.body).toMatchObject({
        code: 'LOCAL_STATE_BUSY',
        message: LOCAL_FAILURE_MESSAGE,
        requestId: 'req-1',
      });
      expect(result.headers['Retry-After']).toBe('2');
      expect(result.lines).toEqual([
        expect.objectContaining({
          event: 'request_failed',
          route: '/api/live/invoices/:id',
          status: 503,
          failure: 'local',
          code,
          requestId: 'req-1',
        }),
      ]);
    }
  });
  it('keeps the upstream 502 for upstream failures and logs only the safe code and correlation id', () => {
    const result = run(
      new XKOVAApiError({
        code: 'internal_error',
        message: 'private upstream detail',
        status: 500,
        correlationId: 'corr-123',
      }),
    );
    expect(result.status).toBe(502);
    expect(result.body).toMatchObject({
      code: 'HTTP_502',
      message: UPSTREAM_FAILURE_MESSAGE,
    });
    expect(result.headers['Retry-After']).toBeUndefined();
    expect(result.lines).toEqual([
      {
        event: 'request_failed',
        method: 'GET',
        route: '/api/live/invoices/:id',
        status: 502,
        failure: 'upstream',
        errorClass: 'XKOVAApiError',
        code: 'internal_error',
        upstreamStatus: 500,
        correlationId: 'corr-123',
        requestId: 'req-1',
      },
    ]);
    expect(JSON.stringify(result.lines)).not.toMatch(
      /private upstream detail|opaque-reference|secret-looking-id/,
    );
    const other = run(new Error('Cannot replace a missing helper record'));
    expect(other.status).toBe(502);
    expect(other.lines[0]).toMatchObject({ errorClass: 'Error' });
    expect(JSON.stringify(other.lines)).not.toContain('missing helper record');
  });
  it('maps a locally detected session end to 401 SESSION_ENDED, not 502', () => {
    const result = run(new MemberSessionEndedError());
    expect(result.status).toBe(401);
    expect(result.body).toMatchObject({
      code: 'SESSION_ENDED',
      message: SESSION_ENDED_MESSAGE,
    });
    expect(result.lines[0]).toMatchObject({
      status: 401,
      failure: 'session',
      errorClass: 'MemberSessionEndedError',
      code: 'member_session_ended',
    });
  });
  it('treats a failure after the browser abandoned the request as abandoned, not an upstream 502', () => {
    const upstream = new XKOVAApiError({
      code: 'internal_error',
      message: 'private upstream detail',
      status: 500,
      correlationId: 'corr-abandoned',
    });
    for (const overrides of [
      { socket: { destroyed: true } },
      ((): Record<string, unknown> => {
        // The tracked close event: the response closed before it finished.
        const tracked = {};
        const response = Object.assign(new EventEmitter(), {
          writableFinished: false,
        });
        trackClientAbort(
          tracked as unknown as Request,
          response as unknown as Response,
        );
        response.emit('close');
        return tracked;
      })(),
    ]) {
      const result = run(upstream, overrides);
      expect(result.status).toBeUndefined();
      expect(result.body).toBeUndefined();
      expect(result.lines).toEqual([
        expect.objectContaining({
          event: 'request_abandoned',
          route: '/api/live/invoices/:id',
          failure: 'client_aborted',
          code: 'internal_error',
          requestId: 'req-1',
        }),
      ]);
      expect(JSON.stringify(result.lines)).not.toMatch(
        /502|private upstream detail/,
      );
    }
    // A response that finished normally is not abandoned.
    const finished = {};
    const done = Object.assign(new EventEmitter(), { writableFinished: true });
    trackClientAbort(
      finished as unknown as Request,
      done as unknown as Response,
    );
    done.emit('close');
    expect(isClientAborted(finished as unknown as Request)).toBe(false);
  });
  it('keeps HTTP exceptions unchanged and logs them as request failures', () => {
    const result = run(new HttpException('Invoice not found', 404));
    expect(result.status).toBe(404);
    expect(result.body).toMatchObject({
      code: 'HTTP_404',
      message: 'Invoice not found',
    });
    expect(result.lines[0]).toMatchObject({ status: 404, failure: 'request' });
  });
  it('queues same-key work in process and bounds the wait', async () => {
    const mutex = new KeyedMutex(50);
    const order: string[] = [];
    let release!: () => void;
    const first = mutex.run('a', async () => {
      order.push('first');
      await new Promise<void>((resolve) => (release = resolve));
    });
    const timedOut = mutex.run('a', async () => order.push('never'));
    const other = mutex.run('b', async () => order.push('other'));
    await expect(timedOut).rejects.toBeInstanceOf(LocalLockTimeoutError);
    await other;
    const third = mutex.run('a', async () => order.push('third'));
    release();
    await first;
    await third;
    expect(order).toEqual(['first', 'other', 'third']);
  });
});
