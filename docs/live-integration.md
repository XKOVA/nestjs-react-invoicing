# Sandbox Member Integration

The explicit `start:sandbox` entry serves a separate React entry and a confidential NestJS BFF at **https://localhost:5444**. Preview remains on 3444 and instantiates no upstream client. The implementation supports requester/payer OIDC sessions, enrollment, wallet/readiness, bounded sandbox funding, current policies, drafts, payment requests, approval/decline/cancellation, fresh exact-payment authorization, the controlled wallet-signing handoff, authoritative polling, activity and confirmed receipts. Live provider, signing and settlement coverage is described in [compatibility](compatibility.md); no identity substitution or fixture fallback is permitted.

A requester is this application's current member, not an institution staff or merchant-role grant. Payers must be normally enrolled members of the same tenant/workspace with their own canonical same-chain wallet, required consents and sufficient actual balance/fees. Enter only a payer's exact shared account-holder ID; the app exposes no workspace identity directory and never links email addresses across providers.

## Run With Developer-Owned Resources

Use Node/npm versions in README, a dedicated PostgreSQL database, your own registered confidential OIDC applications and sandbox credentials. No configuration is read automatically from `.env`. Keep the provider JSON and TLS key owner-only and outside the public source tree. Do not reuse another starter's applications or change an unrelated pool/tenant.

1. Install/build with `npm ci --ignore-scripts` and `npm run build`.
2. Run `DATABASE_URL=... npm run db:migrate` against your own starter database. Migrations 001 and 002 are versioned and serialized; no reset or automatic destructive cleanup occurs.
3. Provide the server variables below through your private runtime environment. Set `APP_MODE=sandbox`, `APP_ORIGIN=https://localhost:5444`, `PORT=5444`, and explicit `TLS_KEY_FILE`/`TLS_CERT_FILE` paths. `npm run cert` can generate the local self-signed certificate under `.local/tls/`; no trust store is changed.
4. Run `npm run start:sandbox`. Startup reads the exact public member application registration, workspace, provider namespace/issuer/audience/JWKS/config version, origin and login/action callbacks. Registration differences fail closed. It makes no setup mutation, funding request, enrollment or wallet request at startup.
5. Open requester and payer in separate browser contexts. Choose the appropriate Auth0/Cognito provider for each. Sign-in, fresh authorization, wallet signing and confirmed payment are distinct states.

`npm start` remains the credential-free preview entry. An occupied listener fails; never stop an operator preview to make tests pass. Production URLs, live keys and production mode are rejected by this reference application.

## Server Field Map

| Variable                        | Source and Meaning                                                                        | Classification and Safe Validation                                     |
| ------------------------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `APP_ORIGIN`, `PORT`            | Exact application HTTPS origin and listener                                               | Public; default intended sandbox listener is 5444                      |
| `TLS_KEY_FILE`, `TLS_CERT_FILE` | Developer-owned local HTTPS files                                                         | Private key is secret; never commit either generated file              |
| `DATABASE_URL`                  | Dedicated starter PostgreSQL database                                                     | Server secret; run migrations before startup                           |
| `RECORD_ENCRYPTION_KEY`         | 32 random bytes encoded as 64 lowercase hex characters                                    | Server secret; retain externally with encrypted database backups       |
| `CSRF_SECRET`                   | A different 32 random bytes encoded as 64 lowercase hex characters                        | Server secret; binds session CSRF and keyed request-limit scopes       |
| `XKOVA_API_URL`                 | Exact `https://sandbox-api.xkova.com`, or an origin listed in `XKOVA_ALLOWED_API_ORIGINS` | Public server URL; no prefix/path/production match                     |
| `XKOVA_ALLOWED_API_ORIGINS`     | Optional. Only for another XKOVA installation your XKOVA contact gives you                | Public; comma-separated exact `https://` origins, validated at startup |
| `XKOVA_TENANT_ID`               | Dedicated sandbox tenant UUID                                                             | Public identifier; verified with public tenant/workspace readback      |
| `XKOVA_WORKSPACE_ID`            | Dedicated sandbox workspace UUID                                                          | Public identifier; registration readback must match                    |
| `XKOVA_SIGNING_ORIGIN`          | Optional hosted signing page origin; defaults to `https://sign.xkova.com`                 | Public origin; never infer it from an email or untrusted browser input |
| `OIDC_CONFIG_FILE`              | Absolute path to the owner-only provider JSON                                             | Server path; no frontend configuration or parent workspace dependency  |

### Another XKOVA Installation

