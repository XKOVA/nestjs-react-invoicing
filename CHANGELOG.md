# Changelog

## 0.1.0-preview.2 (December 14, 2026)

### Release Highlights

- Pin the server SDK to `0.1.0-alpha.24`. Alpha.24 adds an optional verified sign-in email to member enrollment. The starter does not send it, so enrollment is unchanged.
- Keep the invoice list after an expiring API key and its member connection are replaced. Invoices saved under the earlier connection are listed read-only as `retired` (**Earlier Connection**) and every action on them is refused with an explanation. Records from another environment are withheld and counted in the new `withheld` list field instead of refusing the whole list. Invoice responses gain a required `connection` field.
- Keep the funding view after the same replacement. `GET /api/live/funding` adds `retired` (earlier-connection reviews from saved state, read-only, retries refused before any XKOVA call) and `withheld` (another environment or an unmatched checkpoint) instead of refusing the whole view. Each connection keeps its own active review, and the last result read is saved on its record.

## 0.1.0-preview.1 (December 6, 2026)

### Release Highlights

- Pin the server SDK to `0.1.0-alpha.23`.
- Keep keyboard focus in the draft editor after saving changes. Show token identity and check wallet readiness for the selected chain.
- Verify Cognito sign-in, invoice issuance and pending payment-request readback in the public sandbox.

### Earlier Preview Changes

- Use Node.js 26.14.0 with its bundled npm 11.21.3 and Node.js 26 type definitions.
- Add a Bring Your Own Sign-On section to the README and a guide for other OIDC providers. Remove the provider sign-out URL from the Auth0 and Cognito guides, since the starter does not call provider logout, and document the optional webhook route and its variables. Rewrite the public docs in plain language.
- Add an `oidc` provider ID for any other OpenID Connect provider, alongside `auth0` and `cognito`. The provider file now holds one to three records. The `oidc` ID is tested only with a simulated provider.
- Accept another XKOVA installation only through explicit server configuration: optional `XKOVA_ALLOWED_API_ORIGINS` (exact `https://` origins added to the built-in `https://sandbox-api.xkova.com`) and optional `XKOVA_SIGNING_ORIGIN` (default `https://sign.xkova.com`), both validated strictly at startup.
- Override `ws` to `8.23.0` (GHSA-37g9-w4hg-h9qr, reached through `viem`); `npm audit` reports 0 vulnerabilities. `viem` is unchanged.
- Update dependencies to the latest release in their current major version, including NestJS 12.6.3, Vite 8.4.1, Playwright 1.65.2, openid-client 6.9.1 and jose 6.2.19. TypeScript stays on 5.9.3.
- Update the CI actions to `actions/checkout` 7.0.1 and `actions/setup-node` 7.1.0, pinned by commit.
- Update the exact public server SDK pin to `0.1.0-alpha.19`. Check the selected chain's own wallet-readiness entry, not the aggregate status, before funding, issuance, approval and signing, show per-chain readiness and re-read while an action chain is not ready. Answer `wallet_monitoring_not_ready` with 503 `WALLET_MONITORING_NOT_READY` and `Retry-After`, never retrying a mutation. Classify session ends with `isXKOVAMemberSessionTerminalError`, keep the SDK's persisted refresh ceiling consistent, and show payment failure detail. Replace em dashes in UI strings and documentation headings. Opt-in embedded/in-page presentations, step plans, `net_amount` and recipient notification are not adopted.

- Keep the complete OIDC callback for RFC 9207 issuer/state validation and verify standard assurance claim shapes.

- Add exact-pinned TourKit React 0.2.0 full-process guides with state-aware chapters, explicit action handoffs, pause/resume/end, native-modal focus and complete guided browser journeys.

- Add viewport toasts for requests, errors, refreshes and result changes, including inside modals; add safe detail dialogs and keep input/role scope intact.

- Move continuation after the workspace/review, keep progress above it, and explain the demo/roles/key concepts in a sidebar guide that collapses on phones.

- Use Title Case for headings/actions; fix saved-record and recommended-role hover colors, add pressed/disabled/focus palettes, clearer field borders and semantic confirmation/status colors, with rendered contrast regressions.

- Add a guided preview, explanatory role cards and role switching, exact-amount feedback, status explanations, optional technical/scenario details and keyboard-friendly dialogs; expand browser regressions.

- Add standalone stablecoin invoicing preview: Business invoice → payer request approval → separate simulated authorization → synthetic receipt.
- Add scoped roles/cookies, strict schemas, immutable intents, exact amounts, idempotency and explicit unresolved states.
- Add encrypted PostgreSQL/inbox foundations, signed OIDC doubles, HTTP tests, Chromium/axe journeys, no-secret CI and independent extraction checks.
- Document actual SDK limitations, Console/provider/signer prerequisites and pending live checks. Production unsupported.

## Unreleased: Sandbox Member Invoicing

Implemented an explicit sandbox BFF/UI separate from preview: confidential Auth0/Cognito member enrollment/session callbacks, canonical wallet/readiness, current policies, bounded self sandbox funding, encrypted durable invoice/request operations, named-payer decisions, requester cancellation, exact resulting-payment authorization and controlled signing handoff. Added authoritative polling/recovery, activity and confirmation-only receipts with a separate accessible guided UI. New local signed-proof/HTTP/PostgreSQL and browser tests keep synthetic results distinct from live provider, signature and settlement checks.
