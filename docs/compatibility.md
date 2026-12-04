# Compatibility: 0.1.0-preview.1

Tested versions for this release candidate.

| Component                   | Version                                                        |
| --------------------------- | -------------------------------------------------------------- |
| Node / npm                  | 22.23.4 / 10.9.9                                               |
| TypeScript                  | 5.9.3, strict                                                  |
| NestJS / Swagger            | 12.3.3 / 12.1.0                                                |
| React / Vite / React plugin | 19.3.1 / 8.3.5 / 6.2.1                                         |
| Server SDK / openid-client  | `@xkova/sdk` 0.1.0-alpha.19 (exact pin) / 6.8.9                |
| Zod / pg / Vitest           | 4.6.7 / 8.23.1 / 5.1.0                                         |
| Playwright / Chromium / axe | 1.64.1 / 156.0.8078.4 / 4.14.0                                 |
| PostgreSQL                  | 17.11; digest-pinned multi-architecture image                  |
| Platform                    | Local macOS arm64; Linux GitHub CI configured but not executed |

This starter has no browser SDK dependency. It uses the XKOVA-hosted wallet and signing surfaces. The installed SDK's Apache-2.0 text matches this starter's license. The root `package.json` overrides `ws` to `8.23.0` (GHSA-37g9-w4hg-h9qr, reached through `viem`); remove the override once an SDK release resolves a fixed `ws`.

## Public Contract Used

All runtime XKOVA business operations use public SDK methods; see [SDK usage](sdk-usage.md). Public `paymentRequests.create/retrieve/approve/decline/cancel` exist. Approval returns a spawned payment; it does not sign or settle it. The requester is the current application member; issuer, staff or merchant permissions are not assumed. No undocumented endpoint or email-based linking is used. Reminders are not implemented.

Verified public shapes include `PaymentRequestCreate.token_deployment_id`, exactly one `payer.account_holder_id`, `require_member_payer: true` and optional notifications (disabled here). `approve` takes the authenticated payer and owned sender wallet, returning a separate pending payment. Required consents, funds, fees and permissions remain enforced by XKOVA.

Fresh action uses public `beginMemberAction` and `completeMemberAction`, followed by the controlled `/api/member-action/exchange` redirect documented in the [member integration guide](https://docs.xkova.com/embedded-member.html), on the exact configured signing origin.

Adopted from alpha.19: per-chain wallet readiness gating, `wallet_monitoring_not_ready` handling without automatic mutation retry, the published terminal-session classifier, the persisted refresh ceiling and payment failure detail. Not adopted (opt-in): embedded/in-page presentations, step plans, `net_amount` and recipient notification.

## Live Coverage

Ordinary tests are credential-free and use synthetic doubles. They do not qualify real provider sessions, signing or settlement. Maintainers ran the optional live journey on Avalanche Fuji (chain ref `43113`) for the mixed-provider cases, Auth0 requester with Cognito payer and Cognito requester with Auth0 payer: invoice issued and paid with fresh provider authorization and XKOVA hosted signing, outsider refusal, decline or cancel of a second request, and logout replay refusal. Same-provider cases and other chains were not exercised. Live results are environment-specific maintainer evidence, not a release gate; see [optional live testing](optional-live-testing.md).

Production is rejected. Preview assets, addresses and confirmations are synthetic.
