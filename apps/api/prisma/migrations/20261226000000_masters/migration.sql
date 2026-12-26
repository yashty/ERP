-- Phase 2: company details, warehouses, units, items, price lists, parties, Excel import.

CREATE TABLE company_profile (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  legal_name text,
  phone text,
  email text,
  line1 text,
  line2 text,
  city text,
  state_code text CHECK (state_code ~ '^[0-9]{2}$'),
  pincode text,
  row_version integer NOT NULL DEFAULT 1,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX company_profile_tenant_id_key ON company_profile (tenant_id);

-- One per company in v1. Warehouses point here, so more can be added later.
CREATE TABLE gst_registration (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  scheme text NOT NULL CHECK (scheme IN ('regular', 'composition', 'unregistered')),
  gstin text CHECK (gstin ~ '^[0-9]{2}[0-9A-Z]{13}$'),
  row_version integer NOT NULL DEFAULT 1,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  CONSTRAINT gst_registration_has_gstin CHECK ((gstin IS NULL) = (scheme = 'unregistered'))
);
CREATE UNIQUE INDEX gst_registration_tenant_id_id_key ON gst_registration (tenant_id, id);
CREATE UNIQUE INDEX gst_registration_tenant_id_key ON gst_registration (tenant_id);

CREATE TABLE warehouse (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  gst_registration_id uuid,
  name text NOT NULL,
  line1 text,
  city text,
  state_code text CHECK (state_code ~ '^[0-9]{2}$'),
  pincode text,
  is_default boolean NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  row_version integer NOT NULL DEFAULT 1,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  FOREIGN KEY (tenant_id, gst_registration_id) REFERENCES gst_registration (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT warehouse_default_is_active CHECK (is_active OR NOT is_default)
);
CREATE UNIQUE INDEX warehouse_tenant_id_id_key ON warehouse (tenant_id, id);
CREATE UNIQUE INDEX warehouse_name ON warehouse (tenant_id, lower(name));
CREATE UNIQUE INDEX warehouse_one_default ON warehouse (tenant_id) WHERE is_default;

CREATE TABLE unit (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  code text NOT NULL CHECK (code ~ '^[A-Z0-9]{1,8}$'),
  name text NOT NULL,
  decimals integer NOT NULL CHECK (decimals BETWEEN 0 AND 3),
  is_active boolean NOT NULL DEFAULT true,
  row_version integer NOT NULL DEFAULT 1,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX unit_tenant_id_id_key ON unit (tenant_id, id);
CREATE UNIQUE INDEX unit_tenant_id_code_key ON unit (tenant_id, code);

CREATE TABLE item_group (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  name text NOT NULL,
  row_version integer NOT NULL DEFAULT 1,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX item_group_tenant_id_id_key ON item_group (tenant_id, id);
CREATE UNIQUE INDEX item_group_name ON item_group (tenant_id, lower(name));

CREATE TABLE item (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  name text NOT NULL,
  sku text CHECK (sku = upper(sku)),
  barcode text,
  kind text NOT NULL CHECK (kind IN ('stocked', 'service')),
  hsn_code text CHECK (hsn_code ~ '^([0-9]{4}|[0-9]{6}|[0-9]{8})$'),
  group_id uuid,
  unit_id uuid NOT NULL,
  mrp numeric(18, 2) CHECK (mrp >= 0),
  sale_price numeric(18, 4) CHECK (sale_price >= 0),
  track_batch boolean NOT NULL,
  track_expiry boolean NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  row_version integer NOT NULL DEFAULT 1,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  FOREIGN KEY (tenant_id, group_id) REFERENCES item_group (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (tenant_id, unit_id) REFERENCES unit (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT item_expiry_needs_batch CHECK (track_batch OR NOT track_expiry),
  CONSTRAINT item_service_has_no_batch CHECK (kind = 'stocked' OR NOT track_batch)
);
CREATE UNIQUE INDEX item_tenant_id_id_key ON item (tenant_id, id);
CREATE UNIQUE INDEX item_name ON item (tenant_id, lower(name));
CREATE UNIQUE INDEX item_tenant_id_sku_key ON item (tenant_id, sku);
CREATE UNIQUE INDEX item_tenant_id_barcode_key ON item (tenant_id, barcode);

-- A larger pack: a BOX of 12 has quantity 12 in the item's own unit.
CREATE TABLE item_pack (
  tenant_id uuid NOT NULL,
  item_id uuid NOT NULL,
  unit_id uuid NOT NULL,
  quantity numeric(18, 3) NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (tenant_id, item_id, unit_id),
  FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (tenant_id, unit_id) REFERENCES unit (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE price_list (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  name text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  row_version integer NOT NULL DEFAULT 1,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX price_list_tenant_id_id_key ON price_list (tenant_id, id);
CREATE UNIQUE INDEX price_list_name ON price_list (tenant_id, lower(name));

CREATE TABLE price_list_line (
  tenant_id uuid NOT NULL,
  price_list_id uuid NOT NULL,
  item_id uuid NOT NULL,
  price numeric(18, 4) NOT NULL CHECK (price >= 0),
  PRIMARY KEY (tenant_id, price_list_id, item_id),
  FOREIGN KEY (tenant_id, price_list_id) REFERENCES price_list (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE party (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  name text NOT NULL,
  is_customer boolean NOT NULL,
  is_supplier boolean NOT NULL,
  gst_treatment text NOT NULL CHECK (gst_treatment IN ('registered', 'composition', 'sez', 'unregistered')),
  gstin text CHECK (gstin ~ '^[0-9]{2}[0-9A-Z]{13}$'),
  contact_name text,
  phone text,
  email text,
  credit_limit numeric(18, 2) CHECK (credit_limit >= 0),
  credit_days integer NOT NULL DEFAULT 0 CHECK (credit_days BETWEEN 0 AND 365),
  price_list_id uuid,
  is_active boolean NOT NULL DEFAULT true,
  row_version integer NOT NULL DEFAULT 1,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  FOREIGN KEY (tenant_id, price_list_id) REFERENCES price_list (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT party_has_a_role CHECK (is_customer OR is_supplier),
  CONSTRAINT party_has_gstin CHECK ((gstin IS NULL) = (gst_treatment = 'unregistered'))
);
CREATE UNIQUE INDEX party_tenant_id_id_key ON party (tenant_id, id);
CREATE UNIQUE INDEX party_name ON party (tenant_id, lower(name));

CREATE TABLE party_address (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  party_id uuid NOT NULL,
  -- 0 is the billing address
  position integer NOT NULL CHECK (position >= 0),
  label text NOT NULL,
  line1 text,
  line2 text,
  city text,
  state_code text CHECK (state_code ~ '^[0-9]{2}$'),
  pincode text,
  FOREIGN KEY (tenant_id, party_id) REFERENCES party (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX party_address_tenant_id_party_id_position_key ON party_address (tenant_id, party_id, position);

CREATE TABLE import_job (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('customers', 'suppliers', 'items')),
  file_name text NOT NULL,
  status text NOT NULL DEFAULT 'mapping'
    CHECK (status IN ('mapping', 'review', 'importing', 'done', 'cancelled')),
  headers text[] NOT NULL,
  mapping jsonb NOT NULL,
  update_existing boolean NOT NULL DEFAULT false,
  event_id uuid,
  -- What was imported; kept after the rows are deleted
  result jsonb,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX import_job_tenant_id_id_key ON import_job (tenant_id, id);
CREATE INDEX import_job_tenant_id_created_at_idx ON import_job (tenant_id, created_at DESC);

-- A working copy of the file. Deleted when the import finishes or is cancelled.
CREATE TABLE import_row (
  tenant_id uuid NOT NULL,
  job_id uuid NOT NULL,
  row_number integer NOT NULL,
  raw text[] NOT NULL,
  -- What the person typed over the file, by our column name
  fixes jsonb NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'error', 'skipped')),
  action text CHECK (action IN ('create', 'update')),
  problems jsonb NOT NULL DEFAULT '[]',
  PRIMARY KEY (tenant_id, job_id, row_number),
  FOREIGN KEY (tenant_id, job_id) REFERENCES import_job (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

-- Isolation, grants and audit ---------------------------------------------------

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['company_profile', 'gst_registration', 'warehouse', 'unit', 'item_group',
    'item', 'item_pack', 'price_list', 'price_list_line', 'party', 'party_address', 'import_job',
    'import_row'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I
      USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO erp_app', t);
    IF t <> 'import_row' THEN
      EXECUTE format('CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON %I
        FOR EACH ROW EXECUTE FUNCTION write_audit_event(''tenant_id'')', t);
    END IF;
  END LOOP;
END
$$;
-- Parts of a record that are replaced as a whole. The records themselves are switched off, never deleted.
GRANT DELETE ON item_pack, price_list_line, party_address, import_row TO erp_app;

-- Existing companies ----------------------------------------------------------------
-- New companies get the same from the app. The nil id stands for the system in the audit log.

ALTER TABLE tenant NO FORCE ROW LEVEL SECURITY;
DO $$
DECLARE
  company uuid;
  nobody constant uuid := '00000000-0000-0000-0000-000000000000';
BEGIN
  FOR company IN SELECT id FROM tenant LOOP
    PERFORM set_config('app.tenant_id', company::text, true),
      set_config('app.user_id', nobody::text, true),
      set_config('app.request_id', 'migration:masters', true);
    UPDATE role SET permissions = permissions || CASE code
      WHEN 'owner' THEN ARRAY['customers.view', 'customers.manage', 'credit.view', 'credit.manage',
        'suppliers.view', 'suppliers.manage', 'items.view', 'items.manage', 'imports.view',
        'imports.manage', 'data.export']
      WHEN 'manager' THEN ARRAY['customers.view', 'credit.view', 'suppliers.view', 'items.view',
        'imports.view', 'customers.manage', 'credit.manage', 'suppliers.manage', 'items.manage',
        'imports.manage', 'data.export']
      WHEN 'accountant' THEN ARRAY['customers.view', 'credit.view', 'suppliers.view', 'items.view',
        'imports.view', 'customers.manage', 'suppliers.manage', 'imports.manage', 'data.export']
      WHEN 'sales' THEN ARRAY['customers.view', 'customers.manage', 'credit.view', 'items.view']
      WHEN 'purchase' THEN ARRAY['suppliers.view', 'suppliers.manage', 'items.view', 'items.manage']
      WHEN 'warehouse' THEN ARRAY['customers.view', 'suppliers.view', 'items.view']
      WHEN 'auditor' THEN ARRAY['customers.view', 'credit.view', 'suppliers.view', 'items.view',
        'imports.view', 'data.export']
      ELSE ARRAY[]::text[] END;
    INSERT INTO company_profile (id, tenant_id, created_by) VALUES (gen_random_uuid(), company, nobody);
    INSERT INTO warehouse (id, tenant_id, name, is_default, created_by)
      VALUES (gen_random_uuid(), company, 'Main Godown', true, nobody);
    INSERT INTO unit (id, tenant_id, code, name, decimals, created_by)
      SELECT gen_random_uuid(), company, u.code, u.name, u.decimals, nobody
      FROM (VALUES ('PCS', 'Pieces', 0), ('BOX', 'Box', 0), ('CTN', 'Carton', 0), ('PKT', 'Packet', 0),
        ('BAG', 'Bag', 0), ('DOZ', 'Dozen', 0), ('SET', 'Set', 0), ('KG', 'Kilogram', 3),
        ('LTR', 'Litre', 3), ('MTR', 'Metre', 3)) AS u (code, name, decimals);
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true), set_config('app.user_id', '', true);
END
$$;
ALTER TABLE tenant FORCE ROW LEVEL SECURITY;
