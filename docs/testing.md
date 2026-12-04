# Testing

Run `npm run check`, `npm test`, `npm run test:db`, build then `npm run test:e2e`, and `npm run test:standalone` when packaging changes. None of these need accounts or service credentials. Public CI uses no secrets, read-only permissions and revision-pinned Actions. Live checks are optional; see [optional live testing](optional-live-testing.md). Never run fork code with credentials.

Unit tests exercise product authority, frozen reviews, exact precision, state transitions and retry identity. OIDC tests use genuinely signed local fixture tokens and controlled HTTPS fetch doubles to reject wrong signature, issuer, audience, nonce or expiry. HTTP tests bind ephemeral ports and verify cookie uniqueness, Origin/CSRF/strict input, response redaction, resource scope, duplicate retries and logout denial.

Real PostgreSQL tests cover the migration CLI, encrypted restart reads, cross-instance locks, durable checkpoints after failure, no deleted-record resurrection, TTL/cleanup CLI and key rotation. Raw-body inbox tests cover tampering, size, deduplication, failed processing rollback and concurrent or restarted workers. The published member-BFF callback/refresh/logout helper is exercised with PostgreSQL and controlled upstreams. `test:db` creates only its own uniquely named PostgreSQL container and stops it afterward.

Browser tests use bundled headless Chromium, their own port (default 3444, override with `E2E_PORT=4444`), bounded state assertions, no retries-to-green, desktop/390px layout, keyboard activation and axe. They reject external browser requests. If a required engine or database is unavailable, report the check as failed or not run, never passed.

Preview is ephemeral. No deterministic test certifies real member registration, signatures, funding or on-chain settlement. Inbox/store primitives do not imply a wired ingress or worker.

The [experience guide](experience.md) maps the guided walkthrough, inline validation, role handoffs, dialog focus and failure feedback. Failure injection only aborts requests or returns an explicit error; it never fabricates a successful upstream action.

## Screenshot Checkpoints

Main browser journeys save named synthetic checkpoints under each test's `test-results/.../steps/` and attach them to Playwright results. Failure capture is restricted to visibly synthetic loopback pages. Output is ignored by Git. No provider login, token, credential, cookie or real signing image belongs in this repository.

## Notification Regressions

`tests/e2e/feedback.spec.ts` covers persistent viewport errors after scrolling, safe support-details dialogs, Escape/focus/dismissal, single-attempt failure behavior and mobile errors above native modal backdrops. Notification timing uses a controlled browser clock.

## Guided-Tour Project

The `guided-tour` project owns a second fresh fixture server. `E2E_TOUR_PORT` defaults to `E2E_PORT + 100` (4544 with a 4444 base). Both ports must be free and distinct; an occupied port fails the run and is never stopped or reused. `tests/e2e/tour.spec.ts` covers the primary process, role handoffs and synthetic results through the actual TourKit controls, plus opt-in start, Back/arrow keys, Escape/focus, mobile/reduced-motion layout, safe target failure and no mutations from explanatory controls.

## Sandbox Composition Tests

`tests/fixtures/oidc-upstream.ts` is a synthetic provider and customer-API double with no network fallback. It signs local RS256 JWTs and verifies state/nonce/PKCE/client/callback details. `tests/integration/sandbox-bff.test.ts` tests the mounted callbacks, session, recovery and ownership boundaries against PostgreSQL. `sandbox-invoices.test.ts` tests all four requester/payer provider permutations, exact catalog/amount/revision/party correlation, actor denial, retained upstream attempts after response loss and restart, fresh proof and signing-origin checks, bounded self funding and confirmation-only receipts. None of these doubles produce a real wallet signature.

`npm run test:e2e:sandbox` owns a separate fresh server on `E2E_SANDBOX_PORT` (default 7444). It drives the sandbox React entry against labeled browser API doubles, with separate requester/payer contexts, exact review, tour mutation isolation, input/retry preservation, mobile/error/receipt focus and axe. It never contacts Auth0, Cognito or XKOVA. Traces and video are disabled.
