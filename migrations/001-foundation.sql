CREATE TABLE IF NOT EXISTS helper_records (
  namespace text NOT NULL,
  reference text NOT NULL,
  envelope jsonb NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (namespace, reference)
);
CREATE INDEX IF NOT EXISTS helper_records_expiry ON helper_records (expires_at);

-- These are delivery hints, never a balance ledger. Workers reconcile authoritative resources.
CREATE TABLE IF NOT EXISTS webhook_inbox (
  scope text NOT NULL,
  event_id text NOT NULL,
  envelope jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  PRIMARY KEY (scope, event_id)
);
