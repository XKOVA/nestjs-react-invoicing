# Authority and Signer Boundaries

Console operators, API keys, application staff, members, Safe owners and holder wallets are separate authorities. This starter involves members only: the requester and the payer.

The preview uses synthetic fixtures. Its approvals are labeled simulations with no signature, private key or upstream call.

The [sandbox application](live-integration.md) uses confidential member sessions and the XKOVA-hosted signing page. The provider handles sign-in and fresh authorization; XKOVA handles wallet checks, the human signature and settlement. Real runs are covered by [optional live testing](optional-live-testing.md).

## Rules

- Bind the exact provider issuer and subject, and the resource scope the member is allowed.
- Freeze the exact payment, participants, asset, chain and decimal and base-unit amount before signing.
- The signing page checks the wallet address and the exact payload before accepting a signature.
- A role, approval, redirect or signing URL never replaces a valid signature.
- A submitted, or mined but failed, operation is not confirmed settlement.
- Request approval and fresh authorization with signing are separate steps.
- No private signing material is stored or shipped.

Institutional Safe and owner workflows are outside this starter. Contract wallets and hardware, phone or password-manager authenticators are not tested. Public tests use doubles and fixture state; real signatures and device behavior need live checks.
