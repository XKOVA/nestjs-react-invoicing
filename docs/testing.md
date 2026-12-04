# Testing

Run `npm run check` and `npm test` for every change. Add `npm run test:db`, `npm run build` followed by `npm run test:e2e`, and `npm run test:standalone` when a change touches persistence, the UI or packaging. None of these need accounts or service credentials. Public CI uses no secrets, read-only permissions and Actions pinned to a revision. Never run fork code with credentials. Live checks are optional; see [optional live testing](optional-live-testing.md).

## Contents

- [Unit and HTTP Tests](#unit-and-http-tests)
- [Database Tests](#database-tests)
- [Browser Tests](#browser-tests)
- [Sandbox Tests](#sandbox-tests)
- [Screenshots](#screenshots)

## Unit and HTTP Tests

Unit tests cover authority, frozen reviews, amount precision, state transitions and retry identity. OIDC tests use locally signed tokens and HTTPS fetch doubles to reject a wrong signature, issuer, audience, nonce or expiry. HTTP tests bind ephemeral ports and check cookie uniqueness, Origin and CSRF, strict input, redacted responses, resource scope, duplicate retries and refusal after logout.

## Database Tests

`npm run test:db` creates its own uniquely named PostgreSQL container and stops it afterward. It covers the migration command, encrypted reads after restart, locks across instances, checkpoints that survive failures, no resurrection of deleted records, expiry and cleanup, and key rotation. Inbox tests cover tampering, size limits, deduplication, rollback of failed processing, and concurrent or restarted workers. The SDK's member sign-in, refresh and logout helpers run against PostgreSQL and controlled upstreams.

If Docker or a browser engine is unavailable, report the check as failed or not run, never as passed.

## Browser Tests

Browser tests use bundled headless Chromium on their own port (default 3444, override with `E2E_PORT=4444`), state-based waits, no retries, desktop and 390px layouts, keyboard use and axe. They block external requests.

`tests/e2e/feedback.spec.ts` covers persistent errors after scrolling, support-details dialogs, Escape, focus and dismissal, single-attempt failures and mobile errors above dialog backdrops. Notification timing uses a controlled browser clock.

The `guided-tour` project runs its own fresh server on `E2E_TOUR_PORT` (default `E2E_PORT + 100`). Both ports must be free. `tests/e2e/tour.spec.ts` covers the full journey, role hand-offs and synthetic results through the real tour controls, plus opt-in start, Back and arrow keys, Escape and focus, mobile and reduced-motion layout, a missing target, and no actions from tour buttons.

The [preview walkthrough](experience.md) maps the UI behavior these tests cover. Failure injection only aborts requests or returns an explicit error; it never fakes a successful upstream action.

## Sandbox Tests

`tests/fixtures/oidc-upstream.ts` is a synthetic provider and XKOVA API double with no network fallback. It signs RS256 tokens and checks state, nonce, PKCE, client and callback.

- `tests/integration/sandbox-bff.test.ts` tests callbacks, sessions, recovery and ownership against PostgreSQL.
- `tests/integration/sandbox-invoices.test.ts` tests all four requester and payer provider combinations, catalog, amount, revision and party checks, refusal for other members, saved attempts after response loss and restart, fresh authorization and signing-origin checks, sandbox funding and receipts only after confirmation.

`npm run test:e2e:sandbox` starts a fresh server on `E2E_SANDBOX_PORT` (default 7444) and drives the sandbox UI against labeled browser API doubles, with separate requester and payer contexts, review, tour isolation, preserved input, mobile, error and receipt focus, and axe. It never contacts Auth0, Cognito or XKOVA. Traces and video are off.

None of these tests produce a real wallet signature or cover real member registration, funding or on-chain settlement.

## Screenshots

Main browser journeys save named synthetic screenshots under `test-results/.../steps/` and attach them to Playwright results. Failure screenshots are limited to synthetic loopback pages. Output is ignored by Git. No provider sign-in, token, credential, cookie or real signing image belongs in this repository.