By default the BFF accepts only `XKOVA_API_URL=https://sandbox-api.xkova.com` and the hosted signing page `https://sign.xkova.com`. For another XKOVA installation your XKOVA contact gives you, set `XKOVA_ALLOWED_API_ORIGINS` to that installation's exact API origin (several may be comma-separated), set `XKOVA_API_URL` to the same origin, and set `XKOVA_SIGNING_ORIGIN` to its signing page origin. Each origin must be `https://host[:port]` with no path, trailing slash, wildcard or IP address; an empty item, `http://` or any other form stops startup with an error that does not echo the value. Signing redirects are accepted only on the configured signing origin. The browser never chooses either origin.

`apiKeyId` is the public `api_key_id` from the registered member application summary and must match readback. The BFF verifies public tenant/workspace ownership at startup as well as registration. The provider JSON is an array with one or both entries, each containing `id` (`auth0` or `cognito`), `issuer`, `providerNamespace`, `clientId`, `clientSecret`, `jwksUri`, `applicationId`, `publishableKey`, `apiKey`, `apiKeyId` and `applicationConfigVersion`. All values are pinned server-side. `clientSecret` and `apiKey` are secrets; the application selector and public provider identifiers confer no authority. Use the exact registered namespace and RS256/authorization-nonce binding. Never include Management API tokens, AWS credentials, Console cookies, provider proofs or member sessions in this file.

## Implemented Callbacks

| Purpose             | Auth0                                | Cognito                                |
| ------------------- | ------------------------------------ | -------------------------------------- |
| Application Login   | `/api/auth/auth0/callback`           | `/api/auth/cognito/callback`           |
| Fresh Member Action | `/api/member-actions/auth0/callback` | `/api/member-actions/cognito/callback` |

Prefix every callback with `https://localhost:5444`. Register both exact callbacks with the provider and the XKOVA application using the public `authorization_result` redirect purpose. Register the exact browser origin and the same-origin application return/review destinations. Wildcards are not used. Login `max_age=300` and fresh-action maximum age/ACR/AMR are verified independently. The fresh requirements come from the actual `beginMemberAction` response; the BFF requests them and validates the signed proof. If the free provider configuration cannot satisfy them, retain the gap.

## Recovery and Financial Boundaries

Pending provider proofs, refresh credentials, callback bindings and invoice/funding attempts are encrypted with AES-256-GCM. PostgreSQL session advisory locks serialize replicas. Checkpoints commit before upstream calls and survive later failures; no encompassing rollback erases consumed-code proof staging. Unknown provider-code redemption without a staged proof requires a new sign-in/authorization. A recoverable staged callback reuses its exact saved provider response and operation identity, never redeems that code again, and requires the original browser flow cookie. Action retry also requires the original exact payer session.

Issuing freezes one invoice revision with actual `token_deployment_id`, one named payer and an exact decimal amount/integer base-unit total. A payment request exposes no exact-key lookup or unique-memo contract. After a lost create response, reads keep issuance unresolved; matching memo/amount/participants are never adopted as an operation identity. An explicit identical same-key replay may recover the original response only within a persisted one-hour bound (inside the public SDK alpha.11 documented 24-hour idempotency window). After that bound, the fence remains and exact-resource/manual reconciliation is required, without a replacement request. Approval response loss re-reads the request's exact `spawned_txn_id`. Ambiguous approve/decline/cancel and funding writes use the same one-hour retry bound; known resource IDs and exact persisted funding idempotency-key readbacks can still be reconciled afterward. No automatically retried mutation or replacement payment is created. Only the named payer decides a pending request; only the requester cancels a pending request. Required public APIs enforce current balance, fees, policy and member authority again.

Sandbox funding is a separate explicit operation, limited to 100 USD per request and certified dUSDC routes exposing sandbox ramp availability. The BFF derives the current member, savings/pool identifiers and canonical destination from public self resources; the browser cannot choose them. Pending/failed/unknown/settled funding stays distinct. A received funding response is not proof of settlement.

