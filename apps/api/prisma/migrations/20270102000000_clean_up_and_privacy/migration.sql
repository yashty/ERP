-- Daily clean-up, consent and deleting an account. See docs/adr/0019-operations-and-privacy.md.

-- Which privacy notice a person agreed to, and when.
ALTER TABLE app_user ADD COLUMN privacy_version text, ADD COLUMN privacy_at timestamptz(3),
  ADD COLUMN deleted_at timestamptz(3),
  ADD CONSTRAINT app_user_privacy CHECK ((privacy_version IS NULL) = (privacy_at IS NULL));

-- Plumbing that is of no use after a while. Everything else stays: see docs/privacy.md.
GRANT DELETE ON idempotency_key, outbox_event, notification, user_credential TO erp_app;
CREATE INDEX idempotency_key_created_at_idx ON idempotency_key (tenant_id, created_at);
CREATE INDEX outbox_event_tenant_created_at_idx ON outbox_event (tenant_id, created_at);

-- To start one daily job for each company. Only the ids.
CREATE POLICY dispatcher ON tenant FOR SELECT TO erp_dispatcher USING (true);
GRANT SELECT (id) ON tenant TO erp_dispatcher;
