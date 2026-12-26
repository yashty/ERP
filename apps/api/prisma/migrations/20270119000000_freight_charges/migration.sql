-- Freight billed later by someone else, moved from an expense into the cost of the goods it brought.
CREATE TABLE freight_charge (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  charge_date date NOT NULL,
  -- The expense line of the transporter's bill that the money comes from.
  source_line_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, source_line_id) REFERENCES supplier_bill_line (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  -- The goods: a receipt, or a bill that brought the goods itself.
  receipt_id uuid,
  FOREIGN KEY (tenant_id, receipt_id) REFERENCES goods_receipt (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  bill_id uuid,
  FOREIGN KEY (tenant_id, bill_id) REFERENCES supplier_bill (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  notes text,
  is_cancelled boolean NOT NULL DEFAULT false,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  CONSTRAINT freight_charge_one_target CHECK ((receipt_id IS NULL) <> (bill_id IS NULL))
);
CREATE UNIQUE INDEX freight_charge_tenant_id_id_key ON freight_charge (tenant_id, id);
CREATE INDEX freight_charge_source_idx ON freight_charge (tenant_id, source_line_id);
CREATE INDEX freight_charge_date_idx ON freight_charge (tenant_id, charge_date);

CREATE TABLE freight_charge_line (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  charge_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, charge_id) REFERENCES freight_charge (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  line_no integer NOT NULL,
  item_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  quantity numeric(18,3) NOT NULL CHECK (quantity > 0),
  amount numeric(18,2) NOT NULL CHECK (amount >= 0)
);
CREATE UNIQUE INDEX freight_charge_line_tenant_id_id_key ON freight_charge_line (tenant_id, id);
CREATE UNIQUE INDEX freight_charge_line_tenant_id_charge_id_line_no_key ON freight_charge_line (tenant_id, charge_id, line_no);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['freight_charge', 'freight_charge_line'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I
      USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO erp_app', t);
  END LOOP;
END
$$;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON freight_charge
  FOR EACH ROW EXECUTE FUNCTION write_audit_event('tenant_id');
CREATE TRIGGER keep_document_state BEFORE UPDATE ON freight_charge
  FOR EACH ROW EXECUTE FUNCTION keep_document_state();
GRANT UPDATE (is_cancelled) ON freight_charge TO erp_app;

-- A bill or receipt stays while freight hangs on it.
CREATE FUNCTION keep_bill_with_freight() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.is_cancelled AND NOT OLD.is_cancelled AND EXISTS (
    SELECT 1 FROM freight_charge f
    LEFT JOIN supplier_bill_line l ON l.tenant_id = f.tenant_id AND l.id = f.source_line_id
    WHERE f.tenant_id = NEW.tenant_id AND NOT f.is_cancelled AND (f.bill_id = NEW.id OR l.bill_id = NEW.id)
  ) THEN
    RAISE EXCEPTION 'RULE:has_later_documents freight was added to goods from this bill';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER keep_bill_with_freight BEFORE UPDATE ON supplier_bill FOR EACH ROW EXECUTE FUNCTION keep_bill_with_freight();
CREATE FUNCTION keep_receipt_with_freight() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.is_cancelled AND NOT OLD.is_cancelled AND EXISTS (
    SELECT 1 FROM freight_charge WHERE tenant_id = NEW.tenant_id AND receipt_id = NEW.id AND NOT is_cancelled
  ) THEN
    RAISE EXCEPTION 'RULE:has_later_documents freight was added to these goods';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER keep_receipt_with_freight BEFORE UPDATE ON goods_receipt FOR EACH ROW EXECUTE FUNCTION keep_receipt_with_freight();
