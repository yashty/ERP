-- Sales, GST and e-documents. See docs/adr/0015-sales-and-tax.md.

-- GST rules are data that an operator loads after a CA has confirmed them (npm run tax:load).
-- They are the same for every company, and the app can only read them.
CREATE TABLE tax_rule_set (
  code text PRIMARY KEY,
  effective_from date NOT NULL UNIQUE,
  is_fictional boolean NOT NULL,
  rules jsonb NOT NULL,
  loaded_at timestamptz(3) NOT NULL DEFAULT now()
);
ALTER TABLE tax_rule_set ENABLE ROW LEVEL SECURITY;
ALTER TABLE tax_rule_set FORCE ROW LEVEL SECURITY;
CREATE POLICY read_by_all ON tax_rule_set FOR SELECT USING (true);
CREATE POLICY loaded_by_operator ON tax_rule_set FOR ALL TO erp_owner USING (true) WITH CHECK (true);
GRANT SELECT ON tax_rule_set TO erp_app;

CREATE TABLE item_tax_rate (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  item_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  effective_from date NOT NULL,
  treatment text NOT NULL CHECK (treatment IN ('taxable', 'nil', 'exempt', 'non_gst')),
  gst_rate numeric(7,4) NOT NULL DEFAULT 0 CHECK (gst_rate >= 0),
  cess_rate numeric(7,4) NOT NULL DEFAULT 0 CHECK (cess_rate >= 0),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  CONSTRAINT item_tax_rate_zero CHECK (treatment = 'taxable' OR (gst_rate = 0 AND cess_rate = 0))
);
CREATE UNIQUE INDEX item_tax_rate_tenant_id_id_key ON item_tax_rate (tenant_id, id);
CREATE UNIQUE INDEX item_tax_rate_tenant_id_item_id_effective_from_key ON item_tax_rate (tenant_id, item_id, effective_from);

