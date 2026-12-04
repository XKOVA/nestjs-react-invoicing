# Configuration and Recovery

This page covers runtime settings, the local certificate and database, and what happens to state on restart.

## Contents

- [Preview Settings](#preview-settings)
- [Sandbox Settings](#sandbox-settings)
- [Local Certificate](#local-certificate)
- [Local Database](#local-database)
- [State and Restarts](#state-and-restarts)

## Preview Settings

The preview defaults to `APP_MODE=preview`, `APP_ORIGIN=https://localhost:3444` and `PORT=3444`. The origin must be an exact HTTPS origin with no path, query or fragment. The preview refuses any `XKOVA_*`, `OIDC_*`, `AUTH0_*` or `COGNITO_*` variable in its environment.

No `.env` file is loaded. Vite runs with `envDir: false` and there are no `VITE_*` settings.

## Sandbox Settings

`npm run start:sandbox` runs at https://localhost:5444. Its settings are validated by `apps/api/src/sandbox/config.ts`; the full list is in the [sandbox field map](live-integration.md#server-field-map). Production mode, unlisted XKOVA URLs and live API keys are rejected. Another XKOVA installation is used only through `XKOVA_ALLOWED_API_ORIGINS` and `XKOVA_SIGNING_ORIGIN`; see [another installation](live-integration.md#another-xkova-installation).

Provider, API and session secrets stay on the server. Never put provisioning, Management API or AWS credentials in the application runtime or the browser.

## Local Certificate

`npm run cert` creates `.local/tls/` with a 30-day localhost certificate and key, readable only by you. Existing files are kept and no system trust store is changed. Renew only your own files while the starter is stopped, or use your own trusted localhost certificate.

## Local Database

```sh
docker compose up -d postgres
DATABASE_URL=postgresql://starter:local-development-only@127.0.0.1:55434/starter npm run db:migrate
DATABASE_URL=postgresql://starter:local-development-only@127.0.0.1:55434/starter npm run db:cleanup
```

The password shown is a public development value, and the container listens on loopback only. `npm run test:db` creates its own temporary container with a random password and stops only that container. PostgreSQL 17.11 is pinned by digest for arm64 and amd64. Migrations are versioned and run in order.

Cleanup removes expired helper rows and processed events older than seven days; pending events are kept. Encryption key rotation is tested in code, but there is no rotation command, backup and restore tooling, or deployment recovery procedure.

## State and Restarts

Preview state is in memory and resets on restart, including unresolved operations. After a restart or session expiry, choose a fixture role again.

The sandbox application stores encrypted invoice and funding checkpoints, member sessions and request-limit windows in PostgreSQL. Production request signing, key management, monitoring, backup and restore, and deployment validation are not included. No production or hosted deployment has been tested.
