# Troubleshooting

Only status codes, error codes and request IDs belong in reports. Never include keys, tokens or cookies.

## Local Setup

- **Certificate warning:** the localhost certificate is self-signed. Accept it locally or supply your own trusted files. No trust store is changed.
- **Port 3444 or 5444 in use:** do not stop the other process. Stop only your own starter, or choose a different `PORT` and matching `APP_ORIGIN`. Tests fail on an occupied port by design.
- **Preview refuses provider or XKOVA settings:** start it from a clean environment. No `.env` file is needed.
- **Docker unavailable:** database tests did not run. The tools never manage Docker itself or unrelated databases.

## Sign-In and Sessions

- **Sandbox stops at startup:** a registration or configuration value differs from XKOVA, or the database is not migrated. Compare the provider file with the member authentication application, origin and both callbacks. See [sandbox integration](live-integration.md#run-with-your-own-resources).
- **401 or 403:** use the exact origin, refresh the page for a new CSRF token, and sign in as the member who owns the resource. A browser-selected role or ID never grants access. In the preview, choose the fixture role again.
- **401 `SESSION_ENDED` ("Your session ended. Sign in again."):** expected. A member session lasts as long as the provider ID token that created it, and never longer than the starter's 60-minute application session. Refresh cannot extend it. Maintainer tenants issued about 15 minutes with Cognito and about 60 minutes with Auth0; your provider's ID-token lifetime decides it. After the end, protected routes and `GET /api/live/session` return 401 `SESSION_ENDED` with a cleared cookie, and the page returns to sign-in. A later session read returns `{ "signedIn": false }`. The starter refreshes at most once every 30 seconds, and stops once a refresh shows the end cannot move. For longer sessions, raise the ID-token lifetime at the provider.
- **Fresh authorization not completed:** the provider sign-in did not return the claims the XKOVA action policy requires, or was cancelled. Saved work is kept and the signing page is not opened. See the [Auth0](providers/auth0.md#configure-fresh-authorization) or [Cognito](providers/cognito.md#configure-fresh-authorization) guide.

## Wallet and Actions

- **Overall wallet status reads `provisioning` but actions are enabled:** expected. The overall status reads `provisioning` while any chain lags. Actions use only the selected chain's entry (the sandbox dUSDC asset is on Avalanche Fuji, chain ref `43113`). The Wallet and Readiness card lists each chain.
- **409 "Your wallet on this chain is still being prepared":** that chain is not ready, so nothing was sent. The page re-reads readiness and enables the action when it is ready.
- **503 `WALLET_MONITORING_NOT_READY`:** XKOVA refused the action because wallet monitoring fell behind. Nothing ran. Wait for `Retry-After` (5 seconds when none is sent), then retry the same action; it reuses the saved operation key.
- **503 `LOCAL_STATE_BUSY`:** the starter could not reach its own PostgreSQL state in time. This says nothing about any XKOVA operation. Wait for `Retry-After` (2 seconds), refresh, then retry.
- **503 `UPSTREAM_UNAVAILABLE`:** XKOVA reported `service_unavailable`. Wait for `Retry-After`, then refresh. If only balances are unavailable (`GET /api/live/balances`), invoices stay usable and the page checks balances again later.
- **429:** wait for `Retry-After`.
- **409 idempotency conflict:** keep the existing operation. Changed input needs a new action. Resolve pending or unknown work first.

## Results

- **"The connection ended before the result arrived" or "This information did not load in time":** the browser waits 20 seconds for a read and 60 seconds for an action; the starter's XKOVA deadline is 55 seconds. After a lost response the page re-reads the invoice and shows its real state. It never sends the action again.
- **`request_abandoned` in the log (`failure: client_aborted`):** the browser left or cancelled the request before the upstream call finished. It is not an upstream failure.
- **Unknown or pending:** refresh the existing operation. A timeout is not a failure. Restarting the preview clears fixtures but resolves nothing on chain.
- **No receipt:** approval or submission is not confirmation. Failed, review and unknown payments never produce a receipt.
- **Signing disabled:** the payment's signing deadline passed or XKOVA reports it cannot continue. A new authorization does not extend it. The payer can cancel the unsigned payment.
