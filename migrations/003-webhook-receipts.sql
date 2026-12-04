-- Encrypted exact original requests, one record per genuine accepted delivery attempt.
-- Apply with the starter's existing migration runner; no automatic schema mutation at app startup.
CREATE TABLE IF NOT EXISTS webhook_receipts (
  scope text NOT NULL,
  event_id text NOT NULL,
  request_id uuid NOT NULL,
  envelope jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL DEFAULT (clock_timestamp() + interval '7 days'),
  -- Independent proof retention: inbox cleanup must not delete or block these receipts.
  PRIMARY KEY(scope,request_id)
);
CREATE INDEX IF NOT EXISTS webhook_receipts_event_idx ON webhook_receipts(scope,event_id,received_at);
CREATE INDEX IF NOT EXISTS webhook_receipts_expiry_idx ON webhook_receipts(expires_at);

-- Rebuildable read cache, separate from single-use authentication helpers.
CREATE TABLE IF NOT EXISTS webhook_observations (
  scope text NOT NULL,
  resource_id text NOT NULL,
  envelope jsonb NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY(scope,resource_id)
);
CREATE INDEX IF NOT EXISTS webhook_observations_expiry_idx ON webhook_observations(expires_at);
