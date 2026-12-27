-- Files kept with a document, such as the supplier's own bill. Who added or removed one is in the history; the
-- bytes are in a table of their own, so that the history does not hold a second copy of them.
CREATE TABLE document_file (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  record_type text NOT NULL,
  record_id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  content_type text NOT NULL,
  size integer NOT NULL CHECK (size > 0),
  removed_at timestamptz(3),
  removed_by uuid,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX document_file_tenant_id_id_key ON document_file (tenant_id, id);
CREATE INDEX document_file_record_idx ON document_file (tenant_id, record_type, record_id);

CREATE TABLE document_file_content (
  file_id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (tenant_id, file_id) REFERENCES document_file (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  data bytea NOT NULL
);
ALTER TABLE document_file_content ALTER COLUMN data SET STORAGE EXTERNAL;
CREATE UNIQUE INDEX document_file_content_tenant_id_file_id_key ON document_file_content (tenant_id, file_id);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['document_file', 'document_file_content'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I
      USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO erp_app', t);
  END LOOP;
END
$$;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON document_file
  FOR EACH ROW EXECUTE FUNCTION write_audit_event('tenant_id');
GRANT UPDATE (removed_at, removed_by) ON document_file TO erp_app;
GRANT DELETE ON document_file_content TO erp_app;
