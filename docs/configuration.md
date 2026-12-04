# Configuration and recovery

No `.env` loading. Vite uses `envDir: false` and no `VITE_*` settings. The preview defaults to `APP_MODE=preview`, `APP_ORIGIN=https://localhost:3444`, `PORT=3444`. Origin must be exact HTTPS without path/query/fragment. Preview refuses any exported `XKOVA_*`, `OIDC_*`, `AUTH0_*` or `COGNITO_*` value. The separate `npm run start:sandbox` entry is implemented at https://localhost:5444; follow the exact [server field map and recovery guide](live-integration.md). Production modes, unlisted XKOVA URLs and live API keys are rejected. Another XKOVA installation is used only through explicit server configuration (`XKOVA_ALLOWED_API_ORIGINS`, `XKOVA_SIGNING_ORIGIN`); see [another installation](live-integration.md#another-xkova-installation).

Sandbox fields are validated by `sandbox/config.ts`; use [the complete field map](live-integration.md). Provider/API/session secrets remain server-side. Never put provisioning/Management API/AWS credentials in application runtime or the browser. No member selector grants operator authority.

`npm run cert` creates owner-only `.local/tls/` files, a 30-day localhost certificate and key. Existing files are preserved and no system trust store is changed. Renew only your own generated files while your own starter is stopped, or use a developer-owned trusted localhost certificate. No parent path is read.

Optional persistent foundation tools:

```sh
docker compose up -d postgres
DATABASE_URL=postgresql://starter:local-development-only@127.0.0.1:55434/starter npm run db:migrate
DATABASE_URL=postgresql://starter:local-development-only@127.0.0.1:55434/starter npm run db:cleanup
```

The shown password is a public development fixture, bound to loopback. Automated `test:db` instead creates a uniquely named temporary Docker container/random credential and stops only its own container. Never point tooling at unrelated infrastructure. PostgreSQL 17.11 is digest-pinned for arm64/amd64; schema migrations are versioned/serialized. Cleanup removes expired helper rows and processed events older than seven days; pending jobs remain. Cipher rotation primitives are tested, but an operational key rotation CLI, backups/restores and live deployment recovery are not implemented.

Preview product state is ephemeral and resets on restart, including any unresolved holds/operations. Browser/session expiry or restart requires selecting a synthetic actor again. The separate sandbox composition persists encrypted invoice/funding idempotency checkpoints, exact member sessions and replica-effective request limits. Production request signing, operational key management, bounded webhook workers, monitoring, backup/restore and deployment validation remain further work. No production or hosted sandbox deployment is certified.
