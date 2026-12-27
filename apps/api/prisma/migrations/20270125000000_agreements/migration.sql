-- A long agreement: prices and quantities settled once, which orders then draw from. It posts nothing and keeps no
-- goods. What has been drawn is always counted from the orders, so nothing here can drift from them.
CREATE TABLE agreement (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  side text NOT NULL CHECK (side IN ('sales', 'purchase')),
  party_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, party_id) REFERENCES party (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  agreement_date date NOT NULL,
  valid_from date NOT NULL,
  valid_to date NOT NULL CHECK (valid_to >= valid_from),
  reference text CHECK (length(reference) BETWEEN 1 AND 100),
  notes text CHECK (length(notes) BETWEEN 1 AND 500),
  total numeric(18,2) NOT NULL CHECK (total >= 0),
  is_closed boolean NOT NULL DEFAULT false,
  is_cancelled boolean NOT NULL DEFAULT false,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX agreement_tenant_id_id_key ON agreement (tenant_id, id);
CREATE INDEX agreement_party_idx ON agreement (tenant_id, party_id);

CREATE TABLE agreement_line (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  agreement_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, agreement_id) REFERENCES agreement (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  line_no integer NOT NULL,
  item_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  unit_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, unit_id) REFERENCES unit (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  unit_quantity numeric(18,3) NOT NULL CHECK (unit_quantity > 0),
  quantity numeric(18,3) NOT NULL CHECK (quantity > 0),
  price numeric(18,4) NOT NULL CHECK (price >= 0),
  discount numeric(7,4) NOT NULL DEFAULT 0 CHECK (discount >= 0 AND discount <= 100),
  amount numeric(18,2) NOT NULL CHECK (amount >= 0)
);
CREATE UNIQUE INDEX agreement_line_tenant_id_id_key ON agreement_line (tenant_id, id);
-- One price for one item.
CREATE UNIQUE INDEX agreement_line_item_key ON agreement_line (tenant_id, agreement_id, item_id);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['agreement', 'agreement_line'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I
      USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO erp_app', t);
  END LOOP;
END
$$;
GRANT UPDATE (is_closed, is_cancelled) ON agreement TO erp_app;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON agreement
  FOR EACH ROW EXECUTE FUNCTION write_audit_event('tenant_id');

ALTER TABLE sales_order ADD COLUMN agreement_id uuid,
  ADD CONSTRAINT sales_order_agreement_fkey FOREIGN KEY (tenant_id, agreement_id)
    REFERENCES agreement (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE purchase_order ADD COLUMN agreement_id uuid,
  ADD CONSTRAINT purchase_order_agreement_fkey FOREIGN KEY (tenant_id, agreement_id)
    REFERENCES agreement (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX sales_order_agreement_idx ON sales_order (tenant_id, agreement_id) WHERE agreement_id IS NOT NULL;
CREATE INDEX purchase_order_agreement_idx ON purchase_order (tenant_id, agreement_id) WHERE agreement_id IS NOT NULL;
