-- Orders taken by a salesperson on the phone, or by the customer through a link.
-- See docs/adr/0023-orders-from-the-shop.md.

-- `request`: a customer asked for goods. It has no number and keeps no stock until someone makes it an order.
ALTER TABLE sales_order DROP CONSTRAINT sales_order_kind_check,
  ADD CONSTRAINT sales_order_kind_check CHECK (kind IN ('quotation', 'order', 'request'));
CREATE INDEX sales_order_salesperson_idx ON sales_order (tenant_id, salesperson_id);

-- The link itself is computed from the id and a secret of the server, so it cannot be read here.
CREATE TABLE order_link (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  party_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, party_id) REFERENCES party (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  revoked_at timestamptz(3),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX order_link_tenant_id_id_key ON order_link (tenant_id, id);
CREATE UNIQUE INDEX order_link_one_active ON order_link (tenant_id, party_id) WHERE revoked_at IS NULL;

ALTER TABLE order_link ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_link FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON order_link
  USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT ON order_link TO erp_app;
GRANT UPDATE (revoked_at) ON order_link TO erp_app;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON order_link
  FOR EACH ROW EXECUTE FUNCTION write_audit_event('tenant_id');

ALTER TABLE tenant NO FORCE ROW LEVEL SECURITY;
DO $$
DECLARE
  company uuid;
  nobody constant uuid := '00000000-0000-0000-0000-000000000000';
BEGIN
  FOR company IN SELECT id FROM tenant LOOP
    PERFORM set_config('app.tenant_id', company::text, true),
      set_config('app.user_id', nobody::text, true),
      set_config('app.request_id', 'migration:orders_from_the_shop', true);
    UPDATE role SET permissions = permissions || ARRAY['field.order'] WHERE code IN ('owner', 'manager', 'sales');
    INSERT INTO role (id, tenant_id, code, permissions) VALUES (gen_random_uuid(), company, 'field', ARRAY['field.order']);
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true), set_config('app.user_id', '', true);
END
$$;
ALTER TABLE tenant FORCE ROW LEVEL SECURITY;
