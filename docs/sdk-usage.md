# SDK Usage

This page maps the starter's use of the XKOVA server SDK. All XKOVA business operations use published SDK methods. The source makes no direct platform API calls and does not use a generic SDK request method.

## Contents

- [Version](#version)
- [Code Paths](#code-paths)
- [Transport Boundaries](#transport-boundaries)
- [Existing Member Callbacks](#existing-member-callbacks)
- [Alpha.19 Changes Adopted](#alpha19-changes-adopted)
- [Alpha.19 Changes Not Adopted](#alpha19-changes-not-adopted)
- [Known Type Gap](#known-type-gap)
- [Upgrading the SDK](#upgrading-the-sdk)

## Version

The API pins `@xkova/sdk@0.1.0-alpha.19` exactly.

Lock integrity: `sha512-otvOUdD8Ec/qRRaVrsxRcO1fln3iVS+d9tZUtbncLqgcaFJdgJJyzDA+J6u+ueYyFbEddnUMMVb1/O1SkU5L+Q==`

No browser SDK is installed. The browser calls only this starter's own routes, and every response is checked against a strict schema.

## Code Paths

| Server File                                                                  | SDK Use                                                                                              |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| [`sandbox/member-auth.ts`](../apps/api/src/sandbox/member-auth.ts)           | Confidential sign-in, member enrollment, session lifecycle, fresh authorization, registration checks |
| [`sandbox/funding.ts`](../apps/api/src/sandbox/funding.ts)                   | Eligible assets, wallet and banking context, sandbox funding and reconciliation                      |
| [`sandbox/invoices.ts`](../apps/api/src/sandbox/invoices.ts)                 | Payment requests, approval, decline, cancellation, payment reads and recovery                        |
| [`sandbox/app.ts`](../apps/api/src/sandbox/app.ts)                           | Member profile, balances, history, consent and wallet readiness routes                               |
| [`sandbox/wallet-readiness.ts`](../apps/api/src/sandbox/wallet-readiness.ts) | Per-chain readiness check and `wallet_monitoring_not_ready` handling                                 |
| [`sandbox/events.ts`](../apps/api/src/sandbox/events.ts)                     | Optional webhook signature verification and payment reads                                            |

Funding uses the SDK's `isTerminal('FundingRequestState', state)`. The SDK's tenant workflows do not replace member fresh authorization. The starter keeps durable work across user steps and uses request-scoped resource clients for each step, with retry keys and authority bindings saved.

## Transport Boundaries

- Browser `fetch('/api/...')` calls reach this starter's server only.
- OIDC discovery, JWKS and token requests go to the selected provider through `openid-client` and `jose`.
- The XKOVA-hosted signing page opens in the browser. After `completeMemberAction()`, the payer is redirected through `GET /api/member-action/exchange` on the signing origin. The server never redeems that signing session itself.
- Tests inject transports that return synthetic responses only.

Reference: [member integration guide](https://docs.xkova.com/embedded-member.html)

## Existing Member Callbacks

The SDK calls the starter's `ensureMemberEnrollment` hook for every pending OIDC callback after the provider token is saved, including for an existing member (`created: false`). The starter keeps the callback's application and version, namespace, account holder and a hash of the verified provider subject. A repeated completed callback returns its original session without another code exchange or enrollment call. The SDK's opaque `providerSubject` is never parsed or hashed.

The starter also keeps the subject hash in the encrypted session for later fresh authorization.

Tests with local HTTP, PostgreSQL and signed synthetic OIDC cover an existing member, a completed retry, a response lost after the server commit, a restart, and session cleanup when no cookie was delivered. These tests do not cover hosted providers or signing.

## Alpha.19 Changes Adopted

- **Per-chain wallet readiness.** `resources.self.walletReadiness()` returns `chains`, one entry per wallet with `wallet_id`, `chain`, `ready` and `monitoring_status`. The overall `status` reads `provisioning` while any chain lags, so funding, issuing, approval and signing check only the wallet entry for the selected chain (`isWalletReadyOnChain`). The sandbox dUSDC asset is on Avalanche Fuji, chain ref `43113`. A missing or malformed `chains` array blocks the action. The browser re-reads readiness on a bounded schedule while the chain is not ready.
- **`wallet_monitoring_not_ready`.** XKOVA can still refuse an action with HTTP 503 and `Retry-After` if monitoring falls behind after the readiness read. The server returns 503 `WALLET_MONITORING_NOT_READY`, forwards a valid `Retry-After` (5 seconds otherwise) and never retries. The saved idempotency key is kept; a refused draft stays a draft.
- **Session end and refresh ceiling.** Session-end errors are classified with `isXKOVAMemberSessionTerminalError` from `@xkova/sdk/member-bff`; no error text is matched. The encrypted session record stores the whole `StoredXKOVAMemberSession`, so the SDK's `refreshCeilingExpiresAt` is saved without a schema change. The application session and cookie never outlast the XKOVA `expiresAt`.
- **Payments.** The starter creates payment requests and approves them rather than creating payments directly, so no request body changed. Payments now show XKOVA's `failure_reason_code` and `failure_reason_detail`.
- **Types.** Restored `description` properties and other additions compile without changes.

## Alpha.19 Changes Not Adopted

These opt-in additions are not used: embedded and in-page presentations (`presentation: 'embedded' | 'in_page'`, `tenant.getMemberAuthEmbedding`), step plans (`includeStepPlan`, `include: ['step_plan']`), payment `net_amount` and `notify_recipient` (payment requests keep `notify_recipient: false`). The starter keeps the redirect signing flow and its own session validation reuse.

## Known Type Gap

The SDK balance type still omits the runtime fields `token_standard` and `token_id`. The browser parser accepts them, as described in the [sandbox integration guide](live-integration.md#balances).

## Upgrading the SDK

Before an upgrade, compare the published declarations, resource implementations and lockfile with the new release, update this page and [compatibility](compatibility.md), and rerun the affected tests. Live provider, signing and settlement checks are optional; see [optional live testing](optional-live-testing.md).

References:

- [SDK overview](https://docs.xkova.com/sdk-overview.html)
- [SDK workflows](https://docs.xkova.com/sdk-workflows.html)
