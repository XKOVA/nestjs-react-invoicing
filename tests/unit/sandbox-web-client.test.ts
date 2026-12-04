import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  MUTATION_TIMEOUT_MS,
  READ_TIMEOUT_MS,
  RequestFailure,
  RequestInterrupted,
  request,
} from '../../apps/web/src/api/client.js';
import {
  invoiceActionApplied,
  isSessionEnded,
  unavailableRetryDelayMs,
} from '../../apps/web/src/sandbox/mutation-recovery.js';

const ok = z.object({ ok: z.literal(true) });
/** Never settles unless the request signal aborts, like a slow upstream. */
function hangingFetch() {
  return vi.fn(
    (_input: unknown, init?: RequestInit) =>
      new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        );
      }),
  );
}

describe('sandbox web client budgets and failure types', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('gives mutations a long budget and reports an interrupted outcome, not a plain failure', async () => {
    expect(MUTATION_TIMEOUT_MS).toBeGreaterThanOrEqual(60_000);
    vi.stubGlobal('fetch', hangingFetch());
    const pending = request('/live/invoices/x/approve', ok, { body: {} });
    const settled = vi.fn();
    pending.then(settled, settled);
    await vi.advanceTimersByTimeAsync(11_500);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(MUTATION_TIMEOUT_MS);
    const error = await pending.catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(RequestInterrupted);
    expect(error).toMatchObject({ mutation: true, reason: 'timeout' });
  });

  it('bounds reads and maps a dropped connection to an interruption', async () => {
    vi.stubGlobal('fetch', hangingFetch());
    const read = request('/live/balances', ok).catch((reason) => reason);
    await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS + 1);
    expect(await read).toMatchObject({ mutation: false, reason: 'timeout' });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );
    const dropped = await request('/live/invoices/x/decline', ok, {
      body: {},
    }).catch((reason) => reason);
    expect(dropped).toBeInstanceOf(RequestInterrupted);
    expect(dropped).toMatchObject({ mutation: true, reason: 'network' });
  });

  it('keeps an external abort as an abort', async () => {
    vi.stubGlobal('fetch', hangingFetch());
    const controller = new AbortController();
    const read = request('/live/invoices', ok, {
      signal: controller.signal,
    }).catch((reason) => reason);
    controller.abort();
    const error = await read;
    expect(error).not.toBeInstanceOf(RequestInterrupted);
    expect((error as Error).name).toBe('AbortError');
  });

  it('exposes status, code and Retry-After on server failures with the same message format', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json(
          {
            code: 'service_unavailable',
            message:
              'Your wallet balance is not ready yet. Wait before refreshing.',
            requestId: 'req-1',
          },
          { status: 503, headers: { 'Retry-After': '3' } },
        ),
      ),
    );
    const error = await request('/live/balances', ok).catch((reason) => reason);
    expect(error).toBeInstanceOf(RequestFailure);
    expect(error).toMatchObject({
      status: 503,
      code: 'service_unavailable',
      retryAfterMs: 3000,
      message:
        'Your wallet balance is not ready yet. Wait before refreshing. (req-1)',
    });
    expect(unavailableRetryDelayMs(error, 0)).toBe(3000);
    expect(unavailableRetryDelayMs(new Error('x'), 0)).toBeGreaterThan(0);
    expect(unavailableRetryDelayMs(error, 99)).toBeUndefined();
    expect(
      isSessionEnded(
        new RequestFailure('Your session ended. (r)', {
          status: 401,
          code: 'SESSION_ENDED',
        }),
      ),
    ).toBe(true);
    expect(isSessionEnded(error)).toBe(false);
  });
});

describe('mutation outcome reconciliation', () => {
  const base = {
    request: null,
    payment: null,
  } as unknown as Parameters<typeof invoiceActionApplied>[1];
  it('recognizes an applied approve, issue, decline, cancel and payment cancellation from the re-read state', () => {
    const issued = {
      ...base,
      request: { id: 'r', state: 'pending', paymentId: null },
    };
    const approved = {
      ...base,
      request: { id: 'r', state: 'approved', paymentId: 'p' },
      payment: { id: 'p', status: 'pending_sign' },
    };
    expect(invoiceActionApplied('issue', base)).toBe(false);
    expect(invoiceActionApplied('issue', issued as never)).toBe(true);
    expect(invoiceActionApplied('approve', issued as never)).toBe(false);
    expect(invoiceActionApplied('approve', approved as never)).toBe(true);
    expect(
      invoiceActionApplied('decline', {
        ...base,
        request: { id: 'r', state: 'declined', paymentId: null },
      } as never),
    ).toBe(true);
    expect(
      invoiceActionApplied('cancel', {
        ...base,
        request: { id: 'r', state: 'cancelled', paymentId: null },
      } as never),
    ).toBe(true);
    expect(invoiceActionApplied('cancel-payment', approved as never)).toBe(
      false,
    );
    expect(
      invoiceActionApplied('cancel-payment', {
        ...approved,
        payment: { id: 'p', status: 'cancelled' },
      } as never),
    ).toBe(true);
  });
});
