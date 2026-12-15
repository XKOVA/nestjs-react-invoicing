import type { LiveInvoice } from '@starter/contracts';
import type { DemoTourStage } from '../components/DemoTour.js';
/** Presentation only: a tour handoff focuses a real control and never receives mutation callbacks. */
export function sandboxInvoiceTour(
  signedIn: boolean,
  invoice: LiveInvoice | undefined,
  requester: boolean,
  ready: boolean,
): DemoTourStage {
  if (!signedIn)
    return {
      id: 'live:login',
      title: 'Sign In With Your Provider',
      instruction:
        'Use your registered Auth0 or Cognito account. Each browser context has its own identity.',
      actionTarget: '#sandbox-login',
      points: [
        {
          target: '#sandbox-login',
          title: 'Keep Identities Separate',
          body: 'The requester and named payer use separate browser contexts. Signing in never approves or signs a payment.',
        },
      ],
    };
  if (!ready)
    return {
      id: 'live:wallet',
      title: 'Prepare Your Canonical Wallet',
      instruction:
        'Read wallet readiness and current policies, then use the actual setup controls.',
      actionTarget: '#live-wallet',
      points: [
        {
          target: '#live-wallet',
          title: 'Canonical Wallets Only',
          body: 'Provisioning resumes the current member’s canonical wallet. It never accepts another member, wallet address or private key.',
        },
        {
          target: '#live-policies',
          title: 'Read Current Policies',
          body: 'Review the current documents and accept only the versions you have chosen. A ready setup does not grant fresh action authority.',
        },
      ],
    };
  if (!invoice)
    return {
      id: 'live:draft',
      title: 'Prepare an Invoice',
      instruction:
        'Enter a known enrolled payer identifier and exact fixed line totals. Save and review before issuing.',
      actionTarget: '#live-reference',
      points: [
        {
          target: '#live-reference',
          title: 'An Application Invoice',
          body: 'A requester is the current application member. This role confers no institution merchant or staff permissions.',
        },
        {
          target: '#live-payer',
          title: 'Name One Existing Payer',
          body: 'Use the exact account-holder identifier shared by that payer. Email addresses never link providers or confer authority.',
        },
      ],
    };
  if (
    invoice.connection === 'retired' &&
    invoice.payment?.status !== 'confirmed'
  )
    return {
      id: `live:${invoice.id}:retired`,
      title: 'Saved Under an Earlier Connection',
      instruction:
        'This invoice is shown from saved state and accepts no action. Create a new invoice under the current connection if payment is still needed.',
      actionTarget: '#live-retired',
      points: [
        {
          target: '#live-retired',
          title: 'Kept, Never Re-Pointed',
          body: 'Replacing an API key or member connection keeps earlier invoices visible. They stay bound to the connection that created them.',
        },
      ],
    };
  const stage =
    invoice.phase === 'draft'
      ? 'issue'
      : invoice.payment?.status === 'confirmed'
        ? 'receipt'
        : invoice.payment
          ? 'sign'
          : 'request';
  const target =
    stage === 'receipt'
      ? '#live-receipt'
      : stage === 'issue'
        ? '#live-issue'
        : stage === 'sign'
          ? requester
            ? '#live-refresh'
            : '#live-sign'
          : requester
            ? '#live-refresh'
            : '#live-approve';
  return {
    id: `live:${invoice.id}:${stage}:${requester}`,
    title:
      stage === 'receipt'
        ? 'Inspect the Confirmed Receipt'
        : stage === 'issue'
          ? 'Review and Issue the Request'
          : stage === 'sign'
            ? 'Authorize and Sign Separately'
            : 'Review the Named Payer Request',
    instruction:
      'Read the exact saved review and use the highlighted application control yourself.',
    actionTarget: target,
    complete: stage === 'receipt',
    points: [
      {
        target: '#live-review',
        title: 'Review the Exact Saved Record',
        body: 'The asset, chain, decimal amount and named participants are frozen at issuance. Approval creates a payment requiring its own fresh proof and wallet signature.',
      },
      {
        target,
        title:
          stage === 'receipt'
            ? 'Confirmation Is Authoritative'
            : 'You Perform the Action',
        body:
          stage === 'sign'
            ? 'Only the current payer can start the controlled fresh-proof and wallet-signing ceremony. Return does not prove settlement; refresh this same payment.'
            : stage === 'receipt'
              ? 'This receipt is available only after the exact payment is confirmed. The tour cannot change the outcome.'
              : 'Tour Next, Back and Finish controls explain the flow. They never issue, approve, cancel or sign anything.',
      },
    ],
  };
}
