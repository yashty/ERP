-- Money that a salesperson took in a shop. See docs/adr/0042-field-collections.md.

CREATE TABLE field_collection (
  -- Made on the phone, so that the same money sent twice is there once.
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  party_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, party_id) REFERENCES party (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  salesperson_id uuid,
  FOREIGN KEY (tenant_id, salesperson_id) REFERENCES salesperson (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  collected_on date NOT NULL,
  mode text NOT NULL CHECK (mode IN ('cash', 'upi', 'bank_transfer', 'cheque')),
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  reference text,
  bank_name text,
  cheque_number text CHECK (cheque_number ~ '^\d{6}$'),
  cheque_date date,
  notes text,
  -- What it became. Nothing is posted until then.
  voucher_id uuid,
  FOREIGN KEY (tenant_id, voucher_id) REFERENCES money_voucher (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  cheque_id uuid,
  FOREIGN KEY (tenant_id, cheque_id) REFERENCES post_dated_cheque (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  refused_reason text,
  decided_at timestamptz(3),
  decided_by uuid,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  CHECK ((mode = 'cheque') = (cheque_number IS NOT NULL)),
  CHECK ((cheque_number IS NULL) = (cheque_date IS NULL)),
  CHECK (num_nonnulls(voucher_id, cheque_id, refused_reason) <= 1),
  CHECK ((decided_at IS NULL) = (num_nonnulls(voucher_id, cheque_id, refused_reason) = 0)),
  CHECK ((decided_at IS NULL) = (decided_by IS NULL))
);
CREATE UNIQUE INDEX field_collection_tenant_id_id_key ON field_collection (tenant_id, id);
CREATE INDEX field_collection_waiting_idx ON field_collection (tenant_id, party_id) WHERE decided_at IS NULL;
CREATE INDEX field_collection_mine_idx ON field_collection (tenant_id, created_by, created_at);

ALTER TABLE field_collection ENABLE ROW LEVEL SECURITY;
ALTER TABLE field_collection FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON field_collection
  USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT ON field_collection TO erp_app;
-- What was collected stays as it was entered. A wrong one is refused and entered again.
GRANT UPDATE (voucher_id, cheque_id, refused_reason, decided_at, decided_by) ON field_collection TO erp_app;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON field_collection
  FOR EACH ROW EXECUTE FUNCTION write_audit_event('tenant_id');

ALTER TABLE tenant NO FORCE ROW LEVEL SECURITY;
DO $$
DECLARE
  company uuid;
  nobody constant uuid := '00000000-0000-0000-0000-000000000000';
BEGIN
  FOR company IN SELECT id FROM tenant LOOP
    PERFORM set_config('app.tenant_id', company::text, true),
      set_config('app.user_id', nobody::text, true),
      set_config('app.request_id', 'migration:field_collections', true);
    UPDATE role SET permissions = permissions || ARRAY['field.collect'] WHERE code IN ('owner', 'manager', 'sales', 'field');
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true), set_config('app.user_id', '', true);
END
$$;
ALTER TABLE tenant FORCE ROW LEVEL SECURITY;
