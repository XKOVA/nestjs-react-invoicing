# Auth0 configuration for Invoicing

Use your own provider application, test identities, and XKOVA sandbox.
The starter handles the confidential code exchange server-side. Wallet setup
and signing take place on XKOVA-hosted surfaces.

## Configure the provider

1. Create a **Regular Web Application** in your Auth0 tenant. Assign your
   intended database connection or identity provider to the application.
2. In the application settings, allow the exact callbacks below. Use the
   Authorization Code grant with S256 PKCE and request `openid email profile`.
   Configure token endpoint authentication as **Client Secret Post** and
   use RS256 for ID tokens. Keep the client secret on the starter server.
3. Use the exact issuer returned by OIDC discovery, including the trailing
   slash. For example, with `https://YOUR_TENANT.auth0.com/`, discovery is at
   `https://YOUR_TENANT.auth0.com/.well-known/openid-configuration`.
   Copy its `jwks_uri` and use the application client ID as the audience.

| Purpose                                       | Exact sandbox URL                                          |
| --------------------------------------------- | ---------------------------------------------------------- |
| Sign-in callback                              | `https://localhost:5444/api/auth/auth0/callback`           |
| Fresh authorization callback                  | `https://localhost:5444/api/member-actions/auth0/callback` |
| Browser origin                                | `https://localhost:5444`                                   |
| Return after provider sign-out, if configured | `https://localhost:5444/`                                  |

Use the exact scheme, hostname, port and path at both the provider and
XKOVA. If you change the local origin, update the registration and server
configuration together. [Auth0 application setup](https://auth0.com/docs/get-started/auth0-overview/create-applications).

## Configure XKOVA and the starter

Create an OIDC application in **Settings → Member Authentication** in your
developer-owned XKOVA sandbox. Register the exact browser origin and each
selected callback with purpose `authorization_result`. Match issuer,
audience, JWKS, RS256, nonce binding, workspace and the final configuration
version in the starter's server-only `OIDC_CONFIG_FILE`. Use the sandbox
API principal required by the integration guide. Member identities are
bound to the registered provider and subject.

Give the requester and payer separate member identities in the same
sandbox. Only the named payer can authorize the payment.

Follow the [sandbox integration guide](../live-integration.md) for the remaining
server variables, database migration, HTTPS and the launch command. Keep
real values in ignored owner-only files or a server secret store.

## Configure fresh authorization

When the XKOVA action policy requires the `phr` authentication method,
enable **New Universal Login**, **Identifier First**, and **Passkeys** on the
app's assigned database connection. New users need a supported enrollment
path and a passkey they can access from their browser. Verify that the
actual fresh sign-in returns the signed claims your policy requires. A
password sign-in can establish the app session and still be insufficient
for signing. [Auth0 passkey prerequisites](https://auth0.com/docs/authenticate/database-connections/passkeys/configure-passkey-policy).

Set the server-only Auth0 provider field `actionConnection` in
`OIDC_CONFIG_FILE` to the exact database connection name used for
passkeys. The starter sends it only for fresh action authorization. Keep
the same connection enabled on that confidential Auth0 application.

## Verify the full journey

Using ordinary browsers and the normal hosted provider screens, sign in separately as requester and payer, create the invoice, verify access to the named invoice, review and sign as the payer, confirm settlement in both views, then log out.
Check that an insufficient or cancelled verification preserves the saved
work and never launches a signing session. Record results by provider and
role. A successful sign-in covers only the sign-in step.
