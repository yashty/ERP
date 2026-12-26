-- Plans and subscriptions. See docs/adr/0017-billing.md.

-- Loaded by an operator (npm run plans:load). The same for every company.
CREATE TABLE plan (
  code text PRIMARY KEY,
  name text NOT NULL,
  name_hi text NOT NULL,
  price_per_user numeric(18,2) NOT NULL CHECK (price_per_user >= 0),
  min_users integer NOT NULL CHECK (min_users > 0),
  max_users integer NOT NULL,
  features text[] NOT NULL,
  razorpay_plan_id text NOT NULL UNIQUE,
  is_active boolean NOT NULL,
  loaded_at timestamptz(3) NOT NULL DEFAULT now(),
  CONSTRAINT plan_users CHECK (min_users <= max_users)
);
ALTER TABLE plan ENABLE ROW LEVEL SECURITY;
ALTER TABLE plan FORCE ROW LEVEL SECURITY;
CREATE POLICY read_by_all ON plan FOR SELECT USING (true);
CREATE POLICY loaded_by_operator ON plan FOR ALL TO erp_owner USING (true) WITH CHECK (true);
GRANT SELECT ON plan TO erp_app;

CREATE TABLE subscription (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  trial_ends_at timestamptz(3) NOT NULL,
  paid_until timestamptz(3),
  plan_code text REFERENCES plan (code) ON DELETE RESTRICT ON UPDATE RESTRICT,
  users integer CHECK (users > 0),
  provider_id text UNIQUE,
  status text NOT NULL DEFAULT 'none' CHECK (status IN ('none', 'created', 'authenticated', 'active',
    'pending', 'halted', 'paused', 'cancelled', 'completed', 'expired')),
  pay_url text,
  ends_at_period_end boolean NOT NULL DEFAULT false,
  change_pending boolean NOT NULL DEFAULT false,
  row_version integer NOT NULL DEFAULT 1,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  CONSTRAINT subscription_chosen CHECK ((provider_id IS NULL) = (status = 'none')
    AND (provider_id IS NULL OR (plan_code IS NOT NULL AND users IS NOT NULL)))
);
CREATE UNIQUE INDEX subscription_tenant_id_id_key ON subscription (tenant_id, id);
CREATE UNIQUE INDEX subscription_tenant_id_key ON subscription (tenant_id);

-- What the payment provider told us, once for each event. Without it a repeated message would count twice.
CREATE TABLE billing_event (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  provider_event_id text NOT NULL,
  type text NOT NULL,
  provider_id text NOT NULL,
  payment_id text,
  amount numeric(18,2) CHECK (amount >= 0),
  occurred_at timestamptz(3) NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX billing_event_tenant_id_id_key ON billing_event (tenant_id, id);
CREATE UNIQUE INDEX billing_event_tenant_id_provider_event_id_key ON billing_event (tenant_id, provider_event_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['subscription', 'billing_event'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I
      USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO erp_app', t);
  END LOOP;
END
$$;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON subscription
  FOR EACH ROW EXECUTE FUNCTION write_audit_event('tenant_id');
GRANT UPDATE (paid_until, plan_code, users, provider_id, status, pay_url, ends_at_period_end, change_pending, row_version)
  ON subscription TO erp_app;

-- Companies that exist already start their trial today, and owners may see and pay the bill.
ALTER TABLE tenant NO FORCE ROW LEVEL SECURITY;
DO $$
DECLARE
  company uuid;
  nobody constant uuid := '00000000-0000-0000-0000-000000000000';
BEGIN
  FOR company IN SELECT id FROM tenant LOOP
    PERFORM set_config('app.tenant_id', company::text, true),
      set_config('app.user_id', nobody::text, true),
      set_config('app.request_id', 'migration:billing', true);
    INSERT INTO subscription (id, tenant_id, trial_ends_at, created_by)
      VALUES (gen_random_uuid(), company, now() + interval '14 days', nobody);
    UPDATE role SET permissions = permissions || ARRAY['billing.view', 'billing.manage'] WHERE code = 'owner';
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true), set_config('app.user_id', '', true);
END
$$;
ALTER TABLE tenant FORCE ROW LEVEL SECURITY;
