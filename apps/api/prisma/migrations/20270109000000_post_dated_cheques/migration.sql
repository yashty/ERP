-- Cheques with a later date. See docs/adr/0027-post-dated-cheques.md.

CREATE TABLE post_dated_cheque (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  direction text NOT NULL CHECK (direction IN ('received', 'issued')),
  party_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, party_id) REFERENCES party (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  cheque_number text NOT NULL CHECK (cheque_number ~ '^\d{6}$'),
  cheque_date date NOT NULL,
  bank_name text,
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  -- Our own account, for cheques we gave.
  money_account_id uuid,
  FOREIGN KEY (tenant_id, money_account_id) REFERENCES account (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  notes text,
  -- The last receipt or payment made with it. If that was cancelled, the cheque bounced.
  voucher_id uuid,
  FOREIGN KEY (tenant_id, voucher_id) REFERENCES money_voucher (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  is_returned boolean NOT NULL DEFAULT false,
  return_reason text,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  CHECK ((direction = 'issued') = (money_account_id IS NOT NULL)),
  CHECK (is_returned = (return_reason IS NOT NULL))
);
CREATE UNIQUE INDEX post_dated_cheque_tenant_id_id_key ON post_dated_cheque (tenant_id, id);
CREATE INDEX post_dated_cheque_date_idx ON post_dated_cheque (tenant_id, direction, cheque_date);
CREATE INDEX post_dated_cheque_party_idx ON post_dated_cheque (tenant_id, party_id);
-- One voucher takes one cheque.
CREATE UNIQUE INDEX post_dated_cheque_voucher_key ON post_dated_cheque (tenant_id, voucher_id);

ALTER TABLE post_dated_cheque ENABLE ROW LEVEL SECURITY;
ALTER TABLE post_dated_cheque FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON post_dated_cheque
  USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT ON post_dated_cheque TO erp_app;
-- What the cheque says stays as it was entered.
GRANT UPDATE (voucher_id, is_returned, return_reason) ON post_dated_cheque TO erp_app;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON post_dated_cheque
  FOR EACH ROW EXECUTE FUNCTION write_audit_event('tenant_id');
