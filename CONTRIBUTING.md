# Contributing

Read [AGENTS](AGENTS.md) and [README](README.md). Run focused behavior tests plus `npm run check`, `npm test`, `npm run test:db` and `npm run test:e2e`. Run `npm run test:standalone` after packaging changes. No provider credentials or live account is needed.

For a new display field, update `packages/contracts/src/index.ts`, the scoped projection in `apps/api/src/invoices/invoicing.service.ts`, and its UI in `apps/web/src/app/App.tsx`; add a behavior assertion proving wrong actors still cannot see or mutate it. Update meaningful JSDoc and architecture docs together. Never turn fixture-only methods into undocumented SDK calls.

SDK upgrades are compatibility changes: review the published contract, update [compatibility](docs/compatibility.md) and [SDK usage](docs/sdk-usage.md), and rerun the affected tests and, where relevant, [optional live checks](docs/optional-live-testing.md). Preserve exact identity, scope, precision, immutable reviews, idempotency, genuine signing and explicit unresolved states. Keep secrets, auth state and live recordings out of the repository.

Maintenance owner: XKOVA Developer Experience (developers@xkova.com). Report security issues privately as described in [SECURITY](SECURITY.md).
