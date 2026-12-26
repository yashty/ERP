-- A trip: which van or transporter takes which invoices, and whether they arrived. It posts nothing.
CREATE TABLE dispatch (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  trip_date date NOT NULL,
  vehicle text CHECK (length(vehicle) BETWEEN 1 AND 20),
  driver text CHECK (length(driver) BETWEEN 1 AND 100),
  transporter text CHECK (length(transporter) BETWEEN 1 AND 100),
  lr_number text CHECK (length(lr_number) BETWEEN 1 AND 50),
  is_cancelled boolean NOT NULL DEFAULT false,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX dispatch_tenant_id_id_key ON dispatch (tenant_id, id);
CREATE INDEX dispatch_date_idx ON dispatch (tenant_id, trip_date);

CREATE TABLE dispatch_invoice (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  dispatch_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, dispatch_id) REFERENCES dispatch (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  invoice_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES sales_invoice (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  outcome text CHECK (outcome IN ('delivered', 'not_delivered')),
  outcome_date date,
  -- Who took the goods, or why nobody did.
  outcome_note text CHECK (length(outcome_note) BETWEEN 1 AND 200)
);
CREATE UNIQUE INDEX dispatch_invoice_tenant_id_id_key ON dispatch_invoice (tenant_id, id);
CREATE UNIQUE INDEX dispatch_invoice_once_key ON dispatch_invoice (tenant_id, dispatch_id, invoice_id);
CREATE INDEX dispatch_invoice_invoice_idx ON dispatch_invoice (tenant_id, invoice_id);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['dispatch', 'dispatch_invoice'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I
      USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO erp_app', t);
    EXECUTE format('CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON %I
      FOR EACH ROW EXECUTE FUNCTION write_audit_event(''tenant_id'')', t);
  END LOOP;
END
$$;
GRANT UPDATE (vehicle, driver, transporter, lr_number, is_cancelled) ON dispatch TO erp_app;
GRANT UPDATE (outcome, outcome_date, outcome_note) ON dispatch_invoice TO erp_app;
