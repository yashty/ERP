-- Stock ledger, stock documents and purchases. See docs/adr/0014-stock-and-purchases.md.

ALTER TABLE warehouse ADD COLUMN is_transit boolean NOT NULL DEFAULT false;

CREATE TABLE inventory_setting (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  allow_negative_stock boolean NOT NULL DEFAULT false,
  row_version integer NOT NULL DEFAULT 1,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX inventory_setting_tenant_id_id_key ON inventory_setting (tenant_id, id);
CREATE UNIQUE INDEX inventory_setting_tenant_id_key ON inventory_setting (tenant_id);

CREATE TABLE batch (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  item_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  batch_number text NOT NULL,
  expiry_date date,
  mrp numeric(18,2) CHECK (mrp >= 0),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX batch_tenant_id_id_key ON batch (tenant_id, id);
CREATE UNIQUE INDEX batch_tenant_id_item_id_batch_number_key ON batch (tenant_id, item_id, batch_number);

CREATE TABLE stock_movement (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  seq bigserial NOT NULL,
  item_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  warehouse_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouse (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  batch_id uuid,
  FOREIGN KEY (tenant_id, batch_id) REFERENCES batch (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  effective_date date NOT NULL,
  quantity numeric(18,3) NOT NULL,
  value numeric(18,2) NOT NULL,
  source_type text NOT NULL,
  source_id uuid NOT NULL,
  source_line_id uuid,
  journal_id uuid,
  FOREIGN KEY (tenant_id, journal_id) REFERENCES journal (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  reverses_id uuid,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  CONSTRAINT stock_movement_not_empty CHECK (quantity <> 0 OR value <> 0)
);
CREATE UNIQUE INDEX stock_movement_tenant_id_id_key ON stock_movement (tenant_id, id);
CREATE UNIQUE INDEX stock_movement_tenant_id_reverses_id_key ON stock_movement (tenant_id, reverses_id);
ALTER TABLE stock_movement ADD FOREIGN KEY (tenant_id, reverses_id) REFERENCES stock_movement (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX stock_movement_item_idx ON stock_movement (tenant_id, item_id, seq);
CREATE INDEX stock_movement_source_idx ON stock_movement (tenant_id, source_id);
CREATE INDEX stock_movement_date_idx ON stock_movement (tenant_id, effective_date);

CREATE TABLE item_cost (
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  item_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  quantity numeric(18,3) NOT NULL DEFAULT 0,
  value numeric(18,2) NOT NULL DEFAULT 0,
  last_rate numeric(18,6) NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, item_id)
);

CREATE TABLE stock_position (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  item_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  warehouse_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouse (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  batch_id uuid,
  FOREIGN KEY (tenant_id, batch_id) REFERENCES batch (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  quantity numeric(18,3) NOT NULL DEFAULT 0,
  last_date date NOT NULL
);
CREATE UNIQUE INDEX stock_position_tenant_id_id_key ON stock_position (tenant_id, id);
CREATE UNIQUE INDEX stock_position_place_key ON stock_position (tenant_id, item_id, warehouse_id, (coalesce(batch_id, '00000000-0000-0000-0000-000000000000'::uuid)));

CREATE TABLE stock_transfer (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  from_warehouse_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, from_warehouse_id) REFERENCES warehouse (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  to_warehouse_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, to_warehouse_id) REFERENCES warehouse (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  transfer_date date NOT NULL,
  received_date date,
  notes text,
  is_cancelled boolean NOT NULL DEFAULT false,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  CONSTRAINT stock_transfer_two_places CHECK (from_warehouse_id <> to_warehouse_id)
);
CREATE UNIQUE INDEX stock_transfer_tenant_id_id_key ON stock_transfer (tenant_id, id);

CREATE TABLE stock_transfer_line (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  transfer_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, transfer_id) REFERENCES stock_transfer (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  line_no integer NOT NULL,
  item_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  batch_id uuid,
  FOREIGN KEY (tenant_id, batch_id) REFERENCES batch (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  unit_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, unit_id) REFERENCES unit (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  unit_quantity numeric(18,3) NOT NULL CHECK (unit_quantity > 0),
  quantity numeric(18,3) NOT NULL CHECK (quantity > 0)
);
CREATE UNIQUE INDEX stock_transfer_line_tenant_id_id_key ON stock_transfer_line (tenant_id, id);
CREATE UNIQUE INDEX stock_transfer_line_tenant_id_transfer_id_line_no_key ON stock_transfer_line (tenant_id, transfer_id, line_no);

CREATE TABLE stock_count (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  warehouse_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouse (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  count_date date NOT NULL,
  notes text,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'posted', 'cancelled')),
  row_version integer NOT NULL DEFAULT 1,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX stock_count_tenant_id_id_key ON stock_count (tenant_id, id);

CREATE TABLE stock_count_line (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  count_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, count_id) REFERENCES stock_count (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  line_no integer NOT NULL,
  item_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  batch_id uuid,
  FOREIGN KEY (tenant_id, batch_id) REFERENCES batch (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  expected numeric(18,3) NOT NULL,
  counted numeric(18,3) CHECK (counted >= 0)
);
CREATE UNIQUE INDEX stock_count_line_tenant_id_id_key ON stock_count_line (tenant_id, id);
CREATE UNIQUE INDEX stock_count_line_tenant_id_count_id_line_no_key ON stock_count_line (tenant_id, count_id, line_no);

CREATE TABLE stock_adjustment (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  warehouse_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouse (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  adjustment_date date NOT NULL,
  reason text NOT NULL CHECK (reason IN ('found', 'lost', 'damaged', 'expired', 'sample', 'count', 'opening')),
  notes text,
  count_id uuid,
  FOREIGN KEY (tenant_id, count_id) REFERENCES stock_count (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  cgst numeric(18,2) NOT NULL DEFAULT 0 CHECK (cgst >= 0),
  sgst numeric(18,2) NOT NULL DEFAULT 0 CHECK (sgst >= 0),
  igst numeric(18,2) NOT NULL DEFAULT 0 CHECK (igst >= 0),
  cess numeric(18,2) NOT NULL DEFAULT 0 CHECK (cess >= 0),
  is_cancelled boolean NOT NULL DEFAULT false,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX stock_adjustment_tenant_id_id_key ON stock_adjustment (tenant_id, id);

CREATE TABLE stock_adjustment_line (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  adjustment_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, adjustment_id) REFERENCES stock_adjustment (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  line_no integer NOT NULL,
  item_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  batch_id uuid,
  FOREIGN KEY (tenant_id, batch_id) REFERENCES batch (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  quantity numeric(18,3) NOT NULL CHECK (quantity <> 0),
  unit_cost numeric(18,4) CHECK (unit_cost >= 0)
);
CREATE UNIQUE INDEX stock_adjustment_line_tenant_id_id_key ON stock_adjustment_line (tenant_id, id);
CREATE UNIQUE INDEX stock_adjustment_line_tenant_id_adjustment_id_line_no_key ON stock_adjustment_line (tenant_id, adjustment_id, line_no);

CREATE TABLE reorder_rule (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  item_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  level numeric(18,3) NOT NULL CHECK (level >= 0),
  order_quantity numeric(18,3) NOT NULL CHECK (order_quantity > 0),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX reorder_rule_tenant_id_id_key ON reorder_rule (tenant_id, id);
CREATE UNIQUE INDEX reorder_rule_tenant_id_item_id_key ON reorder_rule (tenant_id, item_id);

CREATE TABLE purchase_order (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  party_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, party_id) REFERENCES party (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  warehouse_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouse (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  order_date date NOT NULL,
  expected_date date,
  notes text,
  total numeric(18,2) NOT NULL CHECK (total >= 0),
  is_closed boolean NOT NULL DEFAULT false,
  is_cancelled boolean NOT NULL DEFAULT false,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX purchase_order_tenant_id_id_key ON purchase_order (tenant_id, id);
CREATE INDEX purchase_order_party_idx ON purchase_order (tenant_id, party_id);

CREATE TABLE purchase_order_line (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  order_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, order_id) REFERENCES purchase_order (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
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
CREATE UNIQUE INDEX purchase_order_line_tenant_id_id_key ON purchase_order_line (tenant_id, id);
CREATE UNIQUE INDEX purchase_order_line_tenant_id_order_id_line_no_key ON purchase_order_line (tenant_id, order_id, line_no);
CREATE INDEX purchase_order_line_item_idx ON purchase_order_line (tenant_id, item_id);

CREATE TABLE goods_receipt (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  party_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, party_id) REFERENCES party (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  warehouse_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouse (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  receipt_date date NOT NULL,
  order_id uuid,
  FOREIGN KEY (tenant_id, order_id) REFERENCES purchase_order (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  reference text,
  notes text,
  total numeric(18,2) NOT NULL CHECK (total >= 0),
  is_cancelled boolean NOT NULL DEFAULT false,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX goods_receipt_tenant_id_id_key ON goods_receipt (tenant_id, id);
CREATE INDEX goods_receipt_party_idx ON goods_receipt (tenant_id, party_id);
CREATE INDEX goods_receipt_order_idx ON goods_receipt (tenant_id, order_id);

CREATE TABLE goods_receipt_line (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  receipt_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, receipt_id) REFERENCES goods_receipt (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  line_no integer NOT NULL,
  order_line_id uuid,
  FOREIGN KEY (tenant_id, order_line_id) REFERENCES purchase_order_line (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  item_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  batch_id uuid,
  FOREIGN KEY (tenant_id, batch_id) REFERENCES batch (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  unit_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, unit_id) REFERENCES unit (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  unit_quantity numeric(18,3) NOT NULL CHECK (unit_quantity > 0),
  quantity numeric(18,3) NOT NULL CHECK (quantity > 0),
  price numeric(18,4) NOT NULL CHECK (price >= 0),
  discount numeric(7,4) NOT NULL DEFAULT 0 CHECK (discount >= 0 AND discount <= 100),
  amount numeric(18,2) NOT NULL CHECK (amount >= 0)
);
CREATE UNIQUE INDEX goods_receipt_line_tenant_id_id_key ON goods_receipt_line (tenant_id, id);
CREATE UNIQUE INDEX goods_receipt_line_tenant_id_receipt_id_line_no_key ON goods_receipt_line (tenant_id, receipt_id, line_no);
CREATE INDEX goods_receipt_line_order_line_idx ON goods_receipt_line (tenant_id, order_line_id);

CREATE TABLE supplier_bill (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  party_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, party_id) REFERENCES party (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  warehouse_id uuid,
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouse (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  supplier_number text NOT NULL,
  bill_date date NOT NULL,
  financial_year integer NOT NULL,
  posting_date date NOT NULL,
  due_date date NOT NULL,
  notes text,
  goods_total numeric(18,2) NOT NULL CHECK (goods_total >= 0),
  charges numeric(18,2) NOT NULL DEFAULT 0 CHECK (charges >= 0),
  charges_to text NOT NULL DEFAULT 'stock' CHECK (charges_to IN ('stock', 'expense')),
  cgst numeric(18,2) NOT NULL DEFAULT 0 CHECK (cgst >= 0),
  sgst numeric(18,2) NOT NULL DEFAULT 0 CHECK (sgst >= 0),
  igst numeric(18,2) NOT NULL DEFAULT 0 CHECK (igst >= 0),
  cess numeric(18,2) NOT NULL DEFAULT 0 CHECK (cess >= 0),
  credit_allowed boolean NOT NULL DEFAULT true,
  reverse_charge boolean NOT NULL DEFAULT false,
  round_off numeric(18,2) NOT NULL DEFAULT 0 CHECK (abs(round_off) < 1),
  total numeric(18,2) NOT NULL CHECK (total > 0),
  tds numeric(18,2) NOT NULL DEFAULT 0 CHECK (tds >= 0),
  is_cancelled boolean NOT NULL DEFAULT false,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX supplier_bill_tenant_id_id_key ON supplier_bill (tenant_id, id);
CREATE UNIQUE INDEX supplier_bill_once ON supplier_bill (tenant_id, party_id, financial_year, upper(supplier_number)) WHERE NOT is_cancelled;
CREATE INDEX supplier_bill_date_idx ON supplier_bill (tenant_id, posting_date);

CREATE TABLE supplier_bill_line (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  bill_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, bill_id) REFERENCES supplier_bill (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  line_no integer NOT NULL,
  kind text NOT NULL CHECK (kind IN ('receipt', 'goods', 'expense')),
  receipt_line_id uuid,
  FOREIGN KEY (tenant_id, receipt_line_id) REFERENCES goods_receipt_line (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  account_id uuid,
  FOREIGN KEY (tenant_id, account_id) REFERENCES account (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  item_id uuid,
  FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  batch_id uuid,
  FOREIGN KEY (tenant_id, batch_id) REFERENCES batch (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  description text,
  unit_id uuid,
  FOREIGN KEY (tenant_id, unit_id) REFERENCES unit (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  unit_quantity numeric(18,3) CHECK (unit_quantity > 0),
  quantity numeric(18,3) CHECK (quantity > 0),
  price numeric(18,4) CHECK (price >= 0),
  discount numeric(7,4) NOT NULL DEFAULT 0 CHECK (discount >= 0 AND discount <= 100),
  amount numeric(18,2) NOT NULL CHECK (amount >= 0),
  difference numeric(18,2) NOT NULL DEFAULT 0,
  CONSTRAINT supplier_bill_line_kind CHECK (CASE kind WHEN 'expense' THEN account_id IS NOT NULL AND item_id IS NULL WHEN 'receipt' THEN receipt_line_id IS NOT NULL AND item_id IS NOT NULL AND quantity IS NOT NULL ELSE item_id IS NOT NULL AND quantity IS NOT NULL AND receipt_line_id IS NULL END)
);
CREATE UNIQUE INDEX supplier_bill_line_tenant_id_id_key ON supplier_bill_line (tenant_id, id);
CREATE UNIQUE INDEX supplier_bill_line_tenant_id_bill_id_line_no_key ON supplier_bill_line (tenant_id, bill_id, line_no);
CREATE INDEX supplier_bill_line_receipt_line_idx ON supplier_bill_line (tenant_id, receipt_line_id);

CREATE TABLE purchase_return (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  party_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, party_id) REFERENCES party (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  warehouse_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouse (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  return_date date NOT NULL,
  receipt_id uuid,
  FOREIGN KEY (tenant_id, receipt_id) REFERENCES goods_receipt (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  bill_id uuid,
  FOREIGN KEY (tenant_id, bill_id) REFERENCES supplier_bill (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  reason text NOT NULL,
  goods_total numeric(18,2) NOT NULL CHECK (goods_total >= 0),
  cgst numeric(18,2) NOT NULL DEFAULT 0 CHECK (cgst >= 0),
  sgst numeric(18,2) NOT NULL DEFAULT 0 CHECK (sgst >= 0),
  igst numeric(18,2) NOT NULL DEFAULT 0 CHECK (igst >= 0),
  cess numeric(18,2) NOT NULL DEFAULT 0 CHECK (cess >= 0),
  total numeric(18,2) NOT NULL CHECK (total >= 0),
  is_cancelled boolean NOT NULL DEFAULT false,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  CONSTRAINT purchase_return_one_source CHECK ((receipt_id IS NULL) <> (bill_id IS NULL))
);
CREATE UNIQUE INDEX purchase_return_tenant_id_id_key ON purchase_return (tenant_id, id);

CREATE TABLE purchase_return_line (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  return_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, return_id) REFERENCES purchase_return (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  line_no integer NOT NULL,
  receipt_line_id uuid,
  FOREIGN KEY (tenant_id, receipt_line_id) REFERENCES goods_receipt_line (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  bill_line_id uuid,
  FOREIGN KEY (tenant_id, bill_line_id) REFERENCES supplier_bill_line (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  item_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  batch_id uuid,
  FOREIGN KEY (tenant_id, batch_id) REFERENCES batch (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  unit_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, unit_id) REFERENCES unit (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  unit_quantity numeric(18,3) NOT NULL CHECK (unit_quantity > 0),
  quantity numeric(18,3) NOT NULL CHECK (quantity > 0),
  amount numeric(18,2) NOT NULL CHECK (amount >= 0)
);
CREATE UNIQUE INDEX purchase_return_line_tenant_id_id_key ON purchase_return_line (tenant_id, id);
CREATE UNIQUE INDEX purchase_return_line_tenant_id_return_id_line_no_key ON purchase_return_line (tenant_id, return_id, line_no);
CREATE INDEX purchase_return_line_receipt_line_idx ON purchase_return_line (tenant_id, receipt_line_id);
CREATE INDEX purchase_return_line_bill_line_idx ON purchase_return_line (tenant_id, bill_line_id);

-- Isolation, grants and audit ---------------------------------------------------------

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['inventory_setting', 'batch', 'stock_movement', 'item_cost', 'stock_position',
    'stock_transfer', 'stock_transfer_line', 'stock_count', 'stock_count_line', 'stock_adjustment',
    'stock_adjustment_line', 'reorder_rule', 'purchase_order', 'purchase_order_line', 'goods_receipt',
    'goods_receipt_line', 'supplier_bill', 'supplier_bill_line', 'purchase_return', 'purchase_return_line'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I
      USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO erp_app', t);
    -- Lines are written once with their document, which is audited. Movements say who and when themselves.
    IF t NOT LIKE '%\_line' AND t NOT IN ('stock_movement', 'item_cost', 'stock_position') THEN
      EXECUTE format('CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON %I
        FOR EACH ROW EXECUTE FUNCTION write_audit_event(''tenant_id'')', t);
    END IF;
  END LOOP;
END
$$;
-- Both totals are written only by the movement trigger below.
REVOKE INSERT ON item_cost, stock_position FROM erp_app;
GRANT USAGE ON SEQUENCE stock_movement_seq_seq TO erp_app;
GRANT UPDATE (allow_negative_stock, row_version) ON inventory_setting TO erp_app;
GRANT UPDATE (received_date, is_cancelled) ON stock_transfer TO erp_app;
GRANT UPDATE (status, row_version) ON stock_count TO erp_app;
GRANT UPDATE (counted) ON stock_count_line TO erp_app;
GRANT UPDATE (level, order_quantity) ON reorder_rule TO erp_app;
GRANT DELETE ON reorder_rule TO erp_app;
GRANT UPDATE (is_cancelled) ON stock_adjustment, goods_receipt, supplier_bill, purchase_return TO erp_app;
GRANT UPDATE (is_closed, is_cancelled) ON purchase_order TO erp_app;

-- Stock ledger ------------------------------------------------------------------------

-- Costing needs the totals to stand still until commit. The order prevents deadlocks.
CREATE FUNCTION lock_item_costs(items uuid[])
RETURNS TABLE (item_id uuid, quantity numeric, value numeric, last_rate numeric)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  INSERT INTO item_cost (tenant_id, item_id)
    SELECT app_tenant_id(), i FROM (SELECT DISTINCT unnest(items) AS i ORDER BY 1) wanted
    ON CONFLICT DO NOTHING;
  RETURN QUERY SELECT c.item_id, c.quantity, c.value, c.last_rate FROM item_cost c
    WHERE c.tenant_id = app_tenant_id() AND c.item_id = ANY (items) ORDER BY c.item_id FOR UPDATE;
END
$$;
REVOKE ALL ON FUNCTION lock_item_costs(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lock_item_costs(uuid[]) TO erp_app;

CREATE FUNCTION apply_stock_movement() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  left_over numeric;
  latest date;
  lowest numeric;
BEGIN
  IF EXISTS (SELECT 1 FROM accounting_period WHERE tenant_id = NEW.tenant_id
      AND NEW.effective_date BETWEEN starts_on AND ends_on AND status = 'closed') THEN
    RAISE EXCEPTION 'RULE:period_closed stock cannot move on %', NEW.effective_date;
  END IF;

  INSERT INTO item_cost AS c (tenant_id, item_id, quantity, value, last_rate)
    VALUES (NEW.tenant_id, NEW.item_id, NEW.quantity, NEW.value,
      CASE WHEN NEW.quantity > 0 THEN round(NEW.value / NEW.quantity, 6) ELSE 0 END)
    ON CONFLICT (tenant_id, item_id) DO UPDATE SET
      quantity = c.quantity + NEW.quantity,
      value = c.value + NEW.value,
      -- Remembered after the stock runs out, to value what comes and goes later.
      last_rate = CASE WHEN c.quantity + NEW.quantity > 0 AND c.value + NEW.value >= 0
        THEN round((c.value + NEW.value) / (c.quantity + NEW.quantity), 6) ELSE c.last_rate END;
  IF NEW.quantity = 0 THEN
    RETURN NULL;
  END IF;

  SELECT last_date INTO latest FROM stock_position WHERE tenant_id = NEW.tenant_id AND item_id = NEW.item_id
    AND warehouse_id = NEW.warehouse_id AND batch_id IS NOT DISTINCT FROM NEW.batch_id;
  INSERT INTO stock_position AS p (id, tenant_id, item_id, warehouse_id, batch_id, quantity, last_date)
    VALUES (gen_random_uuid(), NEW.tenant_id, NEW.item_id, NEW.warehouse_id, NEW.batch_id, NEW.quantity, NEW.effective_date)
    ON CONFLICT (tenant_id, item_id, warehouse_id, (coalesce(batch_id, '00000000-0000-0000-0000-000000000000'::uuid)))
    DO UPDATE SET quantity = p.quantity + NEW.quantity, last_date = greatest(p.last_date, NEW.effective_date)
    RETURNING quantity INTO left_over;
  IF NEW.quantity > 0 OR EXISTS (SELECT 1 FROM inventory_setting
      WHERE tenant_id = NEW.tenant_id AND allow_negative_stock) THEN
    RETURN NULL;
  END IF;
  IF left_over < 0 THEN
    RAISE EXCEPTION 'RULE:not_enough_stock % would be left', left_over;
  END IF;
  -- Taken out in the past: there must also have been enough on every day since.
  IF latest > NEW.effective_date THEN
    SELECT min(running) INTO lowest FROM (
      SELECT m.effective_date, sum(sum(m.quantity)) OVER (ORDER BY m.effective_date) AS running
      FROM stock_movement m WHERE m.tenant_id = NEW.tenant_id AND m.item_id = NEW.item_id
        AND m.warehouse_id = NEW.warehouse_id AND m.batch_id IS NOT DISTINCT FROM NEW.batch_id
      GROUP BY m.effective_date) days
    WHERE days.effective_date >= NEW.effective_date;
    IF lowest < 0 THEN
      RAISE EXCEPTION 'RULE:not_enough_stock_then % would have been left on an earlier day', lowest;
    END IF;
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION apply_stock_movement() FROM PUBLIC;
CREATE TRIGGER apply_stock_movement AFTER INSERT ON stock_movement
  FOR EACH ROW EXECUTE FUNCTION apply_stock_movement();

-- No stock, no value: otherwise the ledger would carry money for nothing.
CREATE FUNCTION check_item_cost() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  c item_cost;
BEGIN
  SELECT * INTO c FROM item_cost WHERE tenant_id = NEW.tenant_id AND item_id = NEW.item_id;
  IF (c.quantity = 0 AND c.value <> 0) OR (c.quantity > 0 AND c.value < 0) OR (c.quantity < 0 AND c.value > 0) THEN
    RAISE EXCEPTION 'Item % has quantity % worth %', NEW.item_id, c.quantity, c.value;
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER check_item_cost AFTER INSERT OR UPDATE ON item_cost
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_item_cost();

-- A cancelled document stays cancelled, and a received transfer stays received.
CREATE FUNCTION keep_document_state() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.is_cancelled THEN
    RAISE EXCEPTION 'RULE:already_reversed this is already cancelled';
  END IF;
  RETURN NEW;
END
$$;
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['stock_transfer', 'stock_adjustment', 'purchase_order', 'goods_receipt',
    'supplier_bill', 'purchase_return'] LOOP
    EXECUTE format('CREATE TRIGGER keep_document_state BEFORE UPDATE ON %I
      FOR EACH ROW EXECUTE FUNCTION keep_document_state()', t);
  END LOOP;
END
$$;

-- Quantities are kept in the item's own unit, so it cannot change under them.
CREATE FUNCTION keep_item_unit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.unit_id, NEW.kind, NEW.track_batch) IS DISTINCT FROM (OLD.unit_id, OLD.kind, OLD.track_batch)
    AND (EXISTS (SELECT 1 FROM stock_movement WHERE tenant_id = OLD.tenant_id AND item_id = OLD.id)
      OR EXISTS (SELECT 1 FROM purchase_order_line WHERE tenant_id = OLD.tenant_id AND item_id = OLD.id)) THEN
    RAISE EXCEPTION 'RULE:item_in_use this item has stock entries';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER keep_item_unit BEFORE UPDATE ON item FOR EACH ROW EXECUTE FUNCTION keep_item_unit();

-- Excel files of opening stock.
ALTER TABLE import_job DROP CONSTRAINT import_job_kind_check;
ALTER TABLE import_job ADD CONSTRAINT import_job_kind_check
  CHECK (kind IN ('customers', 'suppliers', 'items', 'customer_dues', 'supplier_dues', 'opening_stock'));

-- Existing companies ------------------------------------------------------------------

ALTER TABLE tenant NO FORCE ROW LEVEL SECURITY;
DO $$
DECLARE
  company uuid;
  nobody constant uuid := '00000000-0000-0000-0000-000000000000';
BEGIN
  FOR company IN SELECT id FROM tenant LOOP
    PERFORM set_config('app.tenant_id', company::text, true),
      set_config('app.user_id', nobody::text, true),
      set_config('app.request_id', 'migration:stock_and_purchases', true);
    UPDATE role SET permissions = permissions || CASE code
      WHEN 'owner' THEN ARRAY['costs.view', 'stock.view', 'stock.transfer', 'stock.count', 'stock.adjust', 'stock.approve',
        'purchase_orders.view', 'purchase_orders.post', 'purchase_orders.approve', 'goods_receipts.view',
        'goods_receipts.post', 'bills.view', 'bills.create', 'bills.post', 'bills.approve',
        'purchase_returns.view', 'purchase_returns.post']
      WHEN 'manager' THEN ARRAY['costs.view', 'stock.view', 'stock.transfer', 'stock.count', 'stock.adjust', 'stock.approve',
        'purchase_orders.view', 'purchase_orders.post', 'purchase_orders.approve', 'goods_receipts.view',
        'goods_receipts.post', 'bills.view', 'bills.create', 'bills.post', 'bills.approve',
        'purchase_returns.view', 'purchase_returns.post']
      WHEN 'accountant' THEN ARRAY['costs.view', 'stock.view', 'purchase_orders.view', 'goods_receipts.view',
        'bills.view', 'bills.create', 'bills.post', 'purchase_returns.view', 'purchase_returns.post']
      WHEN 'sales' THEN ARRAY['stock.view']
      WHEN 'purchase' THEN ARRAY['costs.view', 'stock.view', 'purchase_orders.view', 'purchase_orders.post',
        'goods_receipts.view', 'goods_receipts.post', 'bills.view', 'bills.create', 'purchase_returns.view',
        'purchase_returns.post']
      WHEN 'warehouse' THEN ARRAY['stock.view', 'stock.transfer', 'stock.count', 'purchase_orders.view',
        'goods_receipts.view', 'goods_receipts.post', 'purchase_returns.view', 'purchase_returns.post']
      WHEN 'auditor' THEN ARRAY['costs.view', 'stock.view', 'purchase_orders.view', 'goods_receipts.view',
        'bills.view', 'purchase_returns.view']
      ELSE ARRAY[]::text[] END;
    INSERT INTO inventory_setting (id, tenant_id, created_by) VALUES (gen_random_uuid(), company, nobody);
    INSERT INTO warehouse (id, tenant_id, name, is_default, is_active, is_transit, created_by)
      VALUES (gen_random_uuid(), company, 'On the way (system)', false, true, true, nobody);
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true), set_config('app.user_id', '', true);
END
$$;
ALTER TABLE tenant FORCE ROW LEVEL SECURITY;