CREATE TABLE sales_setting (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  round_total boolean NOT NULL DEFAULT true,
  overdue_days integer CHECK (overdue_days BETWEEN 0 AND 365),
  terms text,
  bank_details text,
  e_invoice boolean NOT NULL DEFAULT false,
  row_version integer NOT NULL DEFAULT 1,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX sales_setting_tenant_id_id_key ON sales_setting (tenant_id, id);
CREATE UNIQUE INDEX sales_setting_tenant_id_key ON sales_setting (tenant_id);

CREATE TABLE sales_order (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('quotation', 'order')),
  quotation_id uuid,
  party_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, party_id) REFERENCES party (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  warehouse_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouse (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  order_date date NOT NULL,
  due_date date,
  reference text,
  notes text,
  total numeric(18,2) NOT NULL CHECK (total >= 0),
  is_closed boolean NOT NULL DEFAULT false,
  is_cancelled boolean NOT NULL DEFAULT false,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX sales_order_tenant_id_id_key ON sales_order (tenant_id, id);
ALTER TABLE sales_order ADD FOREIGN KEY (tenant_id, quotation_id) REFERENCES sales_order (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX sales_order_party_idx ON sales_order (tenant_id, party_id);

CREATE TABLE sales_order_line (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  order_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, order_id) REFERENCES sales_order (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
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
CREATE UNIQUE INDEX sales_order_line_tenant_id_id_key ON sales_order_line (tenant_id, id);
CREATE UNIQUE INDEX sales_order_line_tenant_id_order_id_line_no_key ON sales_order_line (tenant_id, order_id, line_no);
CREATE INDEX sales_order_line_item_idx ON sales_order_line (tenant_id, item_id);

CREATE TABLE delivery (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  party_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, party_id) REFERENCES party (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  warehouse_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouse (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  order_id uuid,
  FOREIGN KEY (tenant_id, order_id) REFERENCES sales_order (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  delivery_date date NOT NULL,
  reason text NOT NULL,
  reference text,
  total numeric(18,2) NOT NULL CHECK (total >= 0),
  is_cancelled boolean NOT NULL DEFAULT false,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX delivery_tenant_id_id_key ON delivery (tenant_id, id);
CREATE INDEX delivery_party_idx ON delivery (tenant_id, party_id);

CREATE TABLE delivery_line (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  delivery_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, delivery_id) REFERENCES delivery (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  line_no integer NOT NULL,
  order_line_id uuid,
  FOREIGN KEY (tenant_id, order_line_id) REFERENCES sales_order_line (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  item_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  unit_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, unit_id) REFERENCES unit (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  unit_quantity numeric(18,3) NOT NULL CHECK (unit_quantity > 0),
  quantity numeric(18,3) NOT NULL CHECK (quantity > 0),
  price numeric(18,4) NOT NULL CHECK (price >= 0),
  discount numeric(7,4) NOT NULL DEFAULT 0 CHECK (discount >= 0 AND discount <= 100),
  amount numeric(18,2) NOT NULL CHECK (amount >= 0),
  cost numeric(18,2) NOT NULL
);
CREATE UNIQUE INDEX delivery_line_tenant_id_id_key ON delivery_line (tenant_id, id);
CREATE UNIQUE INDEX delivery_line_tenant_id_delivery_id_line_no_key ON delivery_line (tenant_id, delivery_id, line_no);
CREATE INDEX delivery_line_order_line_idx ON delivery_line (tenant_id, order_line_id);

CREATE TABLE sales_invoice (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  party_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, party_id) REFERENCES party (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  warehouse_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouse (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  order_id uuid,
  FOREIGN KEY (tenant_id, order_id) REFERENCES sales_order (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  invoice_date date NOT NULL,
  due_date date NOT NULL,
  reference text,
  notes text,
  seller jsonb NOT NULL,
  bill_to jsonb NOT NULL,
  ship_to jsonb,
  rule_set text,
  place_of_supply text,
  inter_state boolean NOT NULL DEFAULT false,
  goods_total numeric(18,2) NOT NULL CHECK (goods_total >= 0),
  charges numeric(18,2) NOT NULL DEFAULT 0 CHECK (charges >= 0),
  cgst numeric(18,2) NOT NULL DEFAULT 0 CHECK (cgst >= 0),
  sgst numeric(18,2) NOT NULL DEFAULT 0 CHECK (sgst >= 0),
  igst numeric(18,2) NOT NULL DEFAULT 0 CHECK (igst >= 0),
  cess numeric(18,2) NOT NULL DEFAULT 0 CHECK (cess >= 0),
  round_off numeric(18,2) NOT NULL DEFAULT 0 CHECK (abs(round_off) < 1),
  total numeric(18,2) NOT NULL CHECK (total >= 0),
  is_cancelled boolean NOT NULL DEFAULT false,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  CONSTRAINT sales_invoice_adds_up CHECK (total = goods_total + charges + cgst + sgst + igst + cess + round_off)
);
CREATE UNIQUE INDEX sales_invoice_tenant_id_id_key ON sales_invoice (tenant_id, id);
CREATE INDEX sales_invoice_party_idx ON sales_invoice (tenant_id, party_id);
CREATE INDEX sales_invoice_date_idx ON sales_invoice (tenant_id, invoice_date);

CREATE TABLE sales_invoice_line (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  invoice_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES sales_invoice (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  line_no integer NOT NULL,
  order_line_id uuid,
  FOREIGN KEY (tenant_id, order_line_id) REFERENCES sales_order_line (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  delivery_line_id uuid,
  FOREIGN KEY (tenant_id, delivery_line_id) REFERENCES delivery_line (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  item_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  description text NOT NULL,
  hsn_code text,
  unit_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, unit_id) REFERENCES unit (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  unit_quantity numeric(18,3) NOT NULL CHECK (unit_quantity > 0),
  quantity numeric(18,3) NOT NULL CHECK (quantity > 0),
  price numeric(18,4) NOT NULL CHECK (price >= 0),
  discount numeric(7,4) NOT NULL DEFAULT 0 CHECK (discount >= 0 AND discount <= 100),
  amount numeric(18,2) NOT NULL CHECK (amount >= 0),
  charge numeric(18,2) NOT NULL DEFAULT 0 CHECK (charge >= 0),
  treatment text,
  gst_rate numeric(7,4) NOT NULL DEFAULT 0,
  cess_rate numeric(7,4) NOT NULL DEFAULT 0,
  cgst numeric(18,2) NOT NULL DEFAULT 0,
  sgst numeric(18,2) NOT NULL DEFAULT 0,
  igst numeric(18,2) NOT NULL DEFAULT 0,
  cess numeric(18,2) NOT NULL DEFAULT 0,
  cost numeric(18,2) NOT NULL
);
CREATE UNIQUE INDEX sales_invoice_line_tenant_id_id_key ON sales_invoice_line (tenant_id, id);
CREATE UNIQUE INDEX sales_invoice_line_tenant_id_invoice_id_line_no_key ON sales_invoice_line (tenant_id, invoice_id, line_no);
CREATE INDEX sales_invoice_line_order_line_idx ON sales_invoice_line (tenant_id, order_line_id);
CREATE INDEX sales_invoice_line_delivery_line_idx ON sales_invoice_line (tenant_id, delivery_line_id);
CREATE INDEX sales_invoice_line_item_idx ON sales_invoice_line (tenant_id, item_id);

CREATE TABLE sales_note (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('credit', 'debit')),
  reason text NOT NULL CHECK (reason IN ('return', 'price', 'discount', 'undercharged')),
  with_gst boolean NOT NULL,
  party_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, party_id) REFERENCES party (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  invoice_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES sales_invoice (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  warehouse_id uuid,
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouse (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  note_date date NOT NULL,
  notes text,
  goods_total numeric(18,2) NOT NULL CHECK (goods_total >= 0),
  cgst numeric(18,2) NOT NULL DEFAULT 0 CHECK (cgst >= 0),
  sgst numeric(18,2) NOT NULL DEFAULT 0 CHECK (sgst >= 0),
  igst numeric(18,2) NOT NULL DEFAULT 0 CHECK (igst >= 0),
  cess numeric(18,2) NOT NULL DEFAULT 0 CHECK (cess >= 0),
  round_off numeric(18,2) NOT NULL DEFAULT 0 CHECK (abs(round_off) < 1),
  total numeric(18,2) NOT NULL CHECK (total >= 0),
  is_cancelled boolean NOT NULL DEFAULT false,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  CONSTRAINT sales_note_adds_up CHECK (total = goods_total + cgst + sgst + igst + cess + round_off),
  CONSTRAINT sales_note_reason CHECK ((kind = 'debit') = (reason = 'undercharged'))
);
CREATE UNIQUE INDEX sales_note_tenant_id_id_key ON sales_note (tenant_id, id);
CREATE INDEX sales_note_invoice_idx ON sales_note (tenant_id, invoice_id);

CREATE TABLE sales_note_line (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  note_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, note_id) REFERENCES sales_note (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  line_no integer NOT NULL,
  invoice_line_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, invoice_line_id) REFERENCES sales_invoice_line (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  item_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  unit_id uuid,
  FOREIGN KEY (tenant_id, unit_id) REFERENCES unit (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  unit_quantity numeric(18,3) CHECK (unit_quantity > 0),
  quantity numeric(18,3) CHECK (quantity > 0),
  restock boolean NOT NULL DEFAULT false,
  amount numeric(18,2) NOT NULL CHECK (amount >= 0),
  cgst numeric(18,2) NOT NULL DEFAULT 0,
  sgst numeric(18,2) NOT NULL DEFAULT 0,
  igst numeric(18,2) NOT NULL DEFAULT 0,
  cess numeric(18,2) NOT NULL DEFAULT 0,
  cost numeric(18,2) NOT NULL DEFAULT 0,
  CONSTRAINT sales_note_line_restock CHECK (NOT restock OR quantity IS NOT NULL)
);
CREATE UNIQUE INDEX sales_note_line_tenant_id_id_key ON sales_note_line (tenant_id, id);
CREATE UNIQUE INDEX sales_note_line_tenant_id_note_id_line_no_key ON sales_note_line (tenant_id, note_id, line_no);
CREATE INDEX sales_note_line_invoice_line_idx ON sales_note_line (tenant_id, invoice_line_id);

CREATE TABLE share_link (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  document_type text NOT NULL CHECK (document_type IN ('sales_invoice', 'sales_note', 'sales_order')),
  document_id uuid NOT NULL,
  expires_at timestamptz(3) NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX share_link_tenant_id_id_key ON share_link (tenant_id, id);

CREATE TABLE tax_entry (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  source_type text NOT NULL CHECK (source_type IN ('sales_invoice', 'credit_note', 'debit_note')),
  source_id uuid NOT NULL,
  is_cancellation boolean NOT NULL DEFAULT false,
  entry_date date NOT NULL,
  party_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, party_id) REFERENCES party (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  party_name text NOT NULL,
  gstin text,
  party_treatment text NOT NULL,
  place_of_supply text,
  inter_state boolean NOT NULL,
  hsn_code text,
  unit_code text NOT NULL,
  quantity numeric(18,3) NOT NULL DEFAULT 0,
  treatment text NOT NULL,
  gst_rate numeric(7,4) NOT NULL,
  cess_rate numeric(7,4) NOT NULL,
  taxable numeric(18,2) NOT NULL,
  cgst numeric(18,2) NOT NULL,
  sgst numeric(18,2) NOT NULL,
  igst numeric(18,2) NOT NULL,
  cess numeric(18,2) NOT NULL,
  document_total numeric(18,2) NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX tax_entry_tenant_id_id_key ON tax_entry (tenant_id, id);
CREATE INDEX tax_entry_date_idx ON tax_entry (tenant_id, entry_date);
CREATE INDEX tax_entry_source_idx ON tax_entry (tenant_id, source_id);

CREATE TABLE gstr2b_line (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  supplier_gstin text NOT NULL,
  supplier_name text,
  document_kind text NOT NULL CHECK (document_kind IN ('invoice', 'credit_note')),
  document_number text NOT NULL,
  document_date date NOT NULL,
  taxable numeric(18,2) NOT NULL,
  cgst numeric(18,2) NOT NULL DEFAULT 0,
  sgst numeric(18,2) NOT NULL DEFAULT 0,
  igst numeric(18,2) NOT NULL DEFAULT 0,
  cess numeric(18,2) NOT NULL DEFAULT 0,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX gstr2b_line_tenant_id_id_key ON gstr2b_line (tenant_id, id);
CREATE UNIQUE INDEX gstr2b_line_once ON gstr2b_line (tenant_id, supplier_gstin, document_kind, upper(document_number), document_date);

CREATE TABLE input_document (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  source_type text NOT NULL CHECK (source_type IN ('supplier_bill', 'purchase_return')),
  source_id uuid NOT NULL,
  party_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, party_id) REFERENCES party (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  gstin text,
  document_number text,
  document_date date NOT NULL,
  taxable numeric(18,2) NOT NULL,
  cgst numeric(18,2) NOT NULL,
  sgst numeric(18,2) NOT NULL,
  igst numeric(18,2) NOT NULL,
  cess numeric(18,2) NOT NULL,
  reverse_charge boolean NOT NULL DEFAULT false,
  is_cancelled boolean NOT NULL DEFAULT false,
  line_id uuid,
  FOREIGN KEY (tenant_id, line_id) REFERENCES gstr2b_line (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  accepted_on date,
  accept_note text,
  journal_id uuid,
  FOREIGN KEY (tenant_id, journal_id) REFERENCES journal (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX input_document_tenant_id_id_key ON input_document (tenant_id, id);
CREATE UNIQUE INDEX input_document_tenant_id_source_id_key ON input_document (tenant_id, source_id);
CREATE UNIQUE INDEX input_document_line_key ON input_document (tenant_id, line_id) WHERE line_id IS NOT NULL;

CREATE TABLE gst_setoff (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  month date NOT NULL,
  journal_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, journal_id) REFERENCES journal (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  is_cancelled boolean NOT NULL DEFAULT false,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX gst_setoff_tenant_id_id_key ON gst_setoff (tenant_id, id);
CREATE UNIQUE INDEX gst_setoff_month_key ON gst_setoff (tenant_id, month) WHERE NOT is_cancelled;

CREATE TABLE tax_payment (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  payment_date date NOT NULL,
  money_account_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, money_account_id) REFERENCES account (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  reference text,
  gst numeric(18,2) NOT NULL DEFAULT 0 CHECK (gst >= 0),
  reverse_charge numeric(18,2) NOT NULL DEFAULT 0 CHECK (reverse_charge >= 0),
  tds numeric(18,2) NOT NULL DEFAULT 0 CHECK (tds >= 0),
  interest numeric(18,2) NOT NULL DEFAULT 0 CHECK (interest >= 0),
  is_cancelled boolean NOT NULL DEFAULT false,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX tax_payment_tenant_id_id_key ON tax_payment (tenant_id, id);

CREATE TABLE e_document (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('e_invoice', 'e_way_bill')),
  source_type text NOT NULL CHECK (source_type IN ('sales_invoice', 'sales_note')),
  source_id uuid NOT NULL,
  document_number text NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'accepted', 'refused', 'cancelling', 'cancelled')),
  event_id uuid,
  provider text,
  reference_number text,
  acknowledged_at timestamptz(3),
  valid_until timestamptz(3),
  qr_text text,
  problem text,
  cancel_reason text,
  is_test boolean NOT NULL DEFAULT false,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX e_document_tenant_id_id_key ON e_document (tenant_id, id);
CREATE UNIQUE INDEX e_document_once ON e_document (tenant_id, kind, source_id) WHERE status <> 'cancelled';

-- Isolation, grants and audit ---------------------------------------------------------

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['item_tax_rate', 'sales_setting', 'sales_order', 'sales_order_line', 'delivery',
    'delivery_line', 'sales_invoice', 'sales_invoice_line', 'sales_note', 'sales_note_line', 'share_link',
    'tax_entry', 'gstr2b_line', 'input_document', 'gst_setoff', 'tax_payment', 'e_document'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I
      USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO erp_app', t);
    -- Lines and tax entries are written once with their document, which is audited.
    IF t NOT LIKE '%\_line' AND t <> 'tax_entry' THEN
      EXECUTE format('CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON %I
        FOR EACH ROW EXECUTE FUNCTION write_audit_event(''tenant_id'')', t);
    END IF;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['sales_order', 'delivery', 'sales_invoice', 'sales_note', 'gst_setoff', 'tax_payment'] LOOP
    EXECUTE format('CREATE TRIGGER keep_document_state BEFORE UPDATE ON %I
      FOR EACH ROW EXECUTE FUNCTION keep_document_state()', t);
    EXECUTE format('GRANT UPDATE (is_cancelled) ON %I TO erp_app', t);
  END LOOP;
END
$$;
GRANT UPDATE (is_closed) ON sales_order TO erp_app;
GRANT UPDATE (treatment, gst_rate, cess_rate) ON item_tax_rate TO erp_app;
GRANT UPDATE (round_total, overdue_days, terms, bank_details, e_invoice, row_version) ON sales_setting TO erp_app;
GRANT UPDATE (is_cancelled, line_id, accepted_on, accept_note, journal_id) ON input_document TO erp_app;
GRANT UPDATE (status, payload, event_id, provider, reference_number, acknowledged_at, valid_until, qr_text, problem,
  cancel_reason, is_test) ON e_document TO erp_app;

-- A return never brings back more than was sold, whoever writes the line.
CREATE FUNCTION check_note_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  sold sales_invoice_line;
  returned numeric;
BEGIN
  SELECT * INTO sold FROM sales_invoice_line WHERE tenant_id = NEW.tenant_id AND id = NEW.invoice_line_id;
  -- Two notes for one invoice wait for each other.
  PERFORM 1 FROM sales_invoice WHERE tenant_id = NEW.tenant_id AND id = sold.invoice_id FOR UPDATE;
  SELECT coalesce(sum(l.quantity), 0) INTO returned FROM sales_note_line l
    JOIN sales_note n ON n.tenant_id = l.tenant_id AND n.id = l.note_id AND NOT n.is_cancelled
    WHERE l.tenant_id = NEW.tenant_id AND l.invoice_line_id = NEW.invoice_line_id;
  IF returned > sold.quantity THEN
    RAISE EXCEPTION 'RULE:quantity_left % returned of %', returned, sold.quantity;
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER check_note_line AFTER INSERT ON sales_note_line FOR EACH ROW EXECUTE FUNCTION check_note_line();

ALTER TABLE import_job DROP CONSTRAINT import_job_kind_check;
ALTER TABLE import_job ADD CONSTRAINT import_job_kind_check
  CHECK (kind IN ('customers', 'suppliers', 'items', 'customer_dues', 'supplier_dues', 'opening_stock', 'gstr2b'));

-- Existing companies ------------------------------------------------------------------

ALTER TABLE tenant NO FORCE ROW LEVEL SECURITY;
DO $$
DECLARE
  company uuid;
  nobody constant uuid := '00000000-0000-0000-0000-000000000000';
  every_right constant text[] := ARRAY['sales_orders.view', 'sales_orders.post', 'deliveries.view', 'deliveries.post',
    'deliveries.cancel', 'invoices.view', 'invoices.create', 'invoices.post', 'invoices.approve', 'invoices.cancel',
    'credit_notes.view', 'credit_notes.create', 'credit_notes.post', 'credit_notes.approve', 'gst.view', 'gst.manage'];
  read_only constant text[] := ARRAY['sales_orders.view', 'deliveries.view', 'invoices.view', 'credit_notes.view', 'gst.view'];
BEGIN
  FOR company IN SELECT id FROM tenant LOOP
    PERFORM set_config('app.tenant_id', company::text, true),
      set_config('app.user_id', nobody::text, true),
      set_config('app.request_id', 'migration:sales_and_tax', true);
    UPDATE role SET permissions = permissions || CASE code
      WHEN 'owner' THEN every_right
      WHEN 'manager' THEN array_remove(every_right, 'gst.manage')
      WHEN 'accountant' THEN read_only || ARRAY['invoices.create', 'invoices.post', 'invoices.cancel',
        'credit_notes.create', 'credit_notes.post', 'gst.manage']
      WHEN 'sales' THEN ARRAY['sales_orders.view', 'sales_orders.post', 'deliveries.view', 'invoices.view',
        'invoices.create', 'invoices.post', 'credit_notes.view', 'credit_notes.create']
      WHEN 'warehouse' THEN ARRAY['sales_orders.view', 'deliveries.view', 'deliveries.post', 'invoices.view']
      WHEN 'auditor' THEN read_only
      ELSE ARRAY[]::text[] END;
    INSERT INTO sales_setting (id, tenant_id, created_by) VALUES (gen_random_uuid(), company, nobody);
    INSERT INTO input_document (id, tenant_id, source_type, source_id, party_id, gstin, document_number, document_date,
        taxable, cgst, sgst, igst, cess, reverse_charge, is_cancelled, created_by)
      SELECT gen_random_uuid(), b.tenant_id, 'supplier_bill', b.id, b.party_id, p.gstin, b.supplier_number, b.bill_date,
        b.goods_total + b.charges, b.cgst, b.sgst, b.igst, b.cess, b.reverse_charge, b.is_cancelled, b.created_by
      FROM supplier_bill b JOIN party p ON p.tenant_id = b.tenant_id AND p.id = b.party_id
      WHERE b.tenant_id = company AND b.credit_allowed AND b.cgst + b.sgst + b.igst + b.cess > 0;
    INSERT INTO input_document (id, tenant_id, source_type, source_id, party_id, gstin, document_number, document_date,
        taxable, cgst, sgst, igst, cess, reverse_charge, is_cancelled, created_by)
      SELECT gen_random_uuid(), r.tenant_id, 'purchase_return', r.id, r.party_id, p.gstin, NULL, r.return_date,
        r.goods_total, r.cgst, r.sgst, r.igst, r.cess, b.reverse_charge, r.is_cancelled, r.created_by
      FROM purchase_return r JOIN supplier_bill b ON b.tenant_id = r.tenant_id AND b.id = r.bill_id
      JOIN party p ON p.tenant_id = r.tenant_id AND p.id = r.party_id
      WHERE r.tenant_id = company AND b.credit_allowed AND r.cgst + r.sgst + r.igst + r.cess > 0;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true), set_config('app.user_id', '', true);
END
$$;
ALTER TABLE tenant FORCE ROW LEVEL SECURITY;
