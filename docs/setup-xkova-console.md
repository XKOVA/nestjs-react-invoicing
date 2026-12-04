# XKOVA Console Setup

The preview needs no XKOVA account or keys. This guide covers the XKOVA Console setup for the [sandbox application](live-integration.md), using a sandbox workspace you own.

Status: The setup order below has not been timed end to end from a new account. Report gaps through [contributing](../CONTRIBUTING.md).

## Setup Steps

1. Sign in to the [XKOVA Console](https://console.xkova.com) with your own operator identity and select your sandbox workspace. Complete the security and recovery setup, including the staff passkey the Console asks you to register. Keep operator, staff and member identities separate.
2. Under **Settings → Member Authentication**, create one OIDC application per provider. Enter the provider's issuer, client ID as audience and JWKS URI, RS256 as the only algorithm and authorization nonce binding.
3. Add the allowed origin `https://localhost:5444` and register both callbacks for each provider with purpose `authorization_result`:
   - `https://localhost:5444/api/auth/{auth0|cognito|oidc}/callback`
   - `https://localhost:5444/api/member-actions/{auth0|cognito|oidc}/callback`

   Use exact URLs; wildcards are not supported.

4. Under **Settings → API keys**, create a dedicated, named, expiring sandbox key and bind it to the member authentication application. Store the one-time secret privately. Complete any approval the Console requires. Grant the member authentication and payment permissions this journey uses, plus wallet, funding and policy consent access. Check the permission names in your Console; do not use wildcard permissions.
5. Set up the provider application and test members: [Auth0](providers/auth0.md), [Amazon Cognito](providers/cognito.md) or [another OIDC provider](providers/oidc.md). Do not reuse another application's registrations.
6. Make sure the requester and the payer are members of the same tenant and workspace. The payer needs a wallet on the same chain, the required consents, and funds for the amount and fees.
7. Select the eligible chain and asset and review fees, policy and entitlements. The preview's fixture network and assets do not exist in a real sandbox.
8. Optional: to use the webhook route, register a reachable URL for `/api/webhooks/xkova` and create a separate read-only observer key. See [webhook receipts](webhook-original-receipts.md).

When the sandbox application starts, it reads the registration and checks it against its configuration without changing anything. Funding, approvals, fresh authorization and signing happen only when a member acts in the running app.

## Value Map

| Console or Provider Value               | Starter Setting                                                                    | Classification                         |
| --------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------- |
| Sandbox API origin                      | `XKOVA_API_URL`                                                                    | Public; exact allowed origin           |
| Tenant and workspace UUIDs              | `XKOVA_TENANT_ID`, `XKOVA_WORKSPACE_ID`                                            | Public identifiers                     |
| API key                                 | `apiKey` in the provider file                                                      | Secret; must start with `xkv_test_`    |
| API key ID                              | `apiKeyId` in the provider file                                                    | Public identifier                      |
| Member authentication application       | `applicationId`, `publishableKey`, `providerNamespace`, `applicationConfigVersion` | Public identifiers; grant no authority |
| Provider issuer, JWKS URI and client ID | `issuer`, `jwksUri`, `clientId`                                                    | Public identifiers                     |
| Provider client secret                  | `clientSecret` in the provider file                                                | Secret; never in the browser           |
| Database, encryption and CSRF values    | `DATABASE_URL`, `RECORD_ENCRYPTION_KEY`, `CSRF_SECRET`                             | Secret                                 |

The full field list is in the [sandbox integration guide](live-integration.md#server-field-map). Members are bound by provider issuer and subject, never by email. Never paste keys or tokens into logs or support requests. See [troubleshooting](troubleshooting.md).
