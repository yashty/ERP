-- Reports, exports and first steps. See docs/adr/0016-reports-and-exports.md.

CREATE TABLE export_job (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('tally', 'full')),
  year integer CHECK (year BETWEEN 2000 AND 2100),
  event_id uuid,
  file_name text,
  size integer CHECK (size >= 0),
  finished_at timestamptz(3),
  expires_at timestamptz(3),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  CONSTRAINT export_job_year CHECK ((kind = 'tally') = (year IS NOT NULL))
);
CREATE UNIQUE INDEX export_job_tenant_id_id_key ON export_job (tenant_id, id);

-- Apart from the job, so that the audit log never holds a copy of the file.
CREATE TABLE export_file (
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  export_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, export_id) REFERENCES export_job (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  data bytea NOT NULL,
  PRIMARY KEY (tenant_id, export_id)
);
-- A zip file does not get smaller by compressing it again.
ALTER TABLE export_file ALTER COLUMN data SET STORAGE EXTERNAL;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['export_job', 'export_file'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I
      USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO erp_app', t);
  END LOOP;
END
$$;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON export_job
  FOR EACH ROW EXECUTE FUNCTION write_audit_event('tenant_id');
GRANT UPDATE (event_id, file_name, size, finished_at, expires_at) ON export_job TO erp_app;
GRANT DELETE ON export_file TO erp_app;

-- A customer's statement can be shared like an invoice. It also needs its dates.
ALTER TABLE share_link DROP CONSTRAINT share_link_document_type_check;
ALTER TABLE share_link
  ADD COLUMN from_date date,
  ADD COLUMN to_date date,
  ADD CONSTRAINT share_link_document_type_check
    CHECK (document_type IN ('sales_invoice', 'sales_note', 'sales_order', 'customer_statement')),
  ADD CONSTRAINT share_link_dates CHECK (
    (document_type = 'customer_statement') = (from_date IS NOT NULL) AND (from_date IS NULL) = (to_date IS NULL));

ALTER TABLE company_profile ADD COLUMN setup_hidden boolean NOT NULL DEFAULT false;
GRANT UPDATE (setup_hidden) ON company_profile TO erp_app;

-- Reports read documents by date.
CREATE INDEX sales_note_date_idx ON sales_note (tenant_id, note_date);

ALTER TABLE tenant NO FORCE ROW LEVEL SECURITY;
DO $$
DECLARE
  company uuid;
  nobody constant uuid := '00000000-0000-0000-0000-000000000000';
BEGIN
  FOR company IN SELECT id FROM tenant LOOP
    PERFORM set_config('app.tenant_id', company::text, true),
      set_config('app.user_id', nobody::text, true),
      set_config('app.request_id', 'migration:reports_and_exports', true);
    UPDATE role SET permissions = permissions || ARRAY['data.export_all'] WHERE code = 'owner';
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true), set_config('app.user_id', '', true);
END
$$;
ALTER TABLE tenant FORCE ROW LEVEL SECURITY;
