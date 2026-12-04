import type { Invoice, Snapshot } from '@starter/contracts';
import type { Journey } from '../components/Experience.js';

/** Describes the next human step from safe invoice state; it never approves, authorizes or pays. */
export function invoiceJourney(
  state: Snapshot,
  invoice: Invoice | undefined,
  business: boolean,
): Journey {
  const paid = invoice?.state === 'paid';
  const steps = [
    { label: 'Draft Invoice', complete: !!invoice },
    { label: 'Issue Request', complete: !!invoice?.requestId },
    { label: 'Payer Approval', complete: !!invoice?.paymentId },
    { label: 'Payment Confirmation', complete: paid },
    { label: 'Receipt Ready', complete: !!invoice?.receiptId },
  ];
  const base = { steps };
  if (!invoice)
    return business
      ? {
          ...base,
          title: 'Start with a Draft Invoice',
          description:
            'Use the example below to request 25 DEMO_USDC from Alice. You can review or edit it before issuing.',
          action: 'Go to Invoice Form',
          target: 'invoice-form',
        }
      : {
          ...base,
          title: 'Your Inbox Is Empty',
          description:
            'Start as Atlas Studio to issue an invoice to this payer. Only the designated payer can see and approve it.',
          action: 'Continue as Atlas Studio',
          actor: 'merchant',
        };
  if (invoice.state === 'draft')
    return {
      ...base,
      title: 'Review the Draft, Then Issue the Request',
      description:
        'Check the payer and exact total below. Issuing freezes this revision; it does not charge the payer.',
      action: 'Review Invoice',
      target: 'invoice-detail',
    };
  if (invoice.state === 'requested')
    return business
      ? {
          ...base,
          title: `The Next Step Belongs to ${invoice.payer === 'alice' ? 'Alice' : 'Bob'}`,
          description:
            'The request is issued. Switch to its payer to review it; the business cannot authorize their payment.',
          action: `Continue as ${invoice.payer === 'alice' ? 'Alice' : 'Bob'}`,
          actor: invoice.payer,
        }
      : {
          ...base,
          title: 'Review the Request Before Approving',
          description:
            'Approval prepares a payment for you to authorize separately. You can also decline without paying.',
          action: 'Review Request',
          target: 'invoice-detail',
        };
  if (paid)
    return {
      ...base,
      title: 'Payment Complete: Your Receipt Is Ready',
      description:
        'Both the business and designated payer can view this synthetic receipt. No real assets moved.',
      action: 'Open Receipt',
      target: 'receipt',
    };
  if (['cancelled', 'declined'].includes(invoice.state))
    return {
      ...base,
      title:
        invoice.state === 'declined'
          ? 'The Payer Declined This Request'
          : 'This Invoice Was Cancelled',
      description:
        'There is no confirmed payment or receipt. The business can start a new draft with a new reference.',
      action: business ? 'Create Another Invoice' : 'Continue as Atlas Studio',
      ...(business ? { target: 'new-invoice' } : { actor: 'merchant' }),
    };
  if (invoice.paymentState === 'pending_signing')
    return business
      ? {
          ...base,
          title: 'The Payer Still Needs to Authorize',
          description:
            'Request approval did not move funds. Continue as the payer to review the frozen payment and its fee.',
          action: `Continue as ${invoice.payer === 'alice' ? 'Alice' : 'Bob'}`,
          actor: invoice.payer,
        }
      : {
          ...base,
          title: 'Approve the Exact Payment as a Separate Step',
          description:
            'Check the total, fee and destination below. This preview simulates authorization without a real wallet signature.',
          action: 'Review Payment',
          target: 'invoice-detail',
        };
  return {
    ...base,
    title:
      invoice.paymentState === 'unknown'
        ? 'The Payment Outcome Is Unresolved'
        : invoice.paymentState === 'pending'
          ? 'Waiting for the Saved Payment'
          : invoice.paymentState === 'review'
            ? 'The Payment Is Held for Review'
            : 'The Payment Has Not Completed',
    description:
      'Keep this existing payment in place. Refresh its state before considering another attempt; no receipt is issued until confirmation.',
    action: 'Refresh Saved Status',
    target: 'refresh',
  };
}
