-- Sign-in moves from Keycloak into the app (docs/adr/0011). An account now exists only
-- after its email address is confirmed, so the address identifies the person. Accounts made
-- through Keycloak keep their data and set a password with "Forgot password".

DROP POLICY own_user ON app_user;
DROP FUNCTION app_login_subject();
ALTER TABLE app_user DROP COLUMN keycloak_subject, DROP COLUMN email_verified;
ALTER TABLE app_user ADD CONSTRAINT app_user_email_lower CHECK (email = lower(email));
CREATE UNIQUE INDEX app_user_email_key ON app_user (email);

CREATE FUNCTION app_login_email() RETURNS text LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT nullif(current_setting('app.login_email', true), '') $$;
CREATE POLICY own_user ON app_user
  USING (id = app_user_id() OR email = app_login_email())
  WITH CHECK (id = app_user_id() OR email = app_login_email());

-- Kept apart from app_user, because colleagues may read that table.
CREATE TABLE user_credential (
  user_id uuid PRIMARY KEY REFERENCES app_user (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  password_hash text NOT NULL,
  updated_at timestamptz(3) NOT NULL DEFAULT now()
);
ALTER TABLE user_credential ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_credential FORCE ROW LEVEL SECURITY;
CREATE POLICY own_credential ON user_credential
  USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT, INSERT, UPDATE ON user_credential TO erp_app;
