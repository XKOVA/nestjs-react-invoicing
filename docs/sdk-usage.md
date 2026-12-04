# SDK Usage

Reviewed for Stablecoin Invoicing against server SDK alpha.19. All runtime XKOVA business operations use public SDK methods. The reviewed source contains no direct platform API fetch and no generic SDK HTTP request escape hatch.

## Versions and Released Changes

The API pins `@xkova/sdk@0.1.0-alpha.19` exactly (lock integrity `sha512-otvOUdD8Ec/qRRaVrsxRcO1fln3iVS+d9tZUtbncLqgcaFJdgJJyzDA+J6u+ueYyFbEddnUMMVb1/O1SkU5L+Q==`). The installed declarations were compared with alpha.15; the changes this starter adopts are listed below. This starter installs no browser SDK.

The browser calls this starter's own invoice, funding and session routes. These application projections use strict runtime schemas. They remain on the same-origin BFF transport.

## Code Paths

| Server File                                                                  | SDK Integration                                                                                          |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| [`sandbox/member-auth.ts`](../apps/api/src/sandbox/member-auth.ts)           | Confidential login, external enrollment, session lifecycle, exact member actions and registration checks |
| [`sandbox/funding.ts`](../apps/api/src/sandbox/funding.ts)                   | Eligible assets, canonical wallet/banking context and sandbox funding/reconciliation                     |
| [`sandbox/invoices.ts`](../apps/api/src/sandbox/invoices.ts)                 | Typed member payment requests, approval/decline/cancel and resulting payment reads/recovery              |
| [`sandbox/app.ts`](../apps/api/src/sandbox/app.ts)                           | Member profile, balances, history, consent and wallet/readiness routes                                   |
| [`sandbox/wallet-readiness.ts`](../apps/api/src/sandbox/wallet-readiness.ts) | Per-chain readiness gate and `wallet_monitoring_not_ready` classification                                |

Funding fences use the SDK's `isTerminal('FundingRequestState', state)`. Invoice ownership, exact requester/payer bindings, unknown-response fences, cancellation and signing recovery retain their existing checks.

The SDK's tenant workflows do not replace member fresh-action authorization or independent staff signing. These starters retain durable application work across user interactions and use the supported request-scoped resource clients for each step. Financial retry keys and authority bindings remain persisted.

## Transport Boundaries

Browser `fetch('/api/...')` calls reach this starter's own BFF. Confidential OIDC discovery, JWKS and token exchanges reach the selected Auth0/Cognito provider through `openid-client` and `jose`. Test-injected transports supply synthetic responses only.

XKOVA-hosted signing opens in the browser using a launch returned by the SDK or a saved hosted action ID. Member payment callbacks redirect through `GET /api/member-action/exchange` on the signing origin after `completeMemberAction()`. This is the public signing handoff. The BFF never redeems that signing session itself. [Member integration](https://docs.xkova.com/embedded-member.html)

## Verification

Focused deterministic and PostgreSQL tests cover unresolved work, SDK status handling and authority boundaries. Live provider, signing and settlement checks are optional and change-based; see [optional live testing](optional-live-testing.md).

Before an SDK upgrade, compare the installed public declarations, resource implementations and lockfile with the intended published release. Recheck this map and the relevant local tests. [SDK overview](https://docs.xkova.com/sdk-overview.html), [SDK workflows](https://docs.xkova.com/sdk-workflows.html)

## Existing Member Callback Binding

Server SDK alpha.15 invokes the supplied `ensureMemberEnrollment` hook for every pending OIDC callback after durable proof staging, including an idempotent enrollment result with `created: false`. The starter retains the exact callback’s application/version, namespace, account holder and verified external-subject hash. An identical completed callback returns its original session and reuses that checkpoint without another provider code exchange or enrollment call. The SDK’s opaque `providerSubject` is never parsed or hashed to infer the external subject.

This starter additionally retains that external-subject hash in encrypted application session data for their later fresh OIDC actions.

The callback regressions use real local HTTP/PostgreSQL and signed synthetic OIDC. They cover existing membership, completed retry, a response discarded after the real BFF commit, restart and exact SDK session cleanup without a delivered application cookie. No SDK publication or public API change is required. These tests do not establish hosted-provider or signing compatibility.

## Alpha.19 Adoption

- **Per-chain wallet readiness.** `resources.self.walletReadiness()` now returns `chains` (one entry per wallet: `wallet_id`, `chain`, `ready`, `monitoring_status`). The aggregate `status` reads `provisioning` whenever any one chain's monitoring lags, so funding, issuance, approval and signing each check only the selected wallet's entry for the reviewed chain (`isWalletReadyOnChain`). The sandbox dUSDC asset is on Avalanche Fuji, chain ref `43113`. A missing or malformed `chains` array fails closed. The readiness route projects owned entries to the browser, which re-reads on a bounded backoff while an action chain is not ready.
- **`wallet_monitoring_not_ready`.** An action can still be refused with HTTP 503 and `Retry-After` when monitoring falls behind after the readiness read. The BFF answers 503 `WALLET_MONITORING_NOT_READY`, forwards a well-formed `Retry-After` (5 seconds otherwise) and never retries the mutation. The retained idempotency key stays; a refused draft stays a draft, while an earlier ambiguous attempt keeps its unknown fence.
- **Session end and refresh ceiling.** Terminal session errors are classified with the published `isXKOVAMemberSessionTerminalError` from `@xkova/sdk/member-bff`, which includes `XKOVAMemberSessionEndedError`; no error text is matched. The encrypted session store serializes the whole `StoredXKOVAMemberSession` record, so the SDK's `refreshCeilingExpiresAt` persists without a schema change (records are encrypted JSON envelopes, not columns). The starter's own exact-session validation keeps that ceiling aligned when it updates the expiry. The application session and cookie remain capped at the XKOVA `expiresAt`.
- **Payments.** The generated payment-create body now marks `gross_amount` optional. This starter does not create payments directly: it creates payment requests with `amount` and approves them, so no request body changed. Resulting payments now project XKOVA's `failure_reason_code` and bounded `failure_reason_detail` for display.
- **Types.** Restored `description` properties and other generated additions compile without changes. Claims and contacts are not used.

### Not Adopted

These alpha.19 additions are opt-in and intentionally unused here: embedded and in-page member action presentations (`presentation: 'embedded' | 'in_page'`, `tenant.getMemberAuthEmbedding`), step plans (`includeStepPlan`, `include: ['step_plan']`), payment `net_amount`, and `notify_recipient` (payment requests keep `notify_recipient: false`). The starter keeps the redirect signing flow. The single-flight validation and `exclusiveValidation`/`refreshSkewSeconds` options are available; the starter keeps its own outside-the-lock validation reuse.

### Known Declaration Gap

The balance entry type still omits the runtime's `token_standard` and `token_id` fields. The strict browser parser keeps accepting them, as described in [live integration](live-integration.md).
