# Webhook Receipts

The sandbox application has an optional webhook route, `POST /api/webhooks/xkova`. It is off by default.

Status: Tested with local PostgreSQL and signed synthetic events. Live XKOVA webhook delivery is not tested.

## Enable the Route

1. Apply all migrations, including `003-webhook-receipts.sql`, with `npm run db:migrate`.
2. Create a dedicated sandbox webhook endpoint in XKOVA and a separate read-only API key for it.
3. Set all three server-only variables: `XKOVA_WEBHOOK_SECRET`, `XKOVA_WEBHOOK_OBSERVER_API_KEY` and `XKOVA_WEBHOOK_TENANT_ID`. The tenant must equal `XKOVA_TENANT_ID`, and the observer key must differ from the provider API keys. None of these values belong in `VITE_*` or source control.

Confirm the minimum read permissions for the observer key in your own environment.

## What the Route Does

- Accepts bounded, uncompressed UTF-8 JSON and rejects duplicate signature or Content-Type headers.
- Verifies the HMAC signature with the SDK before parsing or storing anything.
- Stores each event once in the inbox and an encrypted receipt for every accepted delivery, with a new request ID. Both are committed before it answers 202.
- Accepts payment events only. A worker reads the payment through the SDK and caches what it observed. Events never change invoice state, apply balances or grant authority.
- Retries failed events and sets them aside after five attempts.

Browser Origin and session checks are unchanged for browser routes. Never expose received bytes, headers, encryption keys or endpoint secrets.

## Retention

Each receipt expires after seven days, separately from inbox cleanup. Observations use the `webhook_observations` table. `npm run db:cleanup` removes expired receipts and observations. There is no scheduled cleanup job; a deployment needs its own reviewed schedule and access policy.

## Audit Notes

The inbox keeps the original signature header in the same encrypted envelope as the original body. A private audit can verify each request at its recorded verification time, while the live route always enforces the current-time HMAC window. Older records without a header cannot be verified independently; never reconstruct or re-sign them. The XKOVA delivery API returns parsed payloads and metadata, not original bytes or headers.

JSON property order may differ between replays of the same event. Compare event identity only after verifying each original body's signature. The Console replays only failed or dead-letter deliveries, so a repeatable delivery failure test needs a real transport fault after the app commits, not a forged event.
