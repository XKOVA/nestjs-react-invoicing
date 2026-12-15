# XKOVA Console Setup

The preview needs no XKOVA account or keys. This guide covers the XKOVA Console setup for the [sandbox application](live-integration.md), using a sandbox workspace you own.

For the local application, use Node.js 26.14.0 and its bundled npm 11.21.3.

Status: The setup order below has not been timed end to end from a new account. Report gaps through [contributing](../CONTRIBUTING.md).

## Setup Steps

1. Sign in to the [XKOVA Console](https://console.xkova.com) with your own operator identity and select your sandbox workspace. Keep operator, staff and member identities separate.
2. Under **Settings → Account Security**, register your sign-in passkey, save the recovery codes privately, and acknowledge them. When the Console asks you to approve a protected action, use the same passkey.
3. Open **Team → Roles** and create a custom role with the exact permissions required for this integration. Use the operation-level authorizations in the [customer API reference](https://docs.xkova.com/reference.html) to check the required permission for each SDK call.
4. Under **Settings → API Keys**, choose **New API Key** and create a dedicated, named, expiring sandbox product key per provider application. Store the one-time secret privately and complete any approval the Console requires. Grant the member authentication and payment permissions this journey uses, plus wallet, funding and policy consent access. Check the permission names in your Console and avoid wildcard permissions. Before binding the product key, call `GET /v1/me/scopes` on your sandbox API origin with the key as the server's bearer credential. Use a product key without `workforce_auth` for this check. Select the custom role and required resource scopes, then review the effective permissions in the key preview before creating it. Roles grant permissions and scopes narrow them. Keep keys on the server.
5. Under **Settings → Member Authentication**, create one OIDC application per provider and bind its dedicated product key. Enter the provider's issuer, client ID as audience and JWKS URI, RS256 as the only algorithm and authorization nonce binding.
6. Add the allowed origin `https://localhost:5444` and register both callbacks for each provider with purpose `authorization_result`:
   - `https://localhost:5444/api/auth/{auth0|cognito|oidc}/callback`
   - `https://localhost:5444/api/member-actions/{auth0|cognito|oidc}/callback`

   Use exact URLs; wildcards are not supported.

7. Set up the provider application and test members: [Auth0](providers/auth0.md), [Amazon Cognito](providers/cognito.md) or [another OIDC provider](providers/oidc.md). Do not reuse another application's registrations.
8. Make sure the requester and the payer are members of the same tenant and workspace. The payer needs a wallet on the same chain, the required consents, and funds for the amount and fees.
9. Select the eligible chain and asset and review fees, policy and entitlements. The preview's fixture network and assets do not exist in a real sandbox.
10. Optional: to use the webhook route, register a reachable URL for `/api/webhooks/xkova` and create a separate read-only observer key. See [webhook receipts](webhook-original-receipts.md).

Before a product key expires, repeat steps 4 to 6 with a new key and a new Member Authentication application (an application cannot be moved to another key), then update the server configuration. Existing invoices and funding reviews stay visible as read-only earlier-connection records; see [existing invoices and funding after replacing a key or connection](live-integration.md#existing-invoices-and-funding-after-replacing-a-key-or-connection).

When the sandbox application starts, it reads the registration and checks it against its configuration without changing anything. Funding, approvals, fresh authorization and signing happen only when a member acts in the running app.

### Runtime Key Permissions

| Credential                    | Required Grants                                                               | SDK Calls                                                                                           |
| ----------------------------- | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Member application key        | `member_auth` protocol scope                                                  | `enrollExternalMember` and proof, refresh, and sign-in exchange calls                               |
| Member application key        | `payment.create`, `payment.read`, and `payment.cancel` in the `payment` scope | `paymentRequests.approve`, `payments.retrieve`, `payments.recovery`, and `payments.cancelForMember` |
| Member application key        | `ramp.onramp.create` in the `ramp` scope                                      | `ramps.fundSandboxWallet`                                                                           |
| Optional webhook observer key | `payment.read` in the `payment` scope                                         | `payments.retrieve` for each observed payment                                                       |

Member wallet and banking context calls use the member session. The reference marks payment request, funding, and workspace reads with a planned read permission. Review the current authorization entries before using the keys on another release.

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
