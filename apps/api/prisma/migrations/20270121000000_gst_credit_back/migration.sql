-- GST credit given back while a supplier is not paid, and claimed again once they are.
CREATE TABLE itc_reversal (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  input_document_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, input_document_id) REFERENCES input_document (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  gst_registration_id uuid,
  FOREIGN KEY (tenant_id, gst_registration_id) REFERENCES gst_registration (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  entry_date date NOT NULL,
  -- Above zero: given back. Below zero: claimed again.
  cgst numeric(18,2) NOT NULL DEFAULT 0,
  sgst numeric(18,2) NOT NULL DEFAULT 0,
  igst numeric(18,2) NOT NULL DEFAULT 0,
  cess numeric(18,2) NOT NULL DEFAULT 0,
  journal_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, journal_id) REFERENCES journal (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX itc_reversal_tenant_id_id_key ON itc_reversal (tenant_id, id);
CREATE INDEX itc_reversal_document_idx ON itc_reversal (tenant_id, input_document_id);
CREATE INDEX itc_reversal_date_idx ON itc_reversal (tenant_id, entry_date);
ALTER TABLE itc_reversal ENABLE ROW LEVEL SECURITY;
ALTER TABLE itc_reversal FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON itc_reversal USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT ON itc_reversal TO erp_app;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON itc_reversal
  FOR EACH ROW EXECUTE FUNCTION write_audit_event('tenant_id');
