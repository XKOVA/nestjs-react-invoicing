# XKOVA Stablecoin Invoicing Starter

A reference application for stablecoin invoicing on XKOVA. A business member issues an invoice, a named payer member approves it and signs the payment on the XKOVA-hosted signing page, and both see a receipt once XKOVA confirms the payment. It is built with NestJS, React, Vite and strict TypeScript.

Status: Preview release. Production use is not supported.

Tested: member sign-in with Auth0 and Amazon Cognito, and the invoice journey against an XKOVA sandbox environment on Avalanche Fuji.

## Contents

- [Bring Your Own Sign-On](#bring-your-own-sign-on)
- [Explore Without an Account](#explore-without-an-account)
- [Run the Sandbox Application](#run-the-sandbox-application)
- [Commands](#commands)
- [Documentation](#documentation)
- [License and Contacts](#license-and-contacts)

## Bring Your Own Sign-On

This starter is an XKOVA integration behind your own identity provider: Auth0, Amazon Cognito or another OIDC provider. Both invoice roles, the requester who issues the invoice and the payer who pays it, are members who sign in through that provider.

How it works:

1. Your provider signs the member in. The starter server receives the authorization code on its callback route.
2. The server redeems the code, verifies the ID token and exchanges it for an XKOVA member session. The browser only holds an opaque cookie.
3. The server asks XKOVA to provision the member's wallet and creates invoices and payment requests through the XKOVA API.
4. To pay, the payer authorizes the exact payment with a fresh sign-in at your provider, then signs it on the XKOVA-hosted signing page.
5. The server reads the confirmed payment from the XKOVA API before it shows a receipt.

```mermaid
flowchart LR
  Browser -->|1. Sign in| Provider[Your identity provider]
  Provider -->|Authorization code| Server[Starter server]
  Server -->|2. ID token for member session| API[XKOVA API]
  Server -->|3. Wallet, invoices, payment requests| API
  Browser -->|4. Fresh sign-in, then sign payment| Signing[XKOVA-hosted signing page]
  Server -->|5. Read confirmed result| API
```

### What You Configure in Your Provider

| Setting          | Value                                                                                           |
| ---------------- | ----------------------------------------------------------------------------------------------- |
| Application type | Confidential web application with a client secret (Client Secret Post)                          |
| Grant            | Authorization Code with S256 PKCE                                                               |
| Scopes           | `openid email profile`                                                                          |
| ID token signing | RS256                                                                                           |
| Sign-in callback | `https://localhost:5444/api/auth/{provider}/callback`                                           |
| Payment callback | `https://localhost:5444/api/member-actions/{provider}/callback`                                 |
| Fresh sign-in    | The starter sends `prompt=login` and the maximum age XKOVA requires; the provider must honor it |

`{provider}` is `auth0`, `cognito` or `oidc`. Use `oidc` for any other OIDC provider; it is tested only with a simulated provider.

### What You Configure in the XKOVA Console

- A member authentication application (OIDC) under **Settings → Member Authentication** with your provider's issuer, client ID as audience, JWKS URI, RS256 and nonce binding.
- The exact allowed origin `https://localhost:5444` and both callbacks above, each with purpose `authorization_result`.
- A dedicated sandbox API key under **Settings → API keys**, bound to that application.

The server checks these registrations at startup and stops if any value differs from its configuration.

API keys expire, and a member authentication application cannot be moved to a new key, so replacing an expiring key means a new application and key. Invoices and funding reviews you already saved stay visible after the replacement, marked as from an earlier connection and read-only; new invoices and funding use the new connection. See [existing invoices and funding after replacing a key or connection](docs/live-integration.md#existing-invoices-and-funding-after-replacing-a-key-or-connection).

### Provider Guides

- [Auth0](docs/providers/auth0.md)
- [Amazon Cognito](docs/providers/cognito.md)
- [Other OIDC providers](docs/providers/oidc.md)

## Explore Without an Account

The synthetic preview runs the whole journey with fixture data. It needs no provider, XKOVA account or keys.

Use Node 26.14.0, npm 11.21.3 and OpenSSL with `-addext` support.

```sh
npm ci --ignore-scripts
npm run preview
```

Open [https://localhost:3444](https://localhost:3444). The certificate is self-signed and generated locally. Accept the browser warning, or place your own trusted certificate at `.local/tls/cert.pem` and `.local/tls/key.pem`. No system trust store is changed. Port 3444 must be free.

1. Atlas Studio creates INV-001 for Alice and issues the payment request.
2. Choose **Continue as Alice**. Alice adds fixture funds, approves the request, then simulates authorization.
3. After the synthetic confirmation, Alice or Atlas Studio opens the printable receipt.
4. Bob and the other business cannot read that invoice.

Addresses, balances, approvals and receipts in the preview are fixtures. There are no keys, signatures or calls to XKOVA. State is held in memory and resets on restart. The preview refuses provider and XKOVA settings in its environment, and no `.env` file is loaded.

**Start Guided Tour** walks through each step and hands control back to you before every action. You can pause, resume or end it. **Switch Demo Role** changes the fixture identity and keeps saved records. See the [preview walkthrough](docs/experience.md).

## Run the Sandbox Application

`npm run start:sandbox` runs the sandbox application at https://localhost:5444 with your own PostgreSQL database, provider applications and XKOVA sandbox. Follow the [sandbox integration guide](docs/live-integration.md).

The requester is the signed-in member. The payer signs in with their own identity in a separate browser context. An invoice uses fixed line totals, one eligible asset and network, and the payer's account-holder ID. Issuing freezes the invoice. Payer approval creates a payment; fresh authorization, signing and confirmation are separate steps. The requester can cancel a pending request and the payer can decline it. The payer can also cancel an unsigned payment. Receipts appear only after a confirmed read from XKOVA. An uncertain response keeps the same operation for reconciliation and is never replaced automatically.

Wallet actions check readiness for the chain of the selected asset only. The sandbox dUSDC asset is on Avalanche Fuji, chain ref `43113`.

Recovery uses polling of XKOVA member resources. An optional signed webhook route is off by default; see [webhook receipts](docs/webhook-original-receipts.md).

## Commands

| Command                             | Purpose                                                                |
| ----------------------------------- | ---------------------------------------------------------------------- |
| `npm run preview`                   | Synthetic preview at https://localhost:3444                            |
| `npm run start:sandbox`             | Sandbox application; requires private server configuration             |
| `npm run dev`                       | Watch contract, API and UI builds; refresh the browser manually        |
| `npm run build`                     | Build all workspaces and browser notices                               |
| `npm run check`                     | Build, type checks, formatting, source and link checks, license checks |
| `npm test`                          | Unit tests, signed OIDC double tests and local HTTP tests              |
| `npm run test:db`                   | PostgreSQL tests in a disposable Docker container                      |
| `npx playwright install chromium`   | Install the bundled test browser                                       |
| `npm run test:e2e`                  | Chromium journeys, keyboard, narrow layout and axe checks              |
| `npm run test:e2e:sandbox`          | Sandbox UI against browser API doubles                                 |
| `npm run test:standalone`           | Install, check, build and test a copied folder                         |
| `npm run test:live`                 | Reports that live checks are not run here; exits 2                     |
| `npm run format`                    | Format code and docs                                                   |
| `npm run licenses` / `npm run sbom` | Check locked licenses / generate a CycloneDX inventory                 |

Build before browser tests. Browser tests start their own server on `E2E_PORT` and a tour server on `E2E_TOUR_PORT` (default `E2E_PORT + 100`). Both ports must be free. If the preview is running on 3444, use `E2E_PORT=4444 npm run test:e2e`. Ordinary tests need no accounts or service credentials.

## Documentation

- [Sandbox integration](docs/live-integration.md)
- [XKOVA Console setup](docs/setup-xkova-console.md)
- [Architecture](docs/architecture.md)
- [Configuration](docs/configuration.md)
- [SDK usage](docs/sdk-usage.md)
- [Signer boundaries](docs/signers.md)
- [Testing](docs/testing.md)
- [Optional live testing](docs/optional-live-testing.md)
- [Compatibility](docs/compatibility.md)
- [Troubleshooting](docs/troubleshooting.md)
- [Preview walkthrough](docs/experience.md)
- [Contributor guide for coding agents](AGENTS.md)
- [Contributing](CONTRIBUTING.md)
- [Changelog](CHANGELOG.md)

The preview publishes its API description at https://localhost:3444/api/openapi.json. `/health/live` and `/health/ready` report the mode and persistence.

## License and Contacts

License: [Apache-2.0](LICENSE), the same license as `@xkova/sdk`. See [dependency attribution](NOTICE.md).

Maintainer: XKOVA Developer Experience, developers@xkova.com.

Security reports: security@xkova.com. See [SECURITY](SECURITY.md).
