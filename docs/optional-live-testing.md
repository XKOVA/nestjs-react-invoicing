# Optional Live Testing

Ordinary contributor and fork tests are credential-free. Live runs against real Auth0/Cognito and XKOVA sandbox resources are optional, change-based maintainer checks, not a release gate. Rerun the affected cases when a change may affect provider setup, SDK/API contracts, sessions, authority, persistence, signing or product flows. `npm run test:live` only reports that live coverage is not run by this repository and exits 2; it is not a live driver.

## Cases

Case IDs: **LIVE-INV-AA, LIVE-INV-AC, LIVE-INV-CA, LIVE-INV-CC**. A means Auth0 and C means Cognito; letters identify requester then named payer. Matching provider or email never makes separate actors equivalent. Members, institution staff and Console operators have separate authority.

The advertised happy path: requester creates and issues a fixed-total invoice/payment request, the named payer signs in with their own bound identity, wallet readiness and funding are confirmed, the payer approves, separately authorizes and signs the resulting exact payment, and both parties see the same receipt after authoritative confirmation. Draft edits, requester cancellation, payer decline, receipt ownership and payment recovery need their own targeted checks. The webhook inbox is a foundation; active ingress is not advertised.

## Procedure

1. Record the environment, commit, lockfile hash, runtime and SDK versions.
2. Use your own dedicated sandbox workspace and test identities. Follow [Console setup](setup-xkova-console.md), [Auth0](providers/auth0.md), [Cognito](providers/cognito.md) and [sandbox integration](live-integration.md).
3. Run the ordinary tests first, then `npm run start:sandbox` at https://localhost:5444.
4. Use separate browser contexts for requester and payer. Check genuine hosted login, the BFF session, scoped reads, other-actor denial, refresh, reload and logout denial.
5. Complete the selected flow with exact review, fresh authorization, a genuine signature and an authoritative result. Reconcile unknown operations before any new mutation; never substitute preview fixtures for a live failure.

Login is separate from wallet access, fresh authorization, real signing and settlement; record each result separately. Keep credentials, screenshots and other live artifacts outside this repository, with sensitive inputs masked and authentication traces disabled.
