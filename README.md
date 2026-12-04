# XKOVA stablecoin invoicing starter

Standalone NestJS + React/Vite, strict TypeScript, JSDoc, shared runtime schemas and public credential-free tests.

**Status: preview release.** A runnable synthetic preview plus a sandbox member BFF/UI. The sandbox composition supports normal Auth0/Cognito callbacks, exact external-member enrollment, confidential sessions, canonical wallet/readiness, bounded funding, current policies, durable invoices/payment requests and their separately authorized payments. The XKOVA-hosted signing page performs the actual wallet ceremony; the app reconciles authoritative state before receipts. Production use is not supported. See [sandbox setup](docs/live-integration.md) and [compatibility](docs/compatibility.md) for tested versions and live coverage.

## Run locally

Use Node **22.23.4**, npm **10.9.9** and OpenSSL with `-addext`. Docker is needed only for database tests.

Tested versions: server SDK `@xkova/sdk` **0.1.0-alpha.19** (exact pin), NestJS 12.3.3, React 19.3.1, Vite 8.3.5, TypeScript 5.9.3, PostgreSQL 17.11, Playwright 1.64.1. See [compatibility](docs/compatibility.md) for the full matrix and live coverage.

```sh
npm ci --ignore-scripts
npm run preview
```

Open [https://localhost:3444](https://localhost:3444). The generated localhost certificate is self-signed; accept its local warning or use your own trusted certificate at `.local/tls/cert.pem` and `.local/tls/key.pem`. No trust store is changed. This app has its own cookie name and port; it can coexist with the other starters. Port 3444 must be free; never stop someone else's application.

1. Atlas Studio creates INV-001 for Alice and issues the payment request.
2. Follow **Continue as Alice**; she can add fixture funds, approve the request, then separately simulate authorization.
3. After synthetic confirmation, Alice or Atlas Studio opens the printable receipt.
4. Bob and the other business cannot read that invoice.

Preview business invoice → payer request approval → separate simulated authorization → synthetic receipt. All addresses, balances, approvals, state transitions and receipts are fixtures. No keys, real signatures or upstream calls exist in preview. State is in memory and resets on restart. Preview refuses inherited provider/XKOVA configuration; use a clean environment. No `.env` (including a parent's) is automatically loaded.

**Start Guided Tour** spotlights each task, then returns control to you before an action; it continues through the saved outcome and role handoffs. You can pause, resume or end it. The guided walkthrough explains the next role and action, validates amount precision, and distinguishes pending, unresolved and confirmed outcomes. **Switch Demo Role** preserves saved records; advanced roles/scenarios and technical IDs are available on demand. Actions and outcomes show viewport toasts; errors offer modal details without requiring a scroll to the top. See the [interactive walkthrough and UI maintenance guide](docs/experience.md).

## Sandbox Application

Use [the sandbox integration guide](docs/live-integration.md) to run the distinct `npm run start:sandbox` entry at **https://localhost:5444** with your own dedicated PostgreSQL database, sandbox member applications and private runtime configuration. Preview remains available on 3444. Startup verifies exact public registrations and fails closed without changing provider/Console configuration. Wallet actions gate on the reviewed chain's own readiness entry (the sandbox dUSDC asset is on Avalanche Fuji, chain ref `43113`), so a lagging other chain never blocks them.

A requester is this application's signed-in member, not an institution staff/merchant grant. A named payer signs in through their own Auth0/Cognito identity in a separate browser context. Invoice drafts use fixed line totals, one certified catalog asset/network and one existing account-holder ID. Issuance freezes the revision. Payer approval creates a payment; fresh authorization, actual wallet signing and authoritative confirmation are separate. Requester-only pending-request cancellation and payer-only decline are supported. The named payer can separately recover and cancel an unsigned resulting payment; an expired signing deadline disables signing and is never extended. Receipts require a fresh confirmed read. Unknown responses retain the same operation for reconciliation, never automatic replacement.

Sandbox recovery uses authoritative member polling; the webhook inbox is a tested foundation without an advertised active route/subscription.

## Commands

| Command                             | Purpose                                                                                |
| ----------------------------------- | -------------------------------------------------------------------------------------- |
| `npm run start:sandbox`             | Explicit confidential sandbox BFF/UI; requires validated private configuration         |
| `npm run dev`                       | Watch contract/API/UI builds; refresh browser manually                                 |
| `npm run build`                     | Build all local workspaces and browser notices                                         |
| `npm run check`                     | Build, source/test types, formatting, source/bundle/link and license checks            |
| `npm test`                          | Domain, signed OIDC-double and actual local HTTP tests                                 |
| `npm run test:db`                   | Real isolated PostgreSQL tests, never a shared DB                                      |
| `npx playwright install chromium`   | Install bundled test browser                                                           |
| `npm run test:e2e`                  | Own HTTPS server, Chromium journeys, keyboard/narrow layout and axe                    |
| `npm run test:e2e:sandbox`          | Fresh isolated sandbox UI doubles; separate requester/payer contexts and accessibility |
| `npm run test:standalone`           | Independent copied-folder install/check/build/test                                     |
| `npm run test:live`                 | Report unexecuted optional coverage; exit 2, no release gate                           |
| `npm run format`                    | Format code/docs                                                                       |
| `npm run licenses` / `npm run sbom` | Check locked licenses / generate ignored CycloneDX inventory                           |

Build before browser tests. Browser tests also own a fresh tour server on `E2E_TOUR_PORT` (default `E2E_PORT + 100`); both ports must be free. If the preview is already running, use `E2E_PORT=4444 npm run test:e2e` for a separate test server; occupied ports are never stopped or reused. Ordinary tests require no accounts, AWS credentials or service secrets. Each folder owns its manifests/lockfile, CI, migrations, source, tests and documentation; no sibling/parent runtime dependency exists.

## Code and setup

- [Architecture and code paths](docs/architecture.md), [configuration](docs/configuration.md), [testing/evidence](docs/testing.md)
- [Console setup and explicit incomplete gates](docs/setup-xkova-console.md)
- [Auth0 recipe](docs/providers/auth0.md), [Cognito recipe](docs/providers/cognito.md), [signer boundaries](docs/signers.md)
- [Troubleshooting](docs/troubleshooting.md), [AGENTS](AGENTS.md), [contributing](CONTRIBUTING.md), [security](SECURITY.md)
- [Optional live testing](docs/optional-live-testing.md), [compatibility](docs/compatibility.md), [SDK usage](docs/sdk-usage.md), [changelog](CHANGELOG.md)

Requests are documented at [local OpenAPI](https://localhost:3444/api/openapi.json); strict shared schemas define browser projections. `/health/live` and `/health/ready` identify preview and ephemeral persistence.

License: [Apache-2.0](LICENSE), matching public `@xkova/sdk@0.1.0-alpha.19`. [Dependency attribution](NOTICE.md). Maintainer: XKOVA Developer Experience (developers@xkova.com). Report vulnerabilities privately to security@xkova.com; see [security](SECURITY.md).

Feedback uses exact-pinned Sonner: routine navigation/refresh stays quiet, meaningful requests and outcomes have compact viewport notices, and errors offer dismissible safe details. See [UI maintenance](docs/experience.md#notifications-and-information-dialogs).

See [SDK Usage](docs/sdk-usage.md) for the current SDK boundaries and reviewed integration paths.
