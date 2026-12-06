# Contributor Guide for Coding Agents and Humans

Read [README](README.md), [architecture](docs/architecture.md), [SDK usage](docs/sdk-usage.md) and [compatibility](docs/compatibility.md) before changing code. This starter is a credential-free synthetic preview plus a separate sandbox member BFF/UI for stablecoin invoicing on XKOVA.

## Commands

Use Node 26.14.0 and npm 11.21.3.

| Command                                         | Purpose                                                                               |
| ----------------------------------------------- | ------------------------------------------------------------------------------------- |
| `npm ci --ignore-scripts`                       | Install from the lockfile                                                             |
| `npm run preview`                               | Synthetic preview at https://localhost:3444                                           |
| `npm run start:sandbox`                         | Sandbox BFF/UI at https://localhost:5444; see [integration](docs/live-integration.md) |
| `npm run check`                                 | Build, test types, formatting, hygiene/link and license checks                        |
| `npm test`                                      | Unit and local HTTP tests                                                             |
| `npm run test:db`                               | Real PostgreSQL tests in a disposable Docker container                                |
| `npm run test:e2e` / `npm run test:e2e:sandbox` | Bundled Chromium journeys (build first)                                               |
| `npm run test:standalone`                       | Copied-folder install/check/build/test                                                |
| `npm run format`                                | Apply Prettier                                                                        |

Browser tests own their ports (`E2E_PORT`, `E2E_TOUR_PORT` defaulting to `E2E_PORT + 100`, `E2E_SANDBOX_PORT`). Use `E2E_PORT=4444 npm run test:e2e` while the preview runs on 3444. An occupied port fails the run; never stop another process to free it. `npm run test:live` only reports that live journeys are not run here and exits 2.

## File Map

- `packages/contracts/src/`: strict shared browser projections and preview fixture identities.
- `apps/api/src/invoices/`, `preview/`, `auth/`: preview domain state machine, thin routes and opaque preview cookies.
- `apps/api/src/auth/oidc.ts`: provider discovery, authorization URL and ID token checks. Provider guides are in `docs/providers/` (Auth0, Cognito, other OIDC).
- `apps/api/src/sandbox/`: OIDC callbacks and sessions (`member-auth.ts`), invoices and payment requests (`invoices.ts`), funding (`funding.ts`), per-chain readiness (`wallet-readiness.ts`), configuration (`config.ts`, `xkova-origins.ts`), routes (`app.ts`) and optional webhook events (`events.ts`).
- `apps/api/src/persistence/`, `webhooks/`: encrypted store and signed webhook inbox.
- `apps/web/src/app/`, `components/`: preview UI; `apps/web/src/sandbox/`: sandbox UI and tour chapters.
- `tests/`, `migrations/`, `scripts/`: tests and synthetic fixtures, versioned schema, local tooling.

## Invariants

- This app is an XKOVA API customer. Use only published `@xkova/sdk` methods and documented public APIs; never invent methods, headers or permissions. Verify against [public docs](https://docs.xkova.com/llms.txt) and the installed types.
- No local signing. Wallet signatures happen only on the XKOVA-hosted signing page, reached through the server-validated exchange redirect on `XKOVA_SIGNING_ORIGIN`. Never store or ship private keys.
- Credentials stay server-side: API keys, client secrets, provider proofs and XKOVA sessions never reach the browser, `VITE_*`, errors, JSON or logs. The browser only holds opaque cookies.
- Derive member identity and authority from the verified session and exact provider binding. Never trust browser-selected IDs or link identities by email.
- Never auto-retry a mutation. Persist idempotency keys before dispatch; after an ambiguous response, reconcile the existing operation instead of issuing another.
- Check each single-chain action against that chain's entry in wallet readiness `chains`, never the aggregate `status`.
- Amounts are decimal strings and integer base units. Receipts appear only after an authoritative confirmed read; keep pending, unknown and failed states explicit.
- XKOVA API and signing origins come only from validated server configuration (`XKOVA_API_URL`, `XKOVA_ALLOWED_API_ORIGINS`, `XKOVA_SIGNING_ORIGIN`). Preview creates no upstream client and refuses `XKOVA_*` settings; sandbox fails closed with no fixture fallback.
- Keep strict TypeScript, runtime validation at boundaries and JSDoc on exported functions and non-obvious invariants.
- Keep this folder self-contained: no parent paths, sibling imports or private packages. Never commit `.env` files, TLS keys, auth state or live recordings.

## UI Conventions

Title Case for application-owned headings, buttons and dialog titles; sentence case for help text. Use the local `NotificationsProvider` for request, error and result toasts; errors are dismissible and never retry a mutation. Tour controls never call mutation handlers. See the [experience guide](docs/experience.md).

See [CONTRIBUTING](CONTRIBUTING.md) for the change workflow.
