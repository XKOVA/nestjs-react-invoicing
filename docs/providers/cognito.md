# Amazon Cognito configuration for Invoicing

Use your own provider application, test identities, and XKOVA sandbox.
The starter handles the confidential code exchange server-side. Wallet setup
and signing take place on XKOVA-hosted surfaces.

## Configure the provider

1. Create or select a Cognito **user pool**. Set up its domain and **managed
   login**, using a pool and feature plan that support your chosen sign-in
   and fresh-authorization factors.
2. Create a confidential web app client with a secret. Enable the intended
   identity provider on that client, the **Authorization Code grant**,
   and the `openid email profile` scopes. The starter uses S256 PKCE and
   sends the client secret to the token endpoint from its server.
3. Configure the exact URLs below on the app client. Pin the user pool
   issuer `https://cognito-idp.REGION.amazonaws.com/USER_POOL_ID` and the
   discovery document's `jwks_uri`. Use the app client ID as the audience.
   The managed-login domain hosts the browser screens and OAuth endpoints.

| Purpose                                       | Exact sandbox URL                                            |
| --------------------------------------------- | ------------------------------------------------------------ |
| Sign-in callback                              | `https://localhost:5444/api/auth/cognito/callback`           |
| Fresh authorization callback                  | `https://localhost:5444/api/member-actions/cognito/callback` |
| Browser origin                                | `https://localhost:5444`                                     |
| Return after provider sign-out, if configured | `https://localhost:5444/`                                    |

Use the exact scheme, hostname, port and path at both the provider and
XKOVA. If you change the local origin, update the registration and server
configuration together. [Cognito managed login](https://docs.aws.amazon.com/cognito/latest/developerguide/cognito-user-pools-managed-login.html) and [authorization endpoint](https://docs.aws.amazon.com/cognito/latest/developerguide/authorization-endpoint.html).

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

Configure and enroll the factors required by your XKOVA action policy.
When the policy specifies an ACR, the starter requests it at managed login
and checks the signed result along with the required AMR values and
authentication time. Use claims actually issued by the selected pool and
client. For example, AWS documents password plus TOTP as the default
`urn:cognito:loa:4` level. The default `urn:cognito:loa:3` can also represent
methods other than a passkey, so verify the method claim when policy
requires a specific factor. [Cognito step-up claims](https://docs.aws.amazon.com/cognito/latest/developerguide/cognito-user-pools-step-up-authentication.html).

## Verify the full journey

Using ordinary browsers and the normal hosted provider screens, sign in separately as requester and payer, create the invoice, verify access to the named invoice, review and sign as the payer, confirm settlement in both views, then log out.
Check that an insufficient or cancelled verification preserves the saved
work and never launches a signing session. Record results by provider and
role. A successful sign-in covers only the sign-in step.
