-- Who sold it, and on which route. See docs/adr/0022-salespeople-and-routes.md.

CREATE TABLE route (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  name text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  row_version integer NOT NULL DEFAULT 1,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX route_tenant_id_id_key ON route (tenant_id, id);

CREATE TABLE salesperson (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  name text NOT NULL,
  phone text,
  -- Their own login, if they have one.
  user_id uuid,
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  -- Percent of what they sold before GST.
  commission numeric(7,4) NOT NULL DEFAULT 0 CHECK (commission >= 0 AND commission <= 100),
  is_active boolean NOT NULL DEFAULT true,
  row_version integer NOT NULL DEFAULT 1,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX salesperson_tenant_id_id_key ON salesperson (tenant_id, id);
CREATE UNIQUE INDEX salesperson_tenant_id_user_id_key ON salesperson (tenant_id, user_id);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['route', 'salesperson'] LOOP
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
GRANT UPDATE (name, is_active, row_version) ON route TO erp_app;
GRANT UPDATE (name, phone, user_id, commission, is_active, row_version) ON salesperson TO erp_app;

ALTER TABLE party ADD COLUMN salesperson_id uuid, ADD COLUMN route_id uuid,
  ADD FOREIGN KEY (tenant_id, salesperson_id) REFERENCES salesperson (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD FOREIGN KEY (tenant_id, route_id) REFERENCES route (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX party_salesperson_idx ON party (tenant_id, salesperson_id);

-- Kept on the document, so moving a customer to someone else changes nothing that was sold before.
ALTER TABLE sales_order ADD COLUMN salesperson_id uuid,
  ADD FOREIGN KEY (tenant_id, salesperson_id) REFERENCES salesperson (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE sales_invoice ADD COLUMN salesperson_id uuid,
  ADD FOREIGN KEY (tenant_id, salesperson_id) REFERENCES salesperson (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE tenant NO FORCE ROW LEVEL SECURITY;
DO $$
DECLARE
  company uuid;
  nobody constant uuid := '00000000-0000-0000-0000-000000000000';
BEGIN
  FOR company IN SELECT id FROM tenant LOOP
    PERFORM set_config('app.tenant_id', company::text, true),
      set_config('app.user_id', nobody::text, true),
      set_config('app.request_id', 'migration:salespeople_and_routes', true);
    UPDATE role SET permissions = permissions || ARRAY['salespeople.manage'] WHERE code IN ('owner', 'manager');
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true), set_config('app.user_id', '', true);
END
$$;
ALTER TABLE tenant FORCE ROW LEVEL SECURITY;
