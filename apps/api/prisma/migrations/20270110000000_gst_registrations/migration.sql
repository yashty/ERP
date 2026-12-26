-- Several GSTINs in one company (docs/adr/0028-several-gstins.md).
-- Each warehouse belongs to one registration, and a document takes the one of its warehouse.
-- In every table below an empty gst_registration_id means the main registration, so older rows stay as they are.

ALTER TABLE gst_registration
  -- Every registration there is now is the main one, and so is any that the previous release still adds.
  ADD COLUMN is_main boolean NOT NULL DEFAULT true,
  ADD COLUMN line1 text,
  ADD COLUMN line2 text,
  ADD COLUMN city text,
  ADD COLUMN state_code text,
  ADD COLUMN pincode text,
  ADD COLUMN is_active boolean NOT NULL DEFAULT true;
DROP INDEX gst_registration_tenant_id_key;
CREATE UNIQUE INDEX gst_registration_one_main ON gst_registration (tenant_id) WHERE is_main;
CREATE UNIQUE INDEX gst_registration_gstin_key ON gst_registration (tenant_id, gstin) WHERE gstin IS NOT NULL;
-- The address of the main one is the address of the company.
ALTER TABLE gst_registration ADD CONSTRAINT gst_registration_other
  CHECK (CASE WHEN is_main THEN is_active AND state_code IS NULL ELSE scheme = 'regular' AND state_code = left(gstin, 2) END);

-- A warehouse that was used stays with its GSTIN: what was posted there is in that GSTIN's returns.
CREATE FUNCTION keep_warehouse_registration() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.gst_registration_id IS NOT NULL AND NEW.gst_registration_id IS DISTINCT FROM OLD.gst_registration_id AND (
    EXISTS (SELECT 1 FROM stock_movement WHERE tenant_id = OLD.tenant_id AND warehouse_id = OLD.id)
    OR EXISTS (SELECT 1 FROM sales_invoice WHERE tenant_id = OLD.tenant_id AND warehouse_id = OLD.id)
    OR EXISTS (SELECT 1 FROM supplier_bill WHERE tenant_id = OLD.tenant_id AND warehouse_id = OLD.id)
  ) THEN
    RAISE EXCEPTION 'RULE:warehouse_in_use this warehouse was used, so its GSTIN is fixed';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER keep_registration BEFORE UPDATE OF gst_registration_id ON warehouse
  FOR EACH ROW EXECUTE FUNCTION keep_warehouse_registration();

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['number_series', 'journal_line', 'tax_entry', 'input_document', 'gstr2b_line',
    'gst_setoff', 'tax_payment', 'supplier_bill', 'import_job'] LOOP
    EXECUTE format('ALTER TABLE %I ADD COLUMN gst_registration_id uuid', t);
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (tenant_id, gst_registration_id)
      REFERENCES gst_registration (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT', t, t || '_gst_registration_fkey');
  END LOOP;
END
$$;

CREATE INDEX journal_line_gst_registration_idx ON journal_line (tenant_id, gst_registration_id) WHERE gst_registration_id IS NOT NULL;

DROP INDEX number_series_one_default;
CREATE UNIQUE INDEX number_series_one_default
  ON number_series (tenant_id, document_type, coalesce(gst_registration_id, '00000000-0000-0000-0000-000000000000')) WHERE is_default;
DROP INDEX gst_setoff_month_key;
CREATE UNIQUE INDEX gst_setoff_month_key
  ON gst_setoff (tenant_id, coalesce(gst_registration_id, '00000000-0000-0000-0000-000000000000'), month) WHERE NOT is_cancelled;

-- Goods sent to a warehouse of another GSTIN: a supply with its own tax invoice.
ALTER TABLE stock_transfer
  ADD COLUMN rule_set text,
  ADD COLUMN seller jsonb,
  ADD COLUMN bill_to jsonb,
  ADD COLUMN place_of_supply text,
  ADD COLUMN goods_total numeric(18,2),
  ADD COLUMN cgst numeric(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN sgst numeric(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN igst numeric(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN cess numeric(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN total numeric(18,2),
  ADD CONSTRAINT stock_transfer_supply CHECK ((rule_set IS NULL) = (seller IS NULL) AND (rule_set IS NULL) = (bill_to IS NULL)
    AND (rule_set IS NULL) = (goods_total IS NULL) AND (rule_set IS NULL) = (total IS NULL)
    AND (rule_set IS NULL OR total = goods_total + cgst + sgst + igst + cess));
ALTER TABLE stock_transfer_line
  ADD COLUMN hsn_code text,
  ADD COLUMN price numeric(18,4),
  ADD COLUMN amount numeric(18,2),
  ADD COLUMN treatment text,
  ADD COLUMN gst_rate numeric(7,4) NOT NULL DEFAULT 0,
  ADD COLUMN cess_rate numeric(7,4) NOT NULL DEFAULT 0,
  ADD COLUMN cgst numeric(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN sgst numeric(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN igst numeric(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN cess numeric(18,2) NOT NULL DEFAULT 0;

ALTER TABLE tax_entry
  ALTER COLUMN party_id DROP NOT NULL,
  DROP CONSTRAINT tax_entry_source_type_check,
  ADD CONSTRAINT tax_entry_source_type_check CHECK (source_type IN ('sales_invoice', 'credit_note', 'debit_note', 'stock_transfer')),
  ADD CONSTRAINT tax_entry_party CHECK ((party_id IS NULL) = (source_type = 'stock_transfer'));
ALTER TABLE input_document
  ALTER COLUMN party_id DROP NOT NULL,
  DROP CONSTRAINT input_document_source_type_check,
  ADD CONSTRAINT input_document_source_type_check CHECK (source_type IN ('supplier_bill', 'purchase_return', 'stock_transfer')),
  ADD CONSTRAINT input_document_party CHECK ((party_id IS NULL) = (source_type = 'stock_transfer'));
ALTER TABLE e_document
  DROP CONSTRAINT e_document_source_type_check,
  ADD CONSTRAINT e_document_source_type_check CHECK (source_type IN ('sales_invoice', 'sales_note', 'stock_transfer'));
