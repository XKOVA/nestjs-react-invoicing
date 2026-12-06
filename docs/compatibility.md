# Compatibility: 0.1.0-preview.1

## Tested Versions

| Component                   | Version                                                   |
| --------------------------- | --------------------------------------------------------- |
| Node / npm                  | 26.14.0 / 11.21.3                                         |
| TypeScript                  | 5.9.3, strict                                             |
| NestJS / Swagger            | 12.6.3 / 12.1.3                                           |
| React / Vite / React plugin | 19.3.1 / 8.4.1 / 6.3.1                                    |
| Server SDK / openid-client  | `@xkova/sdk` 0.1.0-alpha.23 (exact pin) / 6.9.1           |
| Zod / pg / Vitest           | 4.6.7 / 8.23.1 / 5.1.2                                    |
| Playwright / Chromium / axe | 1.65.2 / 159.0.8154.6 / 4.14.1                            |
| PostgreSQL                  | 17.11, digest-pinned multi-architecture image             |
| Platform                    | Local macOS arm64; Linux GitHub CI is configured, not run |

TypeScript stays on 5.9.3 because [NestJS Swagger 12.1.3](https://github.com/nestjs/swagger/blob/12.1.3/package.json) declares a TypeScript peer range of `^5.5.0 || ^6.0.0`.

The starter has no browser SDK dependency; it uses the XKOVA-hosted signing page. The SDK's Apache-2.0 license text matches this starter's license. The root `package.json` overrides `ws` to `8.23.0` (GHSA-37g9-w4hg-h9qr, reached through `viem`). Remove the override once an SDK release depends on a fixed `ws`.

## Identity Providers

| Provider             | Status                                                           |
| -------------------- | ---------------------------------------------------------------- |
| Auth0                | Tested                                                           |
| Amazon Cognito       | Tested                                                           |
| Other OIDC providers | Supported by the code, not tested; see [OIDC](providers/oidc.md) |

## XKOVA Contract Used

All XKOVA calls use published SDK methods; see [SDK usage](sdk-usage.md). The starter uses `paymentRequests.create`, `retrieve`, `approve`, `decline` and `cancel`. Approval returns a separate pending payment; it does not sign or settle it. The requester is the signed-in member; no issuer, staff or merchant permissions are assumed. No undocumented endpoint or email-based linking is used. Reminders are not implemented.

Payment requests use `token_deployment_id`, exactly one `payer.account_holder_id`, `require_member_payer: true` and notifications turned off. `approve` takes the signed-in payer and their wallet. XKOVA enforces consents, funds, fees and permissions.

Fresh authorization uses `beginMemberAction` and `completeMemberAction`, then the `/api/member-action/exchange` redirect on the configured signing origin, as described in the [member integration guide](https://docs.xkova.com/embedded-member.html).

Adopted from alpha.19: per-chain wallet readiness, `wallet_monitoring_not_ready` handling without automatic retries, the terminal-session classifier, the saved refresh ceiling and payment failure detail. Not adopted (opt-in): embedded and in-page presentations, step plans, `net_amount` and recipient notification.

## Live Coverage

Ordinary tests need no credentials and use synthetic doubles. They do not cover real provider sessions, signing or settlement.

Tested against an XKOVA sandbox environment on Avalanche Fuji (chain ref `43113`) with mixed providers: Auth0 requester with Cognito payer, and Cognito requester with Auth0 payer. Each run covered issuing and paying an invoice with fresh provider authorization and hosted signing, refusal of an outside member, decline or cancellation of a second request, and refusal of a replayed session after logout.

Not tested: requester and payer on the same provider, other chains, live webhook delivery, and production.

Live checks are optional maintainer checks and are not required for a release; see [optional live testing](optional-live-testing.md). Preview assets, addresses and confirmations are synthetic. Production mode is rejected.
