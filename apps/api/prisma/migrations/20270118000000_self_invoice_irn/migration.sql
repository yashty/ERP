-- The number that the e-invoice portal gave to a self-invoice, typed in by the company.
ALTER TABLE self_invoice
  ADD COLUMN irn text CHECK (irn ~ '^[0-9a-f]{64}$'),
  ADD COLUMN irn_date date,
  ADD CONSTRAINT self_invoice_irn_with_date CHECK ((irn IS NULL) = (irn_date IS NULL));
CREATE UNIQUE INDEX self_invoice_tenant_id_irn_key ON self_invoice (tenant_id, irn) WHERE irn IS NOT NULL;
GRANT UPDATE (irn, irn_date) ON self_invoice TO erp_app;
