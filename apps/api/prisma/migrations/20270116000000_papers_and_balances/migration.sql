-- Credits from suppliers without goods, returns without an invoice, and self-invoices.
-- See docs/adr/0036-credits-returns-and-self-invoices.md.

-- A supplier takes money off without goods going back ------------------------------------------

CREATE TABLE supplier_credit (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  party_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, party_id) REFERENCES party (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  -- Empty: for purchases in general, as with a yearly discount.
  bill_id uuid,
  FOREIGN KEY (tenant_id, bill_id) REFERENCES supplier_bill (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  gst_registration_id uuid,
  FOREIGN KEY (tenant_id, gst_registration_id) REFERENCES gst_registration (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  reason text NOT NULL CHECK (reason IN ('price', 'discount', 'scheme')),
  credit_date date NOT NULL,
  -- The supplier's credit note, once it has come.
  supplier_number text,
  supplier_date date,
  notes text,
  goods_total numeric(18,2) NOT NULL CHECK (goods_total > 0),
  cgst numeric(18,2) NOT NULL DEFAULT 0 CHECK (cgst >= 0),
  sgst numeric(18,2) NOT NULL DEFAULT 0 CHECK (sgst >= 0),
  igst numeric(18,2) NOT NULL DEFAULT 0 CHECK (igst >= 0),
  cess numeric(18,2) NOT NULL DEFAULT 0 CHECK (cess >= 0),
  -- Whether the GST above was taken as credit before, and so goes back.
  credit_allowed boolean NOT NULL,
  total numeric(18,2) NOT NULL,
  is_cancelled boolean NOT NULL DEFAULT false,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  CONSTRAINT supplier_credit_adds_up CHECK (total = goods_total + cgst + sgst + igst + cess),
  CONSTRAINT supplier_credit_price CHECK (reason <> 'price' OR bill_id IS NOT NULL),
  -- GST changes only on the supplier's own credit note.
  CONSTRAINT supplier_credit_gst CHECK (total = goods_total OR (supplier_number IS NOT NULL AND supplier_date IS NOT NULL)),
  CONSTRAINT supplier_credit_paper CHECK ((supplier_number IS NULL) = (supplier_date IS NULL))
);
CREATE UNIQUE INDEX supplier_credit_tenant_id_id_key ON supplier_credit (tenant_id, id);
CREATE INDEX supplier_credit_bill_idx ON supplier_credit (tenant_id, bill_id);
CREATE INDEX supplier_credit_date_idx ON supplier_credit (tenant_id, credit_date);
-- The same credit note is not entered twice.
CREATE UNIQUE INDEX supplier_credit_once ON supplier_credit (tenant_id, party_id, upper(supplier_number), supplier_date) WHERE NOT is_cancelled;

CREATE TABLE supplier_credit_line (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  credit_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, credit_id) REFERENCES supplier_credit (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  line_no integer NOT NULL,
  bill_line_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, bill_line_id) REFERENCES supplier_bill_line (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  amount numeric(18,2) NOT NULL CHECK (amount > 0)
);
CREATE UNIQUE INDEX supplier_credit_line_tenant_id_id_key ON supplier_credit_line (tenant_id, id);
CREATE UNIQUE INDEX supplier_credit_line_tenant_id_credit_id_line_no_key ON supplier_credit_line (tenant_id, credit_id, line_no);
CREATE INDEX supplier_credit_line_bill_line_idx ON supplier_credit_line (tenant_id, bill_line_id);

ALTER TABLE input_document
  DROP CONSTRAINT input_document_source_type_check,
  ADD CONSTRAINT input_document_source_type_check
    CHECK (source_type IN ('supplier_bill', 'purchase_return', 'stock_transfer', 'supplier_credit'));

-- The buyer's own invoice for a purchase under reverse charge ------------------------------------

CREATE TABLE self_invoice (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  bill_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, bill_id) REFERENCES supplier_bill (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  party_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, party_id) REFERENCES party (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  gst_registration_id uuid,
  FOREIGN KEY (tenant_id, gst_registration_id) REFERENCES gst_registration (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  invoice_date date NOT NULL,
  rule_set text NOT NULL,
  -- Names and addresses as they were on the day.
  supplier jsonb NOT NULL,
  recipient jsonb NOT NULL,
  place_of_supply text NOT NULL,
  inter_state boolean NOT NULL,
  taxable numeric(18,2) NOT NULL CHECK (taxable > 0),
  cgst numeric(18,2) NOT NULL DEFAULT 0 CHECK (cgst >= 0),
  sgst numeric(18,2) NOT NULL DEFAULT 0 CHECK (sgst >= 0),
  igst numeric(18,2) NOT NULL DEFAULT 0 CHECK (igst >= 0),
  cess numeric(18,2) NOT NULL DEFAULT 0 CHECK (cess >= 0),
  is_cancelled boolean NOT NULL DEFAULT false,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX self_invoice_tenant_id_id_key ON self_invoice (tenant_id, id);
CREATE UNIQUE INDEX self_invoice_one_for_bill ON self_invoice (tenant_id, bill_id) WHERE NOT is_cancelled;

CREATE TABLE self_invoice_line (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  self_invoice_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, self_invoice_id) REFERENCES self_invoice (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  line_no integer NOT NULL,
  bill_line_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, bill_line_id) REFERENCES supplier_bill_line (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  description text NOT NULL,
  hsn_code text NOT NULL,
  unit_code text,
  quantity numeric(18,3),
  taxable numeric(18,2) NOT NULL CHECK (taxable >= 0),
  gst_rate numeric(7,4) NOT NULL,
  cess_rate numeric(7,4) NOT NULL DEFAULT 0,
  cgst numeric(18,2) NOT NULL DEFAULT 0,
  sgst numeric(18,2) NOT NULL DEFAULT 0,
  igst numeric(18,2) NOT NULL DEFAULT 0,
  cess numeric(18,2) NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX self_invoice_line_tenant_id_id_key ON self_invoice_line (tenant_id, id);
CREATE UNIQUE INDEX self_invoice_line_tenant_id_self_invoice_id_line_no_key ON self_invoice_line (tenant_id, self_invoice_id, line_no);

-- Isolation, grants and audit -------------------------------------------------------------------

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['supplier_credit', 'supplier_credit_line', 'self_invoice', 'self_invoice_line'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I
      USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO erp_app', t);
    IF t NOT LIKE '%\_line' THEN
      EXECUTE format('CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON %I
        FOR EACH ROW EXECUTE FUNCTION write_audit_event(''tenant_id'')', t);
      EXECUTE format('CREATE TRIGGER keep_document_state BEFORE UPDATE ON %I
        FOR EACH ROW EXECUTE FUNCTION keep_document_state()', t);
      EXECUTE format('GRANT UPDATE (is_cancelled) ON %I TO erp_app', t);
    END IF;
  END LOOP;
END
$$;

-- A bill stays while something was made from it, whoever cancels it.
CREATE FUNCTION keep_credited_bill() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.is_cancelled AND NOT OLD.is_cancelled AND (
    EXISTS (SELECT 1 FROM supplier_credit WHERE tenant_id = NEW.tenant_id AND bill_id = NEW.id AND NOT is_cancelled)
    OR EXISTS (SELECT 1 FROM self_invoice WHERE tenant_id = NEW.tenant_id AND bill_id = NEW.id AND NOT is_cancelled)
  ) THEN
    RAISE EXCEPTION 'RULE:has_later_documents a credit or a self-invoice was made for this bill';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER keep_credited_bill BEFORE UPDATE ON supplier_bill FOR EACH ROW EXECUTE FUNCTION keep_credited_bill();

-- Goods that come back without one of our invoices ------------------------------------------------

ALTER TABLE sales_note
  ALTER COLUMN invoice_id DROP NOT NULL,
  -- What the note otherwise takes from its invoice.
  ADD COLUMN gst_registration_id uuid,
  ADD CONSTRAINT sales_note_gst_registration_fkey FOREIGN KEY (tenant_id, gst_registration_id)
    REFERENCES gst_registration (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD COLUMN old_invoice_number text,
  ADD COLUMN old_invoice_date date,
  ADD COLUMN rule_set text,
  ADD COLUMN seller jsonb,
  ADD COLUMN bill_to jsonb,
  ADD COLUMN place_of_supply text,
  ADD COLUMN inter_state boolean,
  ADD CONSTRAINT sales_note_without_invoice CHECK (CASE WHEN invoice_id IS NOT NULL
    THEN seller IS NULL AND bill_to IS NULL AND old_invoice_number IS NULL AND old_invoice_date IS NULL
    ELSE kind = 'credit' AND reason = 'return' AND seller IS NOT NULL AND bill_to IS NOT NULL
      AND (NOT with_gst OR (old_invoice_number IS NOT NULL AND old_invoice_date IS NOT NULL AND rule_set IS NOT NULL
        AND place_of_supply IS NOT NULL AND inter_state IS NOT NULL)) END);
ALTER TABLE sales_note_line
  ALTER COLUMN invoice_line_id DROP NOT NULL,
  ADD COLUMN description text,
  ADD COLUMN hsn_code text,
  ADD COLUMN price numeric(18,4),
  ADD COLUMN treatment text,
  ADD COLUMN gst_rate numeric(7,4),
  ADD COLUMN cess_rate numeric(7,4),
  ADD CONSTRAINT sales_note_line_source CHECK (invoice_line_id IS NOT NULL
    OR (description IS NOT NULL AND quantity IS NOT NULL AND price IS NOT NULL
      AND gst_rate IS NOT NULL AND cess_rate IS NOT NULL));

DROP TRIGGER check_note_line ON sales_note_line;
CREATE TRIGGER check_note_line AFTER INSERT ON sales_note_line
  FOR EACH ROW WHEN (NEW.invoice_line_id IS NOT NULL) EXECUTE FUNCTION check_note_line();

-- Papers that go to suppliers and customers ---------------------------------------------------------

ALTER TABLE share_link
  DROP CONSTRAINT share_link_document_type_check,
  ADD CONSTRAINT share_link_document_type_check CHECK (document_type IN ('sales_invoice', 'sales_note', 'sales_order',
    'customer_statement', 'purchase_order', 'purchase_return', 'supplier_credit', 'money_voucher'));
