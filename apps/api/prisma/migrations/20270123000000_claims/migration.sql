-- What a supplier or manufacturer is asked to make good, what they agreed to, and what has come. Nothing here
-- posts to the books: the money arrives as a supplier credit or a payment, which does.
CREATE TABLE claim (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  party_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, party_id) REFERENCES party (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('expiry', 'damage', 'scheme', 'other')),
  claim_date date NOT NULL,
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  details text NOT NULL CHECK (length(details) BETWEEN 1 AND 500),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX claim_tenant_id_id_key ON claim (tenant_id, id);
CREATE INDEX claim_party_idx ON claim (tenant_id, party_id);

-- Their answers and what arrived. Never changed: a later answer replaces an earlier one, and money recorded by
-- mistake is taken back with a negative amount.
CREATE TABLE claim_entry (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  claim_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, claim_id) REFERENCES claim (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('decided', 'received')),
  entry_date date NOT NULL,
  amount numeric(18,2) NOT NULL CHECK (kind = 'received' AND amount <> 0 OR kind = 'decided' AND amount >= 0),
  reference text CHECK (length(reference) BETWEEN 1 AND 100),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX claim_entry_tenant_id_id_key ON claim_entry (tenant_id, id);
CREATE INDEX claim_entry_claim_idx ON claim_entry (tenant_id, claim_id);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['claim', 'claim_entry'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I
      USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO erp_app', t);
    EXECUTE format('CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON %I
      FOR EACH ROW EXECUTE FUNCTION write_audit_event(''tenant_id'')', t);
  END LOOP;
END
$$;
