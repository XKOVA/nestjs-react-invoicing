import type { Invoice, Snapshot } from '@starter/contracts';
import type { Journey } from '../components/Experience.js';
import {
  handoffTour,
  welcomeTour,
  type DemoTourStage,
} from '../components/DemoTour.js';

/** Guides the exact business/payer/receipt boundary without approving or paying from a tour callback. */
export function invoiceTour(
  state: Snapshot | undefined,
  invoice: Invoice | undefined,
  business: boolean,
  journey: Journey | undefined,
  receiptOpen: boolean,
): DemoTourStage {
  if (!state || !journey)
    return welcomeTour(
      'Stablecoin Invoicing',
      'merchant',
      'Create a business invoice, issue the frozen request, continue as its payer, approve and separately authorize the payment, then inspect the confirmed synthetic receipt.',
    );
  const id = `${state.actor}:${invoice?.id ?? 'new'}`;
  if (receiptOpen)
    return {
      id: `${id}:receipt-open`,
      title: 'Inspect the Payment Receipt',
      complete: true,
      instruction:
        'Read or print the authorized receipt, close it and sign out when done.',
      actionTarget: '.receipt-dialog .dialog-heading button',
      points: [
        {
          target: '#receipt',
          title: 'A Receipt Follows Confirmation',
          body: 'The server exposes this synthetic receipt only after the saved payment confirms and only to the designated payer or business.',
        },
        {
          target: 'print-receipt',
          title: 'Print or Finish Exploring',
          body: 'Print Receipt excludes application controls and notifications. Finish the guide, close this dialog and sign out when done. No real assets moved.',
        },
      ],
    };
  if (journey.actor)
    return handoffTour(
      `${id}:handoff:${journey.actor}:${invoice?.state}:${invoice?.paymentState}`,
      journey.title,
      journey.description,
    );
  if (!invoice)
    return {
      id: `${id}:draft`,
      title: 'Create the Business Draft',
      instruction:
        'Check the reference, designated payer and fixed line total, then select Save Draft.',
      actionTarget: '#reference',
      points: [
        {
          target: '#reference',
          title: 'Use a Unique Reference',
          body: 'Drafts can be reviewed and edited. Issuing freezes the selected revision and does not charge its payer.',
        },
        {
          target: '#payer',
          title: 'Choose the Designated Payer',
          body: 'Only this payer can approve the request. A different member must not gain access just by selecting an invoice ID.',
        },
        {
          target: '#line-total',
          title: 'Check the Exact Total',
          body: 'This field is the complete first-line total, with no hidden tax or unit-price calculation. Save the draft before issuing it.',
        },
      ],
    };
  if (invoice.state === 'draft')
    return {
      id: `${id}:issue`,
      title: 'Review and Issue the Request',
      instruction:
        'Inspect the saved payer, revision and exact total. Choose Issue Payment Request when correct.',
      actionTarget: 'issue-request',
      points: [
        {
          target: '#invoice-detail',
          title: 'Review the Saved Draft',
          body: 'The business can edit this draft or cancel deliberately. The request must identify its exact revision and payer.',
        },
        {
          target: 'issue-request',
          title: 'Issue Is Not a Payment',
          body: 'Issuing freezes the request and makes it available to its payer. It does not authorize the payer’s wallet.',
        },
      ],
    };
  if (invoice.state === 'requested' && !business)
    return {
      id: `${id}:approve`,
      title: 'Review as the Payer',
      instruction:
        'Inspect the designated payer and amount, then choose Approve Request. You may decline instead without paying.',
      actionTarget: 'approve-request',
      points: [
        {
          target: '#invoice-detail',
          title: 'Your Authorized Payer Inbox',
          body: 'You see only this member’s requests. Approval prepares a payment; it does not move funds or create a receipt.',
        },
        {
          target: 'approve-request',
          title: 'Approve the Request Yourself',
          body: 'The separate authorization chapter follows a successful saved approval. The tour sends no approval request.',
        },
      ],
    };
  if (invoice.paymentState === 'pending_signing' && !business)
    return {
      id: `${id}:authorize`,
      title: 'Authorize the Exact Payment',
      instruction:
        'Check the amount, fee, total and destination, then choose Simulate Payer Authorization.',
      actionTarget: 'authorize-payment',
      points: [
        {
          target: '#invoice-detail',
          title: 'Inspect the Frozen Payment',
          body: 'The exact fee and total are shown. Request approval, fresh authorization and payment confirmation are separate events.',
        },
        {
          target: 'authorize-payment',
          title: 'Simulate the Separate Authorization',
          body: 'This is an explicit fixture action, not a real signature. Only the saved confirmed outcome can make a receipt available.',
        },
      ],
    };
  if (invoice.state === 'paid')
    return {
      id: `${id}:receipt`,
      title: 'Open the Confirmed Receipt',
      instruction:
        'Choose View Printable Receipt to inspect the authorized saved result.',
      actionTarget: 'view-receipt',
      points: [
        {
          target: '#invoice-detail',
          title: 'Saved Payment Confirmation',
          body: 'The synthetic payment is confirmed. The business and payer can now inspect the same receipt; other identities remain excluded.',
        },
        {
          target: 'view-receipt',
          title: 'Load the Authorized Receipt',
          body: 'This performs a read-only, ownership-checked request. A delayed response is discarded if you change role or invoice.',
        },
      ],
    };
  return {
    id: `${id}:outcome:${invoice.state}:${invoice.paymentState}`,
    title: journey.title,
    instruction: journey.description,
    actionTarget: 'journey-next',
    waiting: true,
    points: [
      {
        target: '#invoice-detail',
        title: 'Follow the Existing Record',
        body: 'Pending, review, failed, blocked, declined, cancelled and unknown are distinct from paid. Refresh the saved record; the tour does not retry payments or manufacture receipts.',
      },
    ],
  };
}
