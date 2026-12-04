# Other OIDC Providers for Invoicing

This guide lists what the starter code requires from an OpenID Connect provider other than Auth0 or Amazon Cognito, for example Okta or Microsoft Entra ID. Use it to check whether your provider fits before you configure it.

Status: Not tested. Auth0 and Amazon Cognito are the tested providers. Okta, Microsoft Entra ID and every other provider are not tested. The requirements below are what the code enforces; whether a given provider and the XKOVA registration accept them needs verification in your own sandbox.

## Contents

- [Choose a Provider Slot](#choose-a-provider-slot)
- [Client Requirements](#client-requirements)
- [Discovery and Keys](#discovery-and-keys)
- [ID Token Checks](#id-token-checks)
- [Callback URLs](#callback-urls)
- [Fresh Authorization](#fresh-authorization)
- [Configure XKOVA and the Starter](#configure-xkova-and-the-starter)
- [Provider Notes](#provider-notes)

## Choose a Provider Slot

The code accepts two provider IDs, `auth0` and `cognito`. There is no separate ID for another provider, so another OIDC provider takes one of these slots. The ID decides the callback paths and the sign-in button label.

Use the `cognito` slot for a provider that is not Auth0. The `auth0` slot allows the Auth0-only `actionConnection` field. In the `cognito` slot, the sign-in button reads **Continue With Cognito**. To show your provider's name, change the labels in `apps/web/src/sandbox/App.tsx`; that is a code change.

## Client Requirements

| Requirement         | What the code does                                    |
| ------------------- | ----------------------------------------------------- |
| Client type         | Confidential client with a client secret              |
| Token endpoint auth | `client_secret_post`                                  |
| Grant               | Authorization Code, `response_type=code`              |
| PKCE                | S256 only                                             |
| Scopes              | `openid email profile`                                |
| State and nonce     | Sent on every request; both must come back and match  |
| Sign-in maximum age | Sends `max_age=300`                                   |
| Transport           | HTTPS for the issuer, the JWKS URI and both callbacks |

The provider must return an ID token from the token endpoint. The starter uses the ID token only; it does not call the userinfo endpoint.

## Discovery and Keys

- The starter reads `{issuer}/.well-known/openid-configuration` at startup.
- The `issuer` in the discovery document must equal the configured issuer exactly, including any trailing slash.
- The discovered `jwks_uri` must use HTTPS, have the same origin as the issuer and equal the configured `jwksUri`.
- If the provider advertises RFC 9207 support, the `iss` parameter on the callback is validated.

A provider whose JWKS is hosted on a different origin from its issuer does not work without a code change.

## ID Token Checks

The ID token must pass all of these checks:

- Signed with RS256. No other algorithm is accepted.
- `iss` equals the configured issuer.
- `aud` contains the client ID. If `aud` has more than one value, `azp` must equal the client ID. If `azp` is present, it must equal the client ID.
- `sub`, `iss`, `aud`, `exp`, `iat` and `nonce` are present. `sub` is at most 255 characters.
- `nonce` matches the value sent.
- `auth_time` is present and no older than the maximum age (300 seconds for sign-in, plus 5 seconds clock tolerance). `iat` is within the same age.
- If `token_use` is present, it equals `id`.
- If `acr` is present, it is a non-empty string. If `amr` is present, it is an array of non-empty strings.

The member identity is bound to the issuer and `sub`. Email is never used to link identities.

## Callback URLs

Register both callbacks for the slot you chose, at the provider and in XKOVA.

| Purpose                      | `cognito` slot                                               | `auth0` slot                                               |
| ---------------------------- | ------------------------------------------------------------ | ---------------------------------------------------------- |
| Sign-in callback             | `https://localhost:5444/api/auth/cognito/callback`           | `https://localhost:5444/api/auth/auth0/callback`           |
| Fresh authorization callback | `https://localhost:5444/api/member-actions/cognito/callback` | `https://localhost:5444/api/member-actions/auth0/callback` |
| Browser origin               | `https://localhost:5444`                                     | `https://localhost:5444`                                   |

The starter does not call provider logout, so no logout URL is needed.

## Fresh Authorization

Before a payment is signed, XKOVA returns the fresh-authorization requirements for that payment: a maximum age and, optionally, required `acr` and `amr` values. The starter then sends the payer to the provider with:

- `prompt=login`
- `max_age` set to the XKOVA maximum age
- `acr_values` when XKOVA requires an `acr`

The returned ID token must have a fresh `auth_time`, the matching `nonce`, an `acr` from the required list when one is required, and every required `amr` value. The provider must honor `prompt=login` and `max_age` and include `auth_time`, `acr` and `amr` in the ID token when the policy needs them. If the provider cannot issue those claims, fresh authorization fails and the signing page is not opened.

## Configure XKOVA and the Starter

In your XKOVA sandbox, open **Settings → Member Authentication** and create an OIDC application with the provider's issuer, client ID as audience and JWKS URI, RS256 as the only algorithm and authorization nonce binding. Add the allowed origin and both callbacks with purpose `authorization_result`. Bind a dedicated sandbox API key to it. See [XKOVA Console setup](../setup-xkova-console.md).

Add the provider to `OIDC_CONFIG_FILE` with the slot ID you chose. The fields are listed in the [sandbox integration guide](../live-integration.md#provider-file). At startup the server compares these values with the XKOVA registration and stops on any difference.

## Provider Notes

Not tested: Okta, Microsoft Entra ID.

- Okta: the issuer differs between the org authorization server and a custom authorization server such as `/oauth2/default`. Use the exact issuer from the discovery document of the server you configure.
- Microsoft Entra ID: use the v2.0 issuer for your tenant. Confirm that the ID token includes `auth_time`; the starter rejects sign-in without it.
- Any provider: confirm that the client can use `client_secret_post`, that ID tokens are signed with RS256, and that the JWKS URI has the same origin as the issuer.
