# Changelog

## 0.1.0-preview.1: unreleased

- Accept another XKOVA installation only through explicit server configuration: optional `XKOVA_ALLOWED_API_ORIGINS` (exact `https://` origins added to the built-in `https://sandbox-api.xkova.com`) and optional `XKOVA_SIGNING_ORIGIN` (default `https://sign.xkova.com`), both validated strictly at startup.
- Override `ws` to `8.23.0` (GHSA-37g9-w4hg-h9qr, reached through `viem`); `npm audit` reports 0 vulnerabilities. `viem` is unchanged.
- Update the exact public server SDK pin to `0.1.0-alpha.19`. Gate funding, issuance, approval and signing on the reviewed chain's own wallet-readiness entry instead of the aggregate status, show per-chain readiness and re-read while an action chain is not ready. Answer `wallet_monitoring_not_ready` with 503 `WALLET_MONITORING_NOT_READY` and `Retry-After`, never retrying a mutation. Classify session ends with `isXKOVAMemberSessionTerminalError`, keep the SDK's persisted refresh ceiling consistent, and show payment failure detail. Replace em dashes in UI strings and documentation headings. Opt-in embedded/in-page presentations, step plans, `net_amount` and recipient notification are not adopted.

- Keep the complete OIDC callback for RFC 9207 issuer/state validation and verify standard assurance claim shapes.

- Add exact-pinned TourKit React 0.2.0 full-process guides with state-aware chapters, explicit action handoffs, pause/resume/end, native-modal focus and complete guided browser journeys.

- Add viewport toasts for requests, errors, refreshes and result changes, including inside modals; add safe detail dialogs and keep input/role scope intact.

- Move continuation after the workspace/review, keep progress above it, and explain the demo/roles/key concepts in a sidebar guide that collapses on phones.

- Use Title Case for headings/actions; fix saved-record and recommended-role hover colors, add pressed/disabled/focus palettes, clearer field borders and semantic confirmation/status colors, with rendered contrast regressions.

- Add a guided preview, explanatory role cards and role switching, exact-amount feedback, status explanations, optional technical/scenario details and keyboard-friendly dialogs; expand browser regressions.

- Add standalone stablecoin invoicing preview: Business invoice → payer request approval → separate simulated authorization → synthetic receipt.
- Add scoped roles/cookies, strict schemas, immutable intents, exact amounts, idempotency and explicit unresolved states.
- Add encrypted PostgreSQL/inbox foundations, signed OIDC doubles, HTTP tests, Chromium/axe journeys, no-secret CI and independent extraction checks.
- Document actual SDK limitations, Console/provider/signer prerequisites and pending live gates. Production unsupported.

## Unreleased: Sandbox Member Invoicing

Implemented an explicit sandbox BFF/UI separate from preview: confidential Auth0/Cognito member enrollment/session callbacks, canonical wallet/readiness, current policies, bounded self sandbox funding, encrypted durable invoice/request operations, named-payer decisions, requester cancellation, exact resulting-payment authorization and controlled signing handoff. Added authoritative polling/recovery, activity and confirmation-only receipts with a separate accessible guided UI. New local signed-proof/HTTP/PostgreSQL and browser tests keep synthetic evidence distinct from live provider, signature and settlement checks.
