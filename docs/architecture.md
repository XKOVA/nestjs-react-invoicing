# Architecture

The starter has two separate entries. `npm run preview` runs the synthetic preview. `npm run start:sandbox` runs the [sandbox application](live-integration.md) with its own UI. Neither falls back to the other. One NestJS process serves the built React app and `/api` over loopback HTTPS. The browser validates every response with the same strict Zod contracts the server uses for requests.

## Contents

- [Preview Code Paths](#preview-code-paths)
- [Persistence and Webhooks](#persistence-and-webhooks)
- [Invoice Rules](#invoice-rules)
- [Sandbox Code Paths](#sandbox-code-paths)
- [Fresh Authorization and Signing](#fresh-authorization-and-signing)
- [Retention of Financial Records](#retention-of-financial-records)

## Preview Code Paths

`apps/api/src/invoices/invoicing.service.ts` holds the fixture state, integer amounts, permission checks and frozen intents. `preview/preview.controller.ts` validates request bodies and takes the actor from `SessionService`, never from client fields. `PreviewAttempts` rejects an idempotency key reused with different input. Reads check scope again, and snapshots leave out unrelated records. The preview creates no XKOVA client.

The `__Host-invoicing-preview` cookie is Secure, HttpOnly, SameSite Strict and opaque. The SDK's cookie and CSRF helpers are used as utilities; they do not create an XKOVA session. Exact Origin checks, CSRF, body limits, local rate limits, no-store responses, security headers and safe errors apply.

React's `useWorkspace` keeps retry identity for the browser run and polls only while synthetic work is pending, with deadlines, cancellation and actor checks. A timeout is never shown as a failure. Unknown operations stay unresolved.

## Persistence and Webhooks

PostgreSQL storage uses AES-256-GCM envelopes bound to namespace and reference, external key IDs for rotation, advisory locks across server instances, and checkpoints that commit independently. A rollback never discards a saved one-time provider token after a transport failure. Preview state and cookies stay in memory.

The webhook inbox verifies raw-body signatures with the SDK, stores and deduplicates events, and claims them with `FOR UPDATE SKIP LOCKED`. In the sandbox application it backs the optional route `POST /api/webhooks/xkova`, which is off unless the webhook variables are set. Payment events trigger SDK reads of the payment; they never apply balance or status changes. See [webhook receipts](webhook-original-receipts.md).

## Invoice Rules

- The business can edit drafts only. Each edit increments the revision.
- Issuing freezes totals and maps one request to one invoice revision.
- Payer approval creates a payment awaiting signature, not a receipt.
- Only a confirmed payment creates a receipt. Review and unknown states keep funds on hold; failed and blocked payments do not pay the invoice.
- Line totals are fixed amounts that include their quantities. There is no floating-point pricing.
- HTML receipts escape all user text and print separately from forms.

Reminders and reissue are not implemented. The preview's wallet and funding screens use fixtures only.

The [preview walkthrough](experience.md) describes the UI. The guide derives next steps from validated server data and cannot grant authority or treat a click as confirmation.

## Sandbox Code Paths

| File                                    | Responsibility                                                                                              |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `apps/api/src/sandbox/member-auth.ts`   | OIDC sign-in, member enrollment and session binding, opaque cookies, callback recovery, fresh authorization |
| `apps/api/src/auth/oidc.ts`             | Provider discovery, authorization URL, code exchange and ID token checks                                    |
| `apps/api/src/sandbox/config.ts`        | Server and provider configuration validation                                                                |
| `apps/api/src/sandbox/invoices.ts`      | Revision, amount, asset and participant checks; payment request operations                                  |
| `apps/api/src/sandbox/invoice-store.ts` | Encrypted invoice state                                                                                     |
| `apps/api/src/sandbox/funding.ts`       | Sandbox funding from the member's own resources, saved before dispatch                                      |
| `apps/api/src/sandbox/app.ts`           | Routes, Origin and CSRF checks, request schemas, request limits                                             |
| `packages/contracts/src/sandbox.ts`     | Browser data contracts                                                                                      |
| `apps/web/src/sandbox/App.tsx`          | Sandbox UI; validates responses and cancels stale loads                                                     |
| `apps/web/src/sandbox/tour.ts`          | Guided tour chapters derived from saved state                                                               |

The server takes authority only from the verified session, never from the selected invoice, an email address or an application role. `invoice-store.ts` uses one PostgreSQL connection for each advisory lock and its checkpoints. A request acceptance, a submission or a mined but failed transaction is not settlement.

In the UI, issuance, approval and signing are separate controls after the saved review. Only a confirmed payment read shows a receipt. Tour buttons never run application actions.

## Fresh Authorization and Signing

Fresh authorization covers one payment and the payer session that started it. The server checks the requirements XKOVA returns and the provider's signed ID token, then redirects a one-use result to `/api/member-action/exchange` on the configured signing origin. The XKOVA-hosted signing page checks the wallet address, collects the payer's signature and discards it. No provider tokens, private keys, refresh credentials or session credentials reach this app's browser UI. Callback recovery keeps the saved URL and flow; a redeemed provider code that was not saved is never redeemed again.

An earlier SDK README mentions `exchangeMemberActionSigningCode`, which the published exports and types do not contain. This starter uses the signing exchange redirect from the [member integration guide](https://docs.xkova.com/embedded-member.html) instead.

## Retention of Financial Records

Invoice, funding and active funding-review records are kept indefinitely to block duplicate work and are excluded from cleanup. They grant no authority. Each reuse checks the environment, registration, provider, API key ID and credential fingerprint. A record from an earlier connection or key in the same environment is listed read-only as `retired` (in the invoice list and the funding view), and a record from another environment is withheld; neither blocks the rest of the view. Each connection keeps its own active funding review. See [existing invoices and funding after replacing a key or connection](live-integration.md#existing-invoices-and-funding-after-replacing-a-key-or-connection). A lost payment-request response has no memo-based lookup: only a same-key replay within the saved one-hour window can recover it. After that, the issuance stays unresolved until it is reconciled against the exact resource or manually. Funding restores its active review after a reload or a new sign-in and blocks a new reference until the existing one is settled or failed.

See also [compatibility](compatibility.md) and [signers](signers.md).
