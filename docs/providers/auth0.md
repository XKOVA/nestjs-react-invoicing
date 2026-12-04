# Auth0 Configuration for Invoicing

This guide connects your own Auth0 tenant to the sandbox application. The starter server performs the confidential code exchange. Payment signing happens on the XKOVA-hosted signing page.

Status: Tested with Auth0 for member sign-in and for the invoice journey against an XKOVA sandbox environment on Avalanche Fuji.

## Contents

- [Configure the Auth0 Application](#configure-the-auth0-application)
- [Configure XKOVA](#configure-xkova)
- [Configure the Starter](#configure-the-starter)
- [Configure Fresh Authorization](#configure-fresh-authorization)
- [Verify the Journey](#verify-the-journey)

## Configure the Auth0 Application

1. Create a **Regular Web Application** and enable the database connection or identity provider your members use.
2. Set token endpoint authentication to **Client Secret Post**. Keep the client secret on the starter server.
3. Use the Authorization Code grant. The starter sends S256 PKCE, `state`, `nonce` and the scopes `openid email profile`.
4. Sign ID tokens with RS256.
5. Allow the callbacks and origin below.

| Purpose                      | Exact URL                                                  |
| ---------------------------- | ---------------------------------------------------------- |
| Sign-in callback             | `https://localhost:5444/api/auth/auth0/callback`           |
| Fresh authorization callback | `https://localhost:5444/api/member-actions/auth0/callback` |
| Browser origin               | `https://localhost:5444`                                   |

The starter does not call Auth0 logout. Signing out ends the starter and XKOVA sessions only, so no logout return URL is needed.

The issuer is the exact value from OIDC discovery, including the trailing slash, for example `https://YOUR_TENANT.auth0.com/`. Discovery is at `https://YOUR_TENANT.auth0.com/.well-known/openid-configuration`. Copy its `jwks_uri`. The audience is the application client ID.

If you change the origin, update Auth0, XKOVA and the starter configuration together.

Reference: [Auth0 application setup](https://auth0.com/docs/get-started/auth0-overview/create-applications)

## Configure XKOVA

In your XKOVA sandbox, open **Settings → Member Authentication** and create an OIDC application:

- Issuer, audience (client ID) and JWKS URI exactly as above.
- RS256 as the only signing algorithm, with authorization nonce binding.
- Allowed origin `https://localhost:5444`.
- Both callbacks, each with purpose `authorization_result`.

Bind a dedicated sandbox API key to the application. See [XKOVA Console setup](../setup-xkova-console.md).

## Configure the Starter

Add an entry with `"id": "auth0"` to the server-only `OIDC_CONFIG_FILE`. The fields are listed in the [sandbox integration guide](../live-integration.md#provider-file). At startup the server compares issuer, audience, JWKS URI, algorithm, nonce binding, workspace, configuration version, origin and both callbacks with the XKOVA registration and stops on any difference.

Give the requester and the payer separate Auth0 identities in the same sandbox. Only the named payer can authorize the payment.

## Configure Fresh Authorization

Before a payment is signed, XKOVA returns the fresh-authorization requirements for that payment. The starter sends the payer back to Auth0 with `prompt=login` and the required maximum age, then checks the signed ID token for `nonce`, `auth_time` and any required `acr` or `amr` values.

When the XKOVA action policy requires the `phr` (passkey) method:

- Enable **New Universal Login**, **Identifier First** and **Passkeys** on the database connection.
- Set the optional `actionConnection` field in the Auth0 entry to that connection's exact name. The starter sends it as `connection` on fresh authorization only.
- Make sure each payer has enrolled a passkey they can use in their browser.

A password sign-in can establish the app session and still fail the fresh authorization. In that case the starter shows a passkey message and does not open the signing page.

Reference: [Auth0 passkey policy](https://auth0.com/docs/authenticate/database-connections/passkeys/configure-passkey-policy)

## Verify the Journey

Use two ordinary browser profiles and the hosted Auth0 pages:

1. Sign in as the requester, create and issue an invoice.
2. Sign in as the payer, open the invoice, approve it, complete fresh authorization and sign.
3. Confirm the receipt appears for both members.
4. Check that a cancelled or insufficient fresh sign-in keeps the saved work and does not open the signing page.
5. Sign out both members.

A successful sign-in covers only the sign-in step. Record fresh authorization, signing and confirmation separately.
