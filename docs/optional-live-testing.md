# Optional Live Testing

Ordinary contributor and fork tests need no credentials. Live runs against real Auth0 or Cognito and an XKOVA sandbox are optional maintainer checks and are not required for a release. Rerun the affected cases when a change may affect provider setup, SDK or API contracts, sessions, permissions, persistence, signing or the invoice journey.

`npm run test:live` only reports that this repository does not run live checks, and exits 2. It does not drive a live journey.

## Cases

| Case          | Requester | Payer   |
| ------------- | --------- | ------- |
| `LIVE-INV-AA` | Auth0     | Auth0   |
| `LIVE-INV-AC` | Auth0     | Cognito |
| `LIVE-INV-CA` | Cognito   | Auth0   |
| `LIVE-INV-CC` | Cognito   | Cognito |

Separate members are never treated as the same person because they share a provider or an email address. Members, institution staff and Console operators have separate authority. Current results are in [compatibility](compatibility.md#live-coverage).

The main journey: the requester creates and issues a fixed-total invoice, the payer signs in with their own identity, wallet readiness and funding are in place, the payer approves, authorizes and signs the resulting payment, and both members see the same receipt after XKOVA confirms it. Draft edits, requester cancellation, payer decline, receipt ownership and payment recovery each need their own check.

## Procedure

1. Record the environment, commit, lockfile hash, runtime and SDK versions.
2. Use your own sandbox workspace and test identities. Follow [XKOVA Console setup](setup-xkova-console.md), the [Auth0](providers/auth0.md) or [Cognito](providers/cognito.md) guide and the [sandbox integration guide](live-integration.md).
3. Run the ordinary tests first, then `npm run start:sandbox` at https://localhost:5444.
4. Use separate browser profiles for requester and payer. Check hosted sign-in, the application session, scoped reads, refusal for other members, refresh, reload and refusal after logout.
5. Complete the journey with the exact review, fresh authorization, a real signature and a confirmed result. Reconcile unknown operations before any new action. Never substitute preview fixtures for a live failure.

Record sign-in, wallet access, fresh authorization, signing and settlement as separate results. Keep credentials, screenshots and other live material outside this repository, with sensitive input masked and authentication traces turned off.
