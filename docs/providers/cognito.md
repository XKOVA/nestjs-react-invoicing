# Amazon Cognito Configuration for Invoicing

This guide connects your own Amazon Cognito user pool to the sandbox application. The starter server performs the confidential code exchange. Payment signing happens on the XKOVA-hosted signing page.

Status: Tested with Amazon Cognito for member sign-in and for the invoice journey against an XKOVA sandbox environment on Avalanche Fuji.

## Contents

- [Configure the User Pool and App Client](#configure-the-user-pool-and-app-client)
- [Configure XKOVA](#configure-xkova)
- [Configure the Starter](#configure-the-starter)
- [Configure Fresh Authorization](#configure-fresh-authorization)
- [Verify the Journey](#verify-the-journey)

## Configure the User Pool and App Client

1. Create or select a user pool. Set up its domain and managed login, on a feature plan that supports the sign-in and fresh-authorization factors you need.
2. Create a confidential app client with a client secret. The starter sends the secret to the token endpoint from its server (Client Secret Post).
3. Enable the Authorization Code grant and the scopes `openid email profile`. The starter sends S256 PKCE, `state` and `nonce`.
4. Add the callbacks below to the app client.

| Purpose                      | Exact URL                                                    |
| ---------------------------- | ------------------------------------------------------------ |
| Sign-in callback             | `https://localhost:5444/api/auth/cognito/callback`           |
| Fresh authorization callback | `https://localhost:5444/api/member-actions/cognito/callback` |
| Browser origin               | `https://localhost:5444`                                     |

The starter does not call Cognito logout. Signing out ends the starter and XKOVA sessions only, so no sign-out URL is needed.

The issuer is `https://cognito-idp.REGION.amazonaws.com/USER_POOL_ID`. Copy the `jwks_uri` from its discovery document. The audience is the app client ID. Cognito signs ID tokens with RS256. The managed login domain hosts the sign-in pages and OAuth endpoints.

If you change the origin, update Cognito, XKOVA and the starter configuration together.

References:

- [Cognito managed login](https://docs.aws.amazon.com/cognito/latest/developerguide/cognito-user-pools-managed-login.html)
- [Cognito authorization endpoint](https://docs.aws.amazon.com/cognito/latest/developerguide/authorization-endpoint.html)

## Configure XKOVA

In your XKOVA sandbox, open **Settings → Member Authentication** and create an OIDC application:

- Issuer, audience (app client ID) and JWKS URI exactly as above.
- RS256 as the only signing algorithm, with authorization nonce binding.
- Allowed origin `https://localhost:5444`.
- Both callbacks, each with purpose `authorization_result`.

Bind a dedicated sandbox API key to the application. See [XKOVA Console setup](../setup-xkova-console.md).

## Configure the Starter

Add an entry with `"id": "cognito"` to the server-only `OIDC_CONFIG_FILE`. The fields are listed in the [sandbox integration guide](../live-integration.md#provider-file). At startup the server compares issuer, audience, JWKS URI, algorithm, nonce binding, workspace, configuration version, origin and both callbacks with the XKOVA registration and stops on any difference.

Give the requester and the payer separate Cognito identities in the same sandbox. Only the named payer can authorize the payment.

## Configure Fresh Authorization

Before a payment is signed, XKOVA returns the fresh-authorization requirements for that payment. The starter sends the payer back to managed login with `prompt=login`, the required maximum age and, when the policy names one, `acr_values`. It then checks the signed ID token for `nonce`, `auth_time` and any required `acr` or `amr` values.

Configure and enroll the factors your XKOVA action policy requires, and confirm that the pool and client actually issue the claims it checks. AWS documents password plus TOTP as the default `urn:cognito:loa:4` level. The default `urn:cognito:loa:3` can represent methods other than a passkey, so check the `amr` claim when the policy requires a specific factor.

Reference: [Cognito step-up authentication](https://docs.aws.amazon.com/cognito/latest/developerguide/cognito-user-pools-step-up-authentication.html)

## Verify the Journey

Use two ordinary browser profiles and the hosted Cognito pages:

1. Sign in as the requester, create and issue an invoice.
2. Sign in as the payer, open the invoice, approve it, complete fresh authorization and sign.
3. Confirm the receipt appears for both members.
4. Check that a cancelled or insufficient fresh sign-in keeps the saved work and does not open the signing page.
5. Sign out both members.

A successful sign-in covers only the sign-in step. Record fresh authorization, signing and confirmation separately.
