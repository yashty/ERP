-- Serial numbers: which piece came from whom, went to whom, and how long its warranty runs. They are written
-- against a document after it is saved, and posting does not wait for them. Stock is not changed by them.
ALTER TABLE item
  ADD COLUMN track_serial boolean NOT NULL DEFAULT false,
  ADD COLUMN warranty_months integer CHECK (warranty_months BETWEEN 1 AND 600);

CREATE TABLE serial_event (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  item_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  serial text NOT NULL CHECK (length(serial) BETWEEN 1 AND 60),
  -- The document says which way the piece went. `opening`: it was here before serials were recorded.
  record_type text NOT NULL CHECK (record_type IN
    ('opening', 'goods_receipt', 'supplier_bill', 'sales_invoice', 'delivery', 'sales_note', 'purchase_return')),
  record_id uuid CHECK ((record_type = 'opening') = (record_id IS NULL)),
  event_date date NOT NULL,
  -- When the document was made, to order pieces that moved twice on one day.
  happened_at timestamptz(3) NOT NULL,
  warranty_until date,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX serial_event_tenant_id_id_key ON serial_event (tenant_id, id);
CREATE INDEX serial_event_serial_idx ON serial_event (tenant_id, serial);
CREATE INDEX serial_event_item_idx ON serial_event (tenant_id, item_id, serial);
CREATE INDEX serial_event_record_idx ON serial_event (tenant_id, record_id) WHERE record_id IS NOT NULL;

ALTER TABLE serial_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE serial_event FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON serial_event
  USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
-- A typing mistake is put right by saving the document's numbers again. The audit history keeps both.
GRANT SELECT, INSERT, DELETE ON serial_event TO erp_app;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON serial_event
  FOR EACH ROW EXECUTE FUNCTION write_audit_event('tenant_id');
