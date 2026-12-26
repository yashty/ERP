-- Reminding customers of bills that are overdue. See docs/adr/0024-payment-reminders.md.

ALTER TABLE party ADD COLUMN reminders boolean NOT NULL DEFAULT true;

-- No row: the company never touched this, and nothing is sent by itself.
CREATE TABLE reminder_setting (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  is_enabled boolean NOT NULL DEFAULT false,
  by_email boolean NOT NULL DEFAULT true,
  by_whatsapp boolean NOT NULL DEFAULT false,
  after_days integer NOT NULL DEFAULT 3 CHECK (after_days BETWEEN 0 AND 365),
  every_days integer NOT NULL DEFAULT 7 CHECK (every_days BETWEEN 1 AND 365),
  minimum numeric(18,2) NOT NULL DEFAULT 0 CHECK (minimum >= 0),
  language text NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'hi')),
  row_version integer NOT NULL DEFAULT 1,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX reminder_setting_tenant_id_id_key ON reminder_setting (tenant_id, id);
CREATE UNIQUE INDEX reminder_setting_tenant_id_key ON reminder_setting (tenant_id);

-- One message to one customer.
CREATE TABLE payment_reminder (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  party_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, party_id) REFERENCES party (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  channel text NOT NULL CHECK (channel IN ('email', 'whatsapp')),
  -- The day in India.
  day date NOT NULL,
  sent_to text NOT NULL,
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  is_automatic boolean NOT NULL,
  state text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'sent', 'delivered', 'read', 'failed', 'skipped')),
  -- What the other side answered, as a code.
  error text,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX payment_reminder_tenant_id_id_key ON payment_reminder (tenant_id, id);
-- However often the daily job runs or a button is pressed.
CREATE UNIQUE INDEX payment_reminder_once_a_day ON payment_reminder (tenant_id, party_id, channel, day);
CREATE INDEX payment_reminder_day_idx ON payment_reminder (tenant_id, day);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['reminder_setting', 'payment_reminder'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I
      USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO erp_app', t);
  END LOOP;
END
$$;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON reminder_setting
  FOR EACH ROW EXECUTE FUNCTION write_audit_event('tenant_id');
GRANT UPDATE (is_enabled, by_email, by_whatsapp, after_days, every_days, minimum, language, row_version) ON reminder_setting TO erp_app;
GRANT UPDATE (amount, state, error) ON payment_reminder TO erp_app;

ALTER TABLE tenant NO FORCE ROW LEVEL SECURITY;
DO $$
DECLARE
  company uuid;
  nobody constant uuid := '00000000-0000-0000-0000-000000000000';
BEGIN
  FOR company IN SELECT id FROM tenant LOOP
    PERFORM set_config('app.tenant_id', company::text, true),
      set_config('app.user_id', nobody::text, true),
      set_config('app.request_id', 'migration:payment_reminders', true);
    UPDATE role SET permissions = permissions || ARRAY['reminders.manage'] WHERE code IN ('owner', 'manager', 'accountant');
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true), set_config('app.user_id', '', true);
END
$$;
ALTER TABLE tenant FORCE ROW LEVEL SECURITY;
