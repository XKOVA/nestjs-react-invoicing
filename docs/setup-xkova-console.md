# Console Setup: Developer-Owned Sandbox

Preview requires **no Console account or keys**. This guide records the setup order and common Console entry points for the separate [sandbox BFF/UI](live-integration.md). Fresh developer-resource setup has not yet been timed end to end; report gaps through [contributing](../CONTRIBUTING.md).

1. Use your own [Console](https://console.xkova.com) operator identity and developer-owned **sandbox workspace**; complete actual security/recovery setup, including the XKOVA staff passkey Console asks you to register for staff sign-in and approvals. Keep staff/member/owner identities separate.
2. Define the exact sandbox origin `https://localhost:5444`. Register each implemented provider login `/api/auth/{auth0|cognito}/callback` and fresh-action `/api/member-actions/{auth0|cognito}/callback` with exact `authorization_result` redirect purpose, as listed in the [integration guide](live-integration.md). Register exact review/return destinations; never use wildcards.
3. **Settings → API keys** is the verified key-creation entry. Create a dedicated named expiring sandbox principal, capture the one-time secret privately, and complete genuine fresh authorization/governance approval where required. Use the documented member-auth/payment permission families and add wallet/funding/self-policy access only for the implemented journey. Verify the exact deployment permission catalog and registration readback; do not invent scope names or use wildcard privileges.
4. Prepare separate confidential [Auth0](providers/auth0.md) or [Cognito](providers/cognito.md) application/test actors. Do not repurpose another application's registrations or modify unrelated user pools. Do not weaken assurance.
5. Verify the exact public trust/role/step-up path. Public tenant OIDC trust registration exists, while Console BYO registration work is separate. One member OIDC application is bound to its API principal; do not overwrite another provider's trust. Member registration/publishable keys do not establish staff API authority.
6. Resolve product authority/signers: public server alpha.19 supplies external enrollment and typed member resources. The application requester is the current member, not an institution merchant/staff grant. The named payer must be normally enrolled in the same tenant/workspace with its own canonical same-chain wallet, funds/fees and consents. No private Console sessions or undocumented administrative routes may substitute.
7. Verify canonical member/wallet or deployed Safe prerequisites, applicable roles/consents and approved counterparties/recipients. Real token deployment does not create its admin Safe. Member funding is not assumed to target institutional vaults.
8. Select the actual eligible chain/asset/token and review fees/policy/entitlements. The fixture network/assets are not a certified live pair.
9. Implement a scoped webhook route with raw-byte signature verification, durable receipt/reconciliation and supported event catalog, then register a reachable developer-owned URL. The current inbox is a foundation with no live route or worker.
10. The explicit sandbox startup performs redacted read-only public registration/persistence preflight. Real product mutations, fresh authorization, signatures and confirmation happen only through explicit user actions in the running app; preview cannot replace them.

## Value map

| Source                                    | Planned setting                                                            | Classification / safe check                                        |
| ----------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Sandbox API origin                        | `XKOVA_API_URL`                                                            | Public server URL; exact allowed origin only                       |
| Dedicated one-time key                    | `XKOVA_API_KEY`                                                            | Server secret; correct workspace/principal/test prefix             |
| Provider discovery issuer / client ID     | `OIDC_CONFIG_FILE` provider entry                                          | Exact issuer and audience; identifiers, not authority              |
| Confidential client secret                | `clientSecret` in provider JSON                                            | Server secret, never browser/Vite                                  |
| Public trust application selector         | Publishable selector where supported                                       | Non-secret; exact principal binding; not staff proof               |
| Provider issuer + subject                 | Registered member/staff binding                                            | Sensitive identity; no email linking                               |
| Verified Safe / owner / chain / recipient | Controlled signing and current-member wallet readiness                     | Public addresses with actual authority checks, not fixture aliases |
| Database/encryption/webhook settings      | Database/encryption runtime configuration; optional future webhook ingress | Server secrets outside source/database and browser                 |

See [the implemented field map](live-integration.md) for runnable private sandbox configuration. Preview continues to refuse provider/XKOVA configuration; the explicit sandbox entry never falls back to fixtures. Setup tooling/preflight must not silently move funds, deploy, grant roles, mint or sign. Never paste keys/tokens into logs/support requests. See [troubleshooting](troubleshooting.md).
