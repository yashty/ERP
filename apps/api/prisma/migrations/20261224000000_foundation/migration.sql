-- Phase 1: tenancy, membership, numbering, audit, outbox, idempotency.
-- Runs as erp_owner. erp_app and erp_dispatcher must already exist
-- (infra/postgres/roles.sql).

REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO erp_app, erp_dispatcher;

-- Who is asking ---------------------------------------------------------------
-- Set per transaction by withTenant()/withUser(). Unset or empty means NULL,
-- which matches no row.

CREATE FUNCTION app_tenant_id() RETURNS uuid LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;
CREATE FUNCTION app_user_id() RETURNS uuid LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;
CREATE FUNCTION app_login_subject() RETURNS text LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT nullif(current_setting('app.login_subject', true), '') $$;

-- Tables ----------------------------------------------------------------------

CREATE TABLE tenant (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (length(name) BETWEEN 2 AND 200),
  row_version integer NOT NULL DEFAULT 1,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);

CREATE TABLE app_user (
  id uuid PRIMARY KEY,
  keycloak_subject text NOT NULL,
  email text NOT NULL,
  email_verified boolean NOT NULL,
  name text NOT NULL,
  locale text NOT NULL DEFAULT 'en' CHECK (locale IN ('en', 'hi')),
  created_at timestamptz(3) NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX app_user_keycloak_subject_key ON app_user (keycloak_subject);

CREATE TABLE role (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  code text NOT NULL,
  permissions text[] NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX role_tenant_id_id_key ON role (tenant_id, id);
CREATE UNIQUE INDEX role_tenant_id_code_key ON role (tenant_id, code);

CREATE TABLE membership (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  user_id uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'removed')),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX membership_tenant_id_id_key ON membership (tenant_id, id);
CREATE UNIQUE INDEX membership_tenant_id_user_id_key ON membership (tenant_id, user_id);
CREATE INDEX membership_user_id_idx ON membership (user_id);

-- Foreign keys between tenant tables always include tenant_id. PostgreSQL's
-- foreign-key checks ignore row-level security.
CREATE TABLE membership_role (
  tenant_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  role_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, membership_id, role_id),
  FOREIGN KEY (tenant_id, membership_id) REFERENCES membership (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (tenant_id, role_id) REFERENCES role (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE invitation (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  email text NOT NULL,
  role_codes text[] NOT NULL CHECK (cardinality(role_codes) > 0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'cancelled')),
  expires_at timestamptz(3) NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX invitation_tenant_id_id_key ON invitation (tenant_id, id);
CREATE UNIQUE INDEX invitation_one_pending ON invitation (tenant_id, email) WHERE status = 'pending';

CREATE TABLE number_series (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  document_type text NOT NULL,
  prefix text NOT NULL CHECK (prefix ~ '^[A-Z][A-Z0-9-]*$'),
  pad_width integer NOT NULL CHECK (pad_width BETWEEN 1 AND 8),
  is_default boolean NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  row_version integer NOT NULL DEFAULT 1,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  -- prefix + "/26-27/" + digits must fit in 16 characters
  CONSTRAINT number_series_fits CHECK (length(prefix) + 7 + pad_width <= 16),
  CONSTRAINT number_series_default_is_active CHECK (is_active OR NOT is_default)
);
CREATE UNIQUE INDEX number_series_tenant_id_id_key ON number_series (tenant_id, id);
CREATE UNIQUE INDEX number_series_tenant_id_prefix_key ON number_series (tenant_id, prefix);
CREATE UNIQUE INDEX number_series_one_default ON number_series (tenant_id, document_type) WHERE is_default;

CREATE TABLE number_counter (
  tenant_id uuid NOT NULL,
  series_id uuid NOT NULL,
  financial_year integer NOT NULL,
  last_number bigint NOT NULL CHECK (last_number > 0),
  last_document_date date NOT NULL,
  PRIMARY KEY (tenant_id, series_id, financial_year),
  FOREIGN KEY (tenant_id, series_id) REFERENCES number_series (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

-- Every number ever issued, and the document that holds it.
CREATE TABLE document_number (
  tenant_id uuid NOT NULL,
  series_id uuid NOT NULL,
  financial_year integer NOT NULL,
  number bigint NOT NULL,
  formatted text NOT NULL CHECK (length(formatted) <= 16),
  document_type text NOT NULL,
  document_id uuid NOT NULL,
  issued_at timestamptz(3) NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, series_id, financial_year, number),
  FOREIGN KEY (tenant_id, series_id, financial_year) REFERENCES number_counter (tenant_id, series_id, financial_year) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX document_number_tenant_id_formatted_key ON document_number (tenant_id, formatted);
CREATE UNIQUE INDEX document_number_tenant_id_document_type_document_id_key ON document_number (tenant_id, document_type, document_id);

CREATE SEQUENCE audit_event_seq_seq;
CREATE TABLE audit_event (
  seq bigint NOT NULL DEFAULT nextval('audit_event_seq_seq'),
  occurred_at timestamptz(3) NOT NULL DEFAULT now(),
  tenant_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  support_grant_id uuid,
  request_id text,
  table_name text NOT NULL,
  row_id uuid,
  action text NOT NULL CHECK (action IN ('insert', 'update', 'delete')),
  before jsonb,
  after jsonb,
  PRIMARY KEY (seq, occurred_at)
) PARTITION BY RANGE (occurred_at);
ALTER SEQUENCE audit_event_seq_seq OWNED BY audit_event.seq;
CREATE INDEX audit_event_tenant_id_seq_idx ON audit_event (tenant_id, seq DESC);

-- Monthly partitions to March 2029. Later rows fall into the default partition, so
-- an insert never fails for want of one.
DO $$
DECLARE
  m date;
  part text;
BEGIN
  FOR m IN SELECT generate_series('2026-12-01'::date, '2029-03-01'::date, '1 month')::date LOOP
    part := 'audit_event_' || to_char(m, 'YYYYMM');
    EXECUTE format(
      'CREATE TABLE %I PARTITION OF audit_event FOR VALUES FROM (%L) TO (%L)',
      part, m::text || ' 00:00+00', (m + interval '1 month')::date::text || ' 00:00+00');
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', part);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', part);
  END LOOP;
END
$$;
CREATE TABLE audit_event_default PARTITION OF audit_event DEFAULT;
ALTER TABLE audit_event_default ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_event_default FORCE ROW LEVEL SECURITY;

CREATE TABLE outbox_event (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  type text NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  published_at timestamptz(3),
  completed_at timestamptz(3),
  failed_at timestamptz(3),
  last_error text
);
CREATE INDEX outbox_event_open_idx ON outbox_event (created_at) WHERE completed_at IS NULL AND failed_at IS NULL;

CREATE TABLE idempotency_key (
  tenant_id uuid NOT NULL,
  key text NOT NULL CHECK (length(key) BETWEEN 8 AND 100),
  request_hash text NOT NULL,
  status_code integer,
  response jsonb,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, key)
);

-- Row-level security ----------------------------------------------------------

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tenant', 'app_user', 'role', 'membership', 'membership_role',
    'invitation', 'number_series', 'number_counter', 'document_number', 'audit_event',
    'outbox_event', 'idempotency_key'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['role', 'membership', 'membership_role', 'invitation',
    'number_series', 'number_counter', 'document_number', 'audit_event', 'outbox_event',
    'idempotency_key'] LOOP
    EXECUTE format('CREATE POLICY tenant_isolation ON %I
      USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
  END LOOP;
END
$$;

CREATE POLICY tenant_isolation ON tenant
  USING (id = app_tenant_id()) WITH CHECK (id = app_tenant_id());

-- For the company switcher: people see their own memberships and those companies.
CREATE POLICY own_memberships ON membership FOR SELECT USING (user_id = app_user_id());
CREATE POLICY own_companies ON tenant FOR SELECT USING (EXISTS (
  SELECT 1 FROM membership m
  WHERE m.tenant_id = tenant.id AND m.user_id = app_user_id() AND m.status = 'active'));

CREATE POLICY own_user ON app_user
  USING (id = app_user_id() OR keycloak_subject = app_login_subject())
  WITH CHECK (id = app_user_id() OR keycloak_subject = app_login_subject());
CREATE POLICY colleagues ON app_user FOR SELECT USING (EXISTS (
  SELECT 1 FROM membership m
  WHERE m.user_id = app_user.id AND m.tenant_id = app_tenant_id()));

CREATE POLICY dispatcher ON outbox_event TO erp_dispatcher USING (true) WITH CHECK (true);

-- Grants: nothing is granted that the app does not need. No table may be
-- truncated, and append-only tables get neither UPDATE nor DELETE.

GRANT SELECT, INSERT, UPDATE ON tenant, app_user, membership, invitation, number_series,
  number_counter, idempotency_key TO erp_app;
GRANT SELECT, INSERT ON role, document_number, outbox_event TO erp_app;
GRANT UPDATE (completed_at, failed_at, last_error) ON outbox_event TO erp_app;
GRANT SELECT, INSERT, DELETE ON membership_role TO erp_app;
GRANT SELECT ON audit_event TO erp_app;
GRANT SELECT (id, tenant_id, created_at, published_at, completed_at, failed_at),
  UPDATE (published_at) ON outbox_event TO erp_dispatcher;

-- Audit -----------------------------------------------------------------------
-- Runs as the owner, so the app can cause audit rows but cannot write or forge one.

CREATE FUNCTION write_audit_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  old_row jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
  new_row jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
  row_data jsonb := coalesce(new_row, old_row);
BEGIN
  IF old_row IS NOT DISTINCT FROM new_row THEN
    RETURN NULL;
  END IF;
  IF app_user_id() IS NULL THEN
    RAISE EXCEPTION 'A change to % needs a signed-in actor', TG_TABLE_NAME;
  END IF;
  INSERT INTO audit_event
    (tenant_id, actor_id, support_grant_id, request_id, table_name, row_id, action, before, after)
  VALUES (
    (row_data ->> TG_ARGV[0])::uuid,
    app_user_id(),
    nullif(current_setting('app.support_grant_id', true), '')::uuid,
    nullif(current_setting('app.request_id', true), ''),
    TG_TABLE_NAME,
    (row_data ->> 'id')::uuid,
    lower(TG_OP),
    old_row,
    new_row);
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION write_audit_event() FROM PUBLIC;

CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON tenant
  FOR EACH ROW EXECUTE FUNCTION write_audit_event('id');
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['role', 'membership', 'membership_role', 'invitation', 'number_series'] LOOP
    EXECUTE format('CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON %I
      FOR EACH ROW EXECUTE FUNCTION write_audit_event(''tenant_id'')', t);
  END LOOP;
END
$$;

-- A series that has issued numbers keeps its format, or old numbers could repeat.
CREATE FUNCTION protect_used_series() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.prefix, NEW.pad_width, NEW.document_type)
      IS DISTINCT FROM (OLD.prefix, OLD.pad_width, OLD.document_type)
    AND EXISTS (SELECT 1 FROM number_counter c
      WHERE c.tenant_id = OLD.tenant_id AND c.series_id = OLD.id) THEN
    RAISE EXCEPTION 'Series % has issued numbers and cannot change format', OLD.prefix;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER protect_used_series BEFORE UPDATE ON number_series
  FOR EACH ROW EXECUTE FUNCTION protect_used_series();