The selected catalog token carries its exact chain UUID and canonical decimal EVM reference, such as `43113`; see [the public chain descriptor](https://docs.xkova.com/networks.html#the-chain-descriptor). Funding requires the owned wallet's `chain_id` and `chain.ref` to match that selected token exactly. The BFF validates a positive, safe integer reference and converts it to the ramp request's numeric EVM `chain_id`. It does not add/remove prefixes, silently select a different chain or rewrite a retained attempt.

The strict browser balance parser includes the runtime's required `token_standard` (`external_erc20`, `erc20`, `erc721` or `erc1155`) and required nullable string `token_id`. Fungible entries carry a null ID; NFT/subtoken IDs remain strings. All other field validation and unknown-field rejection remain intact. Missing balance rows pass through unchanged; the UI does not infer a zero balance from their absence. The published alpha.11 generated balance type omits these two emitted fields; that declaration mismatch remains a separate platform correction, without requiring a dependency change for this parser fix.

The balance route preserves a public SDK `503` with code `service_unavailable` as a safe `503` while balance data is unavailable, rather than relabeling it as a generic transport error. Valid bounded decimal-seconds or canonical HTTP-date `Retry-After` guidance is retained; private upstream messages/details are omitted. Other errors keep their existing failure behavior. This response supplies no balance or zero-value assertion and never starts an automatic retry.

Fresh action uses public `beginMemberAction` and `completeMemberAction`. The returned one-use result is sent only to `/api/member-action/exchange` on the exact configured controlled signing origin, with the saved registered return destination. The controlled surface owns canonical wallet admission, address checks, memory-only provider state, actual human signing and disposal. This starter does not implement a private signature-submit endpoint or expose provider bootstrap/session credentials. Returning from signing only triggers authoritative reads of the same payment.

### Unsigned Payment Recovery

Invoice reads include the public member payment recovery state and original signing deadline. The BFF exposes `GET /api/live/invoices/:id/payment/recovery` through the resolved member SDK. Signing stays disabled when `can_continue` is false or the actual deadline has passed; a new authorization never extends it. The API checks this again before a fresh action begins.

Only the named payer can use **Cancel Unsigned Payment**, backed by `POST /api/live/invoices/:id/payment/cancel` and the SDK's `payments.cancelForMember` with a retained idempotency key. This normal member operation requires `payment.cancel`; recovery reads require `payment.read`. Origin, CSRF, session, exact tenant/workspace, payment, sender wallet, asset and immutable amount bindings remain enforced. The confidential cancellation intent is persisted before dispatch. An uncertain result retains the same key and blocks signing; refresh reconciles the exact payment, and an explicit same-operation retry is bounded to one hour. No mutation is automatically retried.

Payment cancellation preserves the approved request and original invoice history. It is separate from requester cancellation of a pending request and does not settle or reissue an invoice. Any later invoice is a new deliberate action after authoritative cancellation is known; no automatic replacement is created.

Receipts require a fresh authoritative `confirmed` read of the exact payment and both requester/payer binding. Pending, review, blocked, failure, reorg and unknown states stay explicit. Payments remain authoritative; this application's invoice is not a ledger.

## Retention and Operations

Application invoice/funding attempts and active funding-review pointers are retained indefinitely as **non-authority fences**, using year 9999 retention metadata and no expiry filter. Generic cleanup never deletes these namespaces/rows, including legacy expired metadata. Records still require the exact current member and stored API/application origin, tenant/workspace, provider issuer/audience/namespace, application/config version, API-key ID and encrypted credential fingerprint before any upstream read/retry. The requester binding freezes at draft creation; payer mutation binding freezes before the first decision RPC. Changing configuration/registration/credentials does not silently replay or adopt an old attempt. An audited migration under the original and new reviewed ownership is separate operator work; email matching never migrates authority.

The active funding review is member-scoped, durable and restored by a read-only GET after reload or a fresh login. An unresolved or pending review blocks a different browser-generated funding reference. Only an authoritative settled/failed result allows an explicit new review; the original attempt remains retained. Failed client validation leaves new-review input editable and never sends a financial RPC.

Helper proof/session/flow records still expire at their bounded SDK/session limits. `npm run db:cleanup` removes those expired non-financial helpers/request windows and processed inbox entries older than seven days; pending inbox deliveries remain. Financial record retention does not keep a member session or authorization grant alive. An eventual archive may reduce/redact reconciled terminal payloads only after operational review while preserving immutable environment/party/resource/idempotency tombstones; this starter has no automatic financial delete/archive CLI. Database reset, record deletion or silent replacement is not recovery.

Run cleanup only against the dedicated database. Request limits are replica-effective PostgreSQL windows containing keyed client scopes, never raw IPs. Session and invoice financial locks reuse their held connection to avoid pool starvation; the member-level funding guard serializes new-reference decisions across replicas.

The signed webhook inbox foundation remains available, but this starter's recovery uses member-scoped authoritative polling; no webhook route/subscription/worker is advertised as active. Operational database backup/restore, encryption-key rotation procedures, monitoring, monitored contacts, deployment review and independent extracted-folder checks remain publication work.
