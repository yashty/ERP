-- Paying by UPI, and supplier bills from a photo. See docs/adr/0026-upi-and-bill-photos.md.

ALTER TABLE sales_setting ADD COLUMN upi_id text CHECK (length(upi_id) <= 262);
GRANT UPDATE (upi_id) ON sales_setting TO erp_app;

-- No row: the owner never agreed, and no photo leaves this server.
CREATE TABLE bill_reader_setting (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  is_enabled boolean NOT NULL DEFAULT false,
  row_version integer NOT NULL DEFAULT 1,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX bill_reader_setting_tenant_id_id_key ON bill_reader_setting (tenant_id, id);
CREATE UNIQUE INDEX bill_reader_setting_tenant_id_key ON bill_reader_setting (tenant_id);

-- A photo on its way to becoming a bill. The bill itself is entered and posted like any other.
CREATE TABLE bill_photo (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  state text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'read', 'failed', 'done')),
  image bytea,
  -- What was read, as it came. Checked again and matched each time it is shown.
  answer jsonb,
  problem text,
  event_id uuid,
  -- What the reading cost.
  input_tokens integer,
  output_tokens integer,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  -- Once it is used or thrown away, nothing of it stays but the count.
  CHECK (state <> 'done' OR (image IS NULL AND answer IS NULL))
);
ALTER TABLE bill_photo ALTER COLUMN image SET STORAGE EXTERNAL;
CREATE UNIQUE INDEX bill_photo_tenant_id_id_key ON bill_photo (tenant_id, id);
CREATE INDEX bill_photo_created_idx ON bill_photo (tenant_id, created_at);

-- What a supplier calls our item, learned when a person chooses it.
CREATE TABLE supplier_item_name (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  party_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, party_id) REFERENCES party (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  -- Capitals, with one space between words.
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  item_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX supplier_item_name_tenant_id_id_key ON supplier_item_name (tenant_id, id);
CREATE UNIQUE INDEX supplier_item_name_key ON supplier_item_name (tenant_id, party_id, name);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['bill_reader_setting', 'bill_photo', 'supplier_item_name'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I
      USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO erp_app', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['bill_reader_setting', 'supplier_item_name'] LOOP
    EXECUTE format('CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON %I
      FOR EACH ROW EXECUTE FUNCTION write_audit_event(''tenant_id'')', t);
  END LOOP;
END
$$;
GRANT UPDATE (is_enabled, row_version) ON bill_reader_setting TO erp_app;
GRANT UPDATE (state, image, answer, problem, event_id, input_tokens, output_tokens) ON bill_photo TO erp_app;
GRANT UPDATE (item_id) ON supplier_item_name TO erp_app;
