-- Goods given free with a sale, and the schemes that give them. See docs/adr/0021-free-goods-and-schemes.md.

CREATE TABLE scheme (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  name text NOT NULL,
  item_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  -- Quantities are in the items' own units.
  buy_quantity numeric(18,3) NOT NULL CHECK (buy_quantity > 0),
  free_item_id uuid,
  FOREIGN KEY (tenant_id, free_item_id) REFERENCES item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  free_quantity numeric(18,3) CHECK (free_quantity > 0),
  discount numeric(7,4) CHECK (discount > 0 AND discount < 100),
  price_list_id uuid,
  FOREIGN KEY (tenant_id, price_list_id) REFERENCES price_list (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  valid_from date NOT NULL,
  valid_to date,
  is_active boolean NOT NULL DEFAULT true,
  row_version integer NOT NULL DEFAULT 1,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  CONSTRAINT scheme_gives_one_thing CHECK ((free_item_id IS NULL) = (free_quantity IS NULL) AND (free_item_id IS NULL) <> (discount IS NULL)),
  CONSTRAINT scheme_dates CHECK (valid_to IS NULL OR valid_to >= valid_from)
);
CREATE UNIQUE INDEX scheme_tenant_id_id_key ON scheme (tenant_id, id);
CREATE INDEX scheme_item_idx ON scheme (tenant_id, item_id);

ALTER TABLE scheme ENABLE ROW LEVEL SECURITY;
ALTER TABLE scheme FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON scheme USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT ON scheme TO erp_app;
GRANT UPDATE (name, item_id, buy_quantity, free_item_id, free_quantity, discount, price_list_id, valid_from, valid_to, is_active, row_version)
  ON scheme TO erp_app;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON scheme
  FOR EACH ROW EXECUTE FUNCTION write_audit_event('tenant_id');

-- A free line has no value, whoever writes it.
ALTER TABLE sales_order_line ADD COLUMN is_free boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT sales_order_line_free CHECK (NOT is_free OR (price = 0 AND amount = 0));
ALTER TABLE delivery_line ADD COLUMN is_free boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT delivery_line_free CHECK (NOT is_free OR (price = 0 AND amount = 0));
ALTER TABLE sales_invoice_line ADD COLUMN is_free boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT sales_invoice_line_free CHECK (NOT is_free OR (price = 0 AND amount = 0 AND charge = 0));
