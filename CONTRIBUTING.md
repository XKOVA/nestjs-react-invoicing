# Contributing

Read [AGENTS](AGENTS.md) and the [README](README.md) first. No provider credentials or live account is needed to contribute.

## Checks

Run focused tests for the behavior you change, plus `npm run check`, `npm test`, `npm run test:db` and `npm run test:e2e`. Run `npm run test:standalone` after packaging changes.

## Adding a Display Field

Update `packages/contracts/src/index.ts`, the projection in `apps/api/src/invoices/invoicing.service.ts` and the UI in `apps/web/src/app/App.tsx`. Add a test showing that other actors still cannot see or change it. Update JSDoc and the [architecture](docs/architecture.md) page in the same change. Never turn a fixture-only method into an undocumented SDK call.

## SDK Upgrades

Treat an SDK upgrade as a compatibility change. Review the published contract, update [compatibility](docs/compatibility.md) and [SDK usage](docs/sdk-usage.md), and rerun the affected tests and, where relevant, the [optional live checks](docs/optional-live-testing.md). Keep exact identity, scope, precision, frozen reviews, idempotency, real signing and visible unresolved states. Keep secrets, sign-in state and live recordings out of the repository.

## Maintainers

Maintenance owner: XKOVA Developer Experience, developers@xkova.com.

Report security issues privately as described in [SECURITY](SECURITY.md).
