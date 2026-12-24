-- Two-step login, support access and the staff console. See docs/adr/0018-staff-and-support.md.
-- Needs the role erp_admin: run infra/postgres/roles.sql first.

CREATE TABLE user_second_step (
  user_id uuid PRIMARY KEY REFERENCES app_user (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  -- Encrypted with DATA_KEY.
  secret text NOT NULL,
  -- The last code used, so that none works twice.
  last_step bigint NOT NULL DEFAULT 0,
  recovery_hashes text[] NOT NULL DEFAULT '{}',
  confirmed_at timestamptz(3),
  created_at timestamptz(3) NOT NULL DEFAULT now()
);
ALTER TABLE user_second_step ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_second_step FORCE ROW LEVEL SECURITY;
CREATE POLICY own_second_step ON user_second_step
  USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON user_second_step TO erp_app;

-- An owner lets our support staff look, for a time.
CREATE TABLE support_access (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  reason text NOT NULL,
  expires_at timestamptz(3) NOT NULL,
  withdrawn_at timestamptz(3),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX support_access_tenant_id_id_key ON support_access (tenant_id, id);
-- Each time a staff member used it.
CREATE TABLE support_visit (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  access_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, access_id) REFERENCES support_access (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  staff_name text NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX support_visit_tenant_id_id_key ON support_visit (tenant_id, id);
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['support_access', 'support_visit'] LOOP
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
GRANT UPDATE (withdrawn_at) ON support_access TO erp_app;

-- Our own people. Added by an operator (npm run operator), never through the product.
CREATE TABLE platform_staff (
  id uuid PRIMARY KEY,
  email text NOT NULL UNIQUE,
  name text NOT NULL,
  password_hash text NOT NULL,
  secret text NOT NULL,
  last_step bigint NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz(3) NOT NULL DEFAULT now()
);
-- What staff did. Nobody can change or delete a line.
CREATE TABLE staff_action (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  staff_id uuid NOT NULL REFERENCES platform_staff (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  company_id uuid REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  action text NOT NULL,
  detail text NOT NULL DEFAULT '',
  created_at timestamptz(3) NOT NULL DEFAULT now()
);
ALTER TABLE platform_staff ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_staff FORCE ROW LEVEL SECURITY;
ALTER TABLE staff_action ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_action FORCE ROW LEVEL SECURITY;
CREATE POLICY added_by_operator ON platform_staff TO erp_owner USING (true) WITH CHECK (true);
CREATE POLICY staff_console ON platform_staff TO erp_admin USING (true) WITH CHECK (true);
CREATE POLICY staff_console ON staff_action TO erp_admin USING (true) WITH CHECK (true);
GRANT SELECT, UPDATE (last_step) ON platform_staff TO erp_admin;
GRANT SELECT, INSERT ON staff_action TO erp_admin;

-- The console sees that a company exists, what it pays and whether its jobs work. Nothing of its business.
GRANT USAGE ON SCHEMA public TO erp_admin;
CREATE POLICY staff_console ON tenant FOR SELECT TO erp_admin USING (true);
GRANT SELECT (id, name, created_at) ON tenant TO erp_admin;
CREATE POLICY staff_console ON membership FOR SELECT TO erp_admin USING (true);
GRANT SELECT (tenant_id, status) ON membership TO erp_admin;
GRANT SELECT ON plan TO erp_admin;
CREATE POLICY staff_console ON subscription TO erp_admin USING (true) WITH CHECK (true);
GRANT SELECT, UPDATE (trial_ends_at, row_version) ON subscription TO erp_admin;
CREATE POLICY staff_console ON billing_event FOR SELECT TO erp_admin USING (true);
GRANT SELECT ON billing_event TO erp_admin;
CREATE POLICY staff_console ON outbox_event TO erp_admin USING (true) WITH CHECK (true);
GRANT SELECT (id, tenant_id, type, created_at, published_at, completed_at, failed_at),
  UPDATE (published_at, failed_at) ON outbox_event TO erp_admin;
CREATE POLICY staff_console ON support_access FOR SELECT TO erp_admin USING (true);
GRANT SELECT (id, tenant_id, reason, expires_at, withdrawn_at, created_at) ON support_access TO erp_admin;

-- A company's audit log names the staff member. The app can read the name and nothing else.
CREATE FUNCTION staff_name(staff uuid) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public AS $$ SELECT name FROM platform_staff WHERE id = staff $$;
REVOKE ALL ON FUNCTION staff_name(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff_name(uuid) TO erp_app;

ALTER TABLE tenant NO FORCE ROW LEVEL SECURITY;
DO $$
DECLARE
  company uuid;
  nobody constant uuid := '00000000-0000-0000-0000-000000000000';
BEGIN
  FOR company IN SELECT id FROM tenant LOOP
    PERFORM set_config('app.tenant_id', company::text, true),
      set_config('app.user_id', nobody::text, true),
      set_config('app.request_id', 'migration:second_step_and_support', true);
    UPDATE role SET permissions = permissions || ARRAY['support.view', 'support.manage'] WHERE code = 'owner';
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true), set_config('app.user_id', '', true);
END
$$;
ALTER TABLE tenant FORCE ROW LEVEL SECURITY;
