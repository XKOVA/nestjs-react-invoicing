-- Application invoices and immutable upstream attempt identities. Ciphertext binds each exact invoice ID.
CREATE TABLE IF NOT EXISTS sandbox_invoices (
  id text PRIMARY KEY,
  requester_id text NOT NULL,
  payer_id text NOT NULL,
  envelope jsonb NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS sandbox_invoices_requester ON sandbox_invoices(requester_id);
CREATE INDEX IF NOT EXISTS sandbox_invoices_payer ON sandbox_invoices(payer_id);

-- Replica-effective bounded request windows; only keyed hashes are retained, never raw client addresses.
CREATE TABLE IF NOT EXISTS sandbox_request_limits (
  scope text PRIMARY KEY,
  count integer NOT NULL,
  expires_at timestamptz NOT NULL
);
