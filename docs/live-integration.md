# Sandbox Member Integration

`npm run start:sandbox` runs the sandbox application: a separate React UI and a NestJS server at https://localhost:5444 that keeps all credentials server-side. The preview stays on 3444 and makes no calls to XKOVA.

The sandbox application covers member sign-in, wallet provisioning and readiness, sandbox funding, policy consent, invoice drafts, payment requests, approval, decline and cancellation, fresh authorization of the exact payment, the hand-off to the XKOVA-hosted signing page, polling for the result, activity and receipts. It has no fixture fallback. Tested versions and coverage are in [compatibility](compatibility.md).

## Contents

- [Members and Roles](#members-and-roles)
- [Run With Your Own Resources](#run-with-your-own-resources)
- [Server Field Map](#server-field-map)
- [Callback Routes](#callback-routes)
- [Recovery and Financial Boundaries](#recovery-and-financial-boundaries)
- [Retention and Operations](#retention-and-operations)

## Members and Roles

The requester is the member signed in to this application. No institution staff or merchant role is involved. The payer must be a member of the same tenant and workspace, with their own wallet on the same chain, the required consents and enough balance for the amount and fees. The requester enters the payer's exact account-holder ID. The app has no member directory and never links identities by email.

## Run With Your Own Resources

Use the Node and npm versions in the README, a dedicated PostgreSQL database, your own confidential OIDC applications and your own XKOVA sandbox credentials. No `.env` file is read. Keep the provider file and TLS key readable only by you and outside the source tree. Do not reuse another application's provider registrations.

1. Install and build: `npm ci --ignore-scripts` and `npm run build`.
2. Migrate your database: `DATABASE_URL=... npm run db:migrate`. Migrations are versioned and run in order. Nothing is reset or deleted.
3. Set the server variables below in your private runtime environment, including `APP_MODE=sandbox`, `APP_ORIGIN=https://localhost:5444`, `PORT=5444`, `TLS_KEY_FILE` and `TLS_CERT_FILE`. `npm run cert` can generate a self-signed localhost certificate under `.local/tls/`.
4. Run `npm run start:sandbox`. At startup the server reads the XKOVA member authentication registration and checks the workspace, provider namespace, issuer, audience, JWKS URI, configuration version, origin and both callbacks. Any difference stops startup. Startup makes no changes, funding requests, enrollments or wallet requests.
5. Open the requester and the payer in separate browser profiles and sign in with the provider each one uses.

Sign-in, fresh authorization, wallet signing and confirmed payment are separate states. Production URLs, live keys and production mode are rejected. An occupied port stops startup.

## Server Field Map

| Variable                                                                            | Meaning                                                                             | Classification and Check                                        |
| ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `APP_ORIGIN`, `PORT`                                                                | Exact HTTPS application origin and listener port                                    | Public; the sandbox default is 5444                             |
| `TLS_KEY_FILE`, `TLS_CERT_FILE`                                                     | Local HTTPS key and certificate                                                     | The key is secret; never commit either file                     |
| `DATABASE_URL`                                                                      | Dedicated starter PostgreSQL database                                               | Secret; run migrations before startup                           |
| `RECORD_ENCRYPTION_KEY`                                                             | 32 random bytes as 64 lowercase hex characters                                      | Secret; keep it with your encrypted database backups            |
| `CSRF_SECRET`                                                                       | A different 32 random bytes as 64 lowercase hex characters                          | Secret; signs CSRF tokens and request-limit keys                |
| `XKOVA_API_URL`                                                                     | `https://sandbox-api.xkova.com`, or an origin listed in `XKOVA_ALLOWED_API_ORIGINS` | Public; exact origin with no path                               |
| `XKOVA_ALLOWED_API_ORIGINS`                                                         | Optional. Only for another XKOVA installation your XKOVA contact gives you          | Public; comma-separated exact `https://` origins                |
| `XKOVA_TENANT_ID`                                                                   | Sandbox tenant UUID                                                                 | Public; checked against the workspace at startup                |
| `XKOVA_WORKSPACE_ID`                                                                | Sandbox workspace UUID                                                              | Public; must match the registration                             |
| `XKOVA_SIGNING_ORIGIN`                                                              | Optional signing page origin; defaults to `https://sign.xkova.com`                  | Public; never taken from browser input                          |
| `OIDC_CONFIG_FILE`                                                                  | Absolute path to the provider file                                                  | Server path; never frontend configuration                       |
| `XKOVA_WEBHOOK_SECRET`, `XKOVA_WEBHOOK_OBSERVER_API_KEY`, `XKOVA_WEBHOOK_TENANT_ID` | Optional. Set all three to enable the webhook route                                 | Secret, secret, public; the tenant must equal `XKOVA_TENANT_ID` |

### Provider File

`OIDC_CONFIG_FILE` is a JSON array with one to three entries, one per provider ID. Each entry has these fields:

| Field                      | Value                                                                | Secret |
| -------------------------- | -------------------------------------------------------------------- | ------ |
| `id`                       | `auth0`, `cognito` or `oidc` (any other OIDC provider); each ID once | No     |
| `issuer`                   | Exact HTTPS issuer from provider discovery                           | No     |
| `jwksUri`                  | Exact HTTPS `jwks_uri` from provider discovery                       | No     |
| `clientId`                 | Provider client ID, also the ID token audience                       | No     |
| `clientSecret`             | Provider client secret                                               | Yes    |
| `providerNamespace`        | Provider namespace from the XKOVA registration                       | No     |
| `applicationId`            | XKOVA member authentication application UUID                         | No     |
| `publishableKey`           | Publishable key from the XKOVA registration                          | No     |
| `apiKey`                   | Sandbox API key, starting `xkv_test_`                                | Yes    |
| `apiKeyId`                 | Public `api_key_id` from the XKOVA registration                      | No     |
| `applicationConfigVersion` | Current configuration version of the XKOVA registration              | No     |
| `actionConnection`         | Optional, `auth0` only: database connection used for fresh sign-in   | No     |

Every value is fixed on the server, and the registration values must match XKOVA at startup. The application ID, publishable key and provider identifiers grant no authority on their own. Never put Management API tokens, AWS credentials, Console cookies, provider tokens or member sessions in this file. For another OIDC provider, see [other OIDC providers](providers/oidc.md).

### Another XKOVA Installation

By default the server accepts only `XKOVA_API_URL=https://sandbox-api.xkova.com` and the signing page `https://sign.xkova.com`. For another XKOVA installation your XKOVA contact gives you:

1. Set `XKOVA_ALLOWED_API_ORIGINS` to that installation's exact API origin. Separate several with commas.
2. Set `XKOVA_API_URL` to the same origin.
3. Set `XKOVA_SIGNING_ORIGIN` to its signing page origin.

Each origin must be `https://host[:port]` with no path, trailing slash, wildcard or IP address. Any other form stops startup with an error that does not repeat the value. Signing redirects go only to the configured signing origin. The browser never chooses either origin.

## Callback Routes

| Purpose             | Auth0                                | Cognito                                |
| ------------------- | ------------------------------------ | -------------------------------------- |
| Sign-in             | `/api/auth/auth0/callback`           | `/api/auth/cognito/callback`           |
| Fresh authorization | `/api/member-actions/auth0/callback` | `/api/member-actions/cognito/callback` |

Prefix each path with `https://localhost:5444`. Register both callbacks at the provider and in the XKOVA application with purpose `authorization_result`, and register the exact browser origin. Wildcards are not used.

Sign-in sends `max_age=300` and requires a recent `auth_time`. For fresh authorization, the maximum age and any required `acr` and `amr` values come from the XKOVA `beginMemberAction` response; the server requests them and checks the signed ID token. If your provider plan cannot meet them, fresh authorization fails.

## Recovery and Financial Boundaries

### Sign-In Recovery

Pending provider tokens, refresh credentials, callback state and invoice and funding attempts are encrypted with AES-256-GCM. PostgreSQL advisory locks serialize work across server instances. Each checkpoint is committed before the upstream call and survives later failures. If a provider code was redeemed but its result was not saved, the member signs in again. A saved callback can be retried with its original browser flow cookie; the provider code is never redeemed twice. Retrying a fresh authorization also requires the original payer session.

### Invoices and Payment Requests

Issuing freezes one invoice revision with its `token_deployment_id`, one named payer and an exact decimal amount and integer base-unit total. Payment requests have no lookup by idempotency key or unique memo. After a lost create response, the issuance stays unresolved; a request with a matching memo, amount or participants is never adopted. The same request with the same key can be replayed within one hour of the first attempt, inside the SDK's documented 24-hour idempotency window. After one hour the issuance stays blocked until it is reconciled against the exact resource or manually. No replacement request is sent.

A lost approval response is reconciled by reading the request's `spawned_txn_id`. Approve, decline, cancel and funding writes use the same one-hour retry limit; known resource IDs and saved funding keys can still be reconciled afterward. No mutation is retried automatically. Only the named payer decides a pending request, and only the requester cancels one. XKOVA checks balance, fees, policy and member permissions again on each call.

### Sandbox Funding

Funding is a separate action, limited to 100 USD per request, for dUSDC routes that offer sandbox funding. The server derives the member, savings and pool identifiers and the destination wallet from the member's own resources; the browser cannot choose them. Pending, failed, unknown and settled funding stay distinct. A funding response is not proof of settlement.

The selected catalog token carries its chain UUID and decimal EVM reference, such as `43113`. See [the chain descriptor](https://docs.xkova.com/networks.html#the-chain-descriptor). Funding requires the wallet's `chain_id` and `chain.ref` to match that token exactly. The server converts the reference to the numeric EVM `chain_id` the funding request needs. It never picks a different chain or changes a saved attempt.

### Balances

The browser balance parser accepts the runtime fields `token_standard` (`external_erc20`, `erc20`, `erc721` or `erc1155`) and nullable `token_id`. Fungible entries have a null `token_id`. Unknown fields are rejected. A missing balance row is not shown as zero. The published SDK balance type does not yet declare these two fields.

If XKOVA returns `503` with code `service_unavailable` for balances, the route returns a `503` and forwards a valid `Retry-After`. Upstream messages are not passed through. This response means the balance is unknown, not zero, and nothing is retried automatically.

### Fresh Authorization and Signing

Fresh authorization uses the SDK's `beginMemberAction` and `completeMemberAction`. The one-use result is sent only to `/api/member-action/exchange` on the configured signing origin, with the registered return address. The XKOVA-hosted signing page checks the wallet address, holds provider state in memory only, collects the payer's signature and discards it afterward. The starter has no signature endpoint of its own and never exposes provider or session credentials. Returning from the signing page starts a fresh read of the same payment.

### Unsigned Payment Recovery

Invoice reads include the payment's recovery state and its original signing deadline, served by `GET /api/live/invoices/:id/payment/recovery`. Signing is disabled when `can_continue` is false or the deadline has passed. A new authorization never extends the deadline, and the API checks it again before fresh authorization starts.

Only the named payer can use **Cancel Unsigned Payment**. It calls `POST /api/live/invoices/:id/payment/cancel`, which uses the SDK's `payments.cancelForMember` with a saved idempotency key. It requires the `payment.cancel` permission; recovery reads require `payment.read`. Origin, CSRF, session, tenant, workspace, payment, wallet, asset and amount checks all apply. The cancellation is saved before it is sent. An uncertain result keeps the same key and blocks signing; a refresh reconciles the payment, and a manual retry of the same operation is allowed for one hour.

Cancelling the payment keeps the approved request and the invoice history. It is separate from the requester cancelling a pending request and does not settle or reissue the invoice. A later invoice is a new action.

### Receipts

A receipt requires a fresh `confirmed` read of the exact payment and both member bindings. Pending, review, blocked, failed, reorganized and unknown states stay visible as they are. XKOVA payments are the record of truth; the invoice in this application is not a ledger.

## Retention and Operations

Invoice and funding attempts and active funding reviews are kept indefinitely as records that block duplicate work. They grant no authority. Cleanup never deletes them. Before any read or retry, a record must match the current member and the stored API origin, tenant, workspace, provider issuer, audience, namespace, application and configuration version, API key ID and credential fingerprint. The requester is fixed when the draft is created and the payer before the first decision. Changing configuration or credentials never replays or adopts an old attempt. Moving records to new ownership is separate operator work and never uses email matching.

### Existing Invoices and Funding After Replacing a Key or Connection

XKOVA API keys expire, and a member authentication connection cannot be moved to a new key. Replacing an expiring key therefore means a new connection and a new key. Invoices and funding reviews already saved stay bound to the connection and key that created them; the starter never re-points them, deletes them or reads them with the new key.

After the replacement, the invoice list still loads:

- Invoices saved under the earlier connection, for the same API origin, application address, tenant, workspace and account holder, are listed with `connection: "retired"` and marked **Earlier Connection**. They show their last saved state. Edit, issue, approve, decline, cancel, payment recovery, signing and payment cancellation are refused with HTTP 409 and an explanation, before any XKOVA call. A confirmed receipt can still be viewed. Their XKOVA request and payment are unchanged; create a new invoice under the current connection if payment is still needed.
- Invoices created under the current connection have `connection: "current"` and work normally.
- Saved records from another environment (a different API origin, application address, tenant or workspace), or with no stored binding to compare, are not shown. The list reports how many were withheld in `withheld`, and opening one directly still returns HTTP 409. Only those records are refused; the rest of the list is unaffected.

Retired invoices are not reconciled to the new connection automatically. Their retained idempotency keys belong to the earlier key's principal, so replaying a saved operation with the new key could start a second operation instead of recovering the first, and the starter has no XKOVA lookup that proves the new connection succeeds the old one. A payer who has not yet acted on an invoice has no saved binding of their own and continues under the current connection.

After the replacement, the funding view (`GET /api/live/funding`) also still loads:

- `review` is the current connection's active funding review, or `null`. It works normally.
- `retired` lists active reviews saved under earlier connections in the same environment, from saved state: reference, asset, amount, whether it was sent, and the last result the starter read (`null` if none was saved). They are never read with the new key. Retrying a retired reference returns HTTP 409 with an explanation, before any XKOVA call. Their XKOVA funding requests are unchanged.
- `withheld` counts saved reviews from another environment, or whose checkpoint does not match its review, and are not shown. Retrying one of those references still returns HTTP 409.

Each connection keeps its own active review. A pending or unresolved review under an earlier connection does not block a new review under the current one, because that earlier operation can no longer be reconciled with the current key. Start a new review with a new reference if funds are still needed, after checking the earlier one's last saved state.

The active funding review belongs to one member and one connection, and is restored after a reload or a new sign-in. While it is pending or unresolved, a new funding reference is blocked. Only a settled or failed result allows a new review. Invalid input stays editable and sends nothing.

Session, callback and flow records expire with their SDK and session limits. `npm run db:cleanup` removes expired helper records, request-limit windows and processed inbox entries older than seven days; pending inbox deliveries are kept. Keeping financial records does not keep a session or authorization alive. The starter has no tool to delete or archive financial records. Resetting the database or deleting records is not a recovery method.

Run cleanup only against the dedicated database. Request limits are PostgreSQL windows shared by all server instances and keyed by client scope, never by raw IP address.

Recovery uses polling of member resources. The optional webhook route `POST /api/webhooks/xkova` is enabled only when the three webhook variables are set. It verifies each signed payment event, stores it and reads the payment through the SDK with a separate read-only observer key; events never change invoice state or grant authority. Live XKOVA webhook delivery is not tested. See [webhook receipts](webhook-original-receipts.md). Database backup and restore, encryption-key rotation, monitoring and deployment review are not included.
