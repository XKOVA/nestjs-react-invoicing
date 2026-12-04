import type { LiveInvoice } from '@starter/contracts';
import { RequestFailure, RequestInterrupted } from '../api/client.js';

export type InvoiceAction =
  'issue' | 'approve' | 'decline' | 'cancel' | 'cancel-payment';

/**
 * After an interrupted mutation, decides from the re-read invoice whether the operation took effect.
 * An applied approve means its payment exists; the member continues to authorization and signing for
 * that same payment. Retrying an unapplied action reuses the server's retained operation key.
 */
export function invoiceActionApplied(
  action: InvoiceAction,
  invoice: Pick<LiveInvoice, 'request' | 'payment'>,
): boolean {
  switch (action) {
    case 'issue':
      return !!invoice.request;
    case 'approve':
      return !!invoice.request?.paymentId && !!invoice.payment;
    case 'decline':
      return invoice.request?.state === 'declined';
    case 'cancel':
      return invoice.request?.state === 'cancelled';
    case 'cancel-payment':
      return invoice.payment?.status === 'cancelled';
  }
}

export function isInterruptedMutation(error: unknown) {
  return error instanceof RequestInterrupted && error.mutation;
}

/** The BFF ended the member session after an upstream authentication failure. */
export function isSessionEnded(error: unknown) {
  return error instanceof RequestFailure && error.status === 401;
}

const UNAVAILABLE_RETRY_ATTEMPTS = 6;
/**
 * Delay before re-checking a temporarily unavailable read: the server's Retry-After when given,
 * otherwise a backoff from 2 seconds, never below 1 second or above 60 seconds. Undefined once the
 * bounded attempts are spent.
 */
export function unavailableRetryDelayMs(
  error: unknown,
  attempt: number,
): number | undefined {
  if (attempt >= UNAVAILABLE_RETRY_ATTEMPTS) return undefined;
  const hinted =
    error instanceof RequestFailure ? error.retryAfterMs : undefined;
  const delay = hinted ?? 2000 * 2 ** attempt;
  return Math.min(60_000, Math.max(hinted === undefined ? 2000 : 1000, delay));
}
