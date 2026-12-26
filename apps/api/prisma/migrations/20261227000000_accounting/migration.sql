-- Phase 3: approvals, notifications, and the general ledger.

ALTER TABLE role ADD COLUMN row_version integer NOT NULL DEFAULT 1;

CREATE TABLE approval_limit (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  trigger text NOT NULL,
  enabled boolean NOT NULL,
  threshold numeric(18,2) CHECK (threshold >= 0),
  row_version integer NOT NULL DEFAULT 1,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX approval_limit_tenant_id_id_key ON approval_limit (tenant_id, id);
CREATE UNIQUE INDEX approval_limit_tenant_id_trigger_key ON approval_limit (tenant_id, trigger);

CREATE TABLE approval_request (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  type text NOT NULL,
  payload jsonb NOT NULL,
  summary jsonb NOT NULL,
  reasons text[] NOT NULL,
  permission text NOT NULL,
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'approved', 'rejected', 'withdrawn')),
  decided_by uuid,
  decided_at timestamptz(3),
  note text,
  document_id uuid,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  CONSTRAINT approval_request_second_person CHECK (status NOT IN ('approved', 'rejected') OR decided_by <> created_by),
  CONSTRAINT approval_request_decided CHECK ((status = 'waiting') = (decided_by IS NULL))
);
CREATE UNIQUE INDEX approval_request_tenant_id_id_key ON approval_request (tenant_id, id);
CREATE INDEX approval_request_status_idx ON approval_request (tenant_id, status, created_at);

CREATE TABLE notification (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  user_id uuid NOT NULL,
  type text NOT NULL,
  data jsonb NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  read_at timestamptz(3)
);
CREATE UNIQUE INDEX notification_tenant_id_id_key ON notification (tenant_id, id);
CREATE INDEX notification_user_idx ON notification (tenant_id, user_id, created_at);

CREATE TABLE account (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  name text NOT NULL,
  category text NOT NULL CHECK (category IN ('fixed_asset', 'current_asset', 'cash_bank', 'current_liability', 'loan', 'capital', 'sales', 'other_income', 'cost_of_sales', 'direct_expense', 'indirect_expense')),
  money_kind text CHECK (money_kind IN ('cash', 'bank')),
  is_control boolean NOT NULL DEFAULT false,
  needs_party boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  row_version integer NOT NULL DEFAULT 1,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  CONSTRAINT account_money_kind CHECK ((money_kind IS NOT NULL) = (category = 'cash_bank'))
);
CREATE UNIQUE INDEX account_tenant_id_id_key ON account (tenant_id, id);
CREATE UNIQUE INDEX account_name_key ON account (tenant_id, lower(name));

CREATE TABLE account_role (
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  role text NOT NULL,
  account_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, account_id) REFERENCES account (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  PRIMARY KEY (tenant_id, role)
);

CREATE TABLE accounting_setting (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  books_from date NOT NULL CHECK (extract(day from books_from) = 1),
  row_version integer NOT NULL DEFAULT 1,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX accounting_setting_tenant_id_id_key ON accounting_setting (tenant_id, id);
CREATE UNIQUE INDEX accounting_setting_tenant_id_key ON accounting_setting (tenant_id);

CREATE TABLE accounting_period (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  starts_on date NOT NULL CHECK (extract(day from starts_on) = 1),
  ends_on date NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'soft_closed', 'closed')),
  row_version integer NOT NULL DEFAULT 1,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  CONSTRAINT accounting_period_is_a_month CHECK (ends_on = (starts_on + interval '1 month' - interval '1 day')::date)
);
CREATE UNIQUE INDEX accounting_period_tenant_id_id_key ON accounting_period (tenant_id, id);
CREATE UNIQUE INDEX accounting_period_tenant_id_starts_on_key ON accounting_period (tenant_id, starts_on);

CREATE TABLE journal (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  period_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, period_id) REFERENCES accounting_period (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  posting_date date NOT NULL,
  kind text NOT NULL CHECK (kind IN ('normal', 'opening', 'year_close')),
  source_type text NOT NULL,
  source_id uuid NOT NULL,
  narration text,
  reverses_id uuid,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX journal_tenant_id_id_key ON journal (tenant_id, id);
ALTER TABLE journal ADD FOREIGN KEY (tenant_id, reverses_id) REFERENCES journal (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE UNIQUE INDEX journal_tenant_id_reverses_id_key ON journal (tenant_id, reverses_id);
CREATE UNIQUE INDEX journal_one_per_source ON journal (tenant_id, source_type, source_id) WHERE reverses_id IS NULL;
CREATE INDEX journal_posting_date_idx ON journal (tenant_id, posting_date);

CREATE TABLE journal_line (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  journal_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, journal_id) REFERENCES journal (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  line_no integer NOT NULL,
  account_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, account_id) REFERENCES account (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  party_id uuid,
  FOREIGN KEY (tenant_id, party_id) REFERENCES party (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  debit numeric(18,2) NOT NULL CHECK (debit >= 0),
  credit numeric(18,2) NOT NULL CHECK (credit >= 0),
  memo text,
  CONSTRAINT journal_line_one_side CHECK ((debit = 0) <> (credit = 0))
);
CREATE UNIQUE INDEX journal_line_tenant_id_id_key ON journal_line (tenant_id, id);
CREATE UNIQUE INDEX journal_line_tenant_id_journal_id_line_no_key ON journal_line (tenant_id, journal_id, line_no);
CREATE INDEX journal_line_account_idx ON journal_line (tenant_id, account_id);
CREATE INDEX journal_line_party_idx ON journal_line (tenant_id, party_id);

CREATE TABLE open_item (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  journal_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, journal_id) REFERENCES journal (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  party_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, party_id) REFERENCES party (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  side text NOT NULL CHECK (side IN ('receivable', 'payable', 'customer_advance', 'supplier_advance')),
  reference text,
  item_date date NOT NULL,
  due_date date NOT NULL,
  amount numeric(18,2) NOT NULL CHECK (amount > 0)
);
CREATE UNIQUE INDEX open_item_tenant_id_id_key ON open_item (tenant_id, id);
CREATE INDEX open_item_party_idx ON open_item (tenant_id, party_id, side);

CREATE TABLE settlement (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  open_item_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, open_item_id) REFERENCES open_item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  journal_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, journal_id) REFERENCES journal (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  amount numeric(18,2) NOT NULL CHECK (amount <> 0)
);
CREATE UNIQUE INDEX settlement_tenant_id_id_key ON settlement (tenant_id, id);
CREATE INDEX settlement_open_item_idx ON settlement (tenant_id, open_item_id);
CREATE INDEX settlement_journal_idx ON settlement (tenant_id, journal_id);

CREATE TABLE money_voucher (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('receipt', 'payment', 'contra')),
  voucher_date date NOT NULL,
  money_account_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, money_account_id) REFERENCES account (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  other_account_id uuid,
  FOREIGN KEY (tenant_id, other_account_id) REFERENCES account (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  party_id uuid,
  FOREIGN KEY (tenant_id, party_id) REFERENCES party (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  mode text NOT NULL CHECK (mode IN ('cash', 'bank_transfer', 'upi', 'cheque', 'card')),
  reference text,
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  discount numeric(18,2) NOT NULL DEFAULT 0 CHECK (discount >= 0),
  tds numeric(18,2) NOT NULL DEFAULT 0 CHECK (tds >= 0),
  narration text,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  CONSTRAINT money_voucher_one_target CHECK ((other_account_id IS NULL) <> (party_id IS NULL))
);
CREATE UNIQUE INDEX money_voucher_tenant_id_id_key ON money_voucher (tenant_id, id);
CREATE INDEX money_voucher_date_idx ON money_voucher (tenant_id, kind, voucher_date);

CREATE TABLE party_bank (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  party_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, party_id) REFERENCES party (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  holder_name text NOT NULL,
  ifsc text NOT NULL,
  account_number_encrypted text NOT NULL,
  last4 text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX party_bank_tenant_id_id_key ON party_bank (tenant_id, id);
CREATE UNIQUE INDEX party_bank_one_active ON party_bank (tenant_id, party_id) WHERE is_active;

CREATE TABLE bank_statement (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  account_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, account_id) REFERENCES account (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  file_name text NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX bank_statement_tenant_id_id_key ON bank_statement (tenant_id, id);

CREATE TABLE bank_statement_line (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  statement_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, statement_id) REFERENCES bank_statement (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  account_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, account_id) REFERENCES account (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  line_date date NOT NULL,
  description text NOT NULL,
  reference text,
  amount numeric(18,2) NOT NULL CHECK (amount <> 0),
  fingerprint text NOT NULL
);
CREATE UNIQUE INDEX bank_statement_line_tenant_id_id_key ON bank_statement_line (tenant_id, id);
CREATE UNIQUE INDEX bank_statement_line_tenant_id_account_id_fingerprint_key ON bank_statement_line (tenant_id, account_id, fingerprint);
CREATE INDEX bank_statement_line_date_idx ON bank_statement_line (tenant_id, account_id, line_date);

CREATE TABLE bank_match (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  statement_line_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, statement_line_id) REFERENCES bank_statement_line (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  journal_line_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, journal_line_id) REFERENCES journal_line (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX bank_match_tenant_id_id_key ON bank_match (tenant_id, id);
CREATE UNIQUE INDEX bank_match_tenant_id_journal_line_id_key ON bank_match (tenant_id, journal_line_id);
CREATE INDEX bank_match_statement_line_idx ON bank_match (tenant_id, statement_line_id);

-- Isolation, grants and audit ---------------------------------------------------

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['approval_limit', 'approval_request', 'notification', 'account', 'account_role',
    'accounting_setting', 'accounting_period', 'journal', 'journal_line', 'open_item', 'settlement',
    'money_voucher', 'party_bank', 'bank_statement', 'bank_statement_line', 'bank_match'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I
      USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO erp_app', t);
    -- Ledger lines are never changed, and their journal is audited, so logging them again adds nothing.
    IF t NOT IN ('notification', 'journal_line', 'open_item', 'settlement', 'bank_statement_line') THEN
      EXECUTE format('CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON %I
        FOR EACH ROW EXECUTE FUNCTION write_audit_event(''tenant_id'')', t);
    END IF;
  END LOOP;
END
$$;
-- Journals, their lines, open items, settlements and vouchers get no UPDATE or DELETE at all.
GRANT UPDATE (enabled, threshold, row_version) ON approval_limit TO erp_app;
GRANT UPDATE (status, decided_by, decided_at, note, document_id) ON approval_request TO erp_app;
GRANT UPDATE (read_at) ON notification TO erp_app;
GRANT UPDATE (name, category, is_active, row_version) ON account TO erp_app;
GRANT UPDATE (books_from, row_version) ON accounting_setting TO erp_app;
GRANT UPDATE (status, row_version) ON accounting_period TO erp_app;
GRANT UPDATE (is_active) ON party_bank TO erp_app;
GRANT DELETE ON bank_match TO erp_app;
GRANT UPDATE (permissions, row_version) ON role TO erp_app;

-- Rules of the ledger -------------------------------------------------------------

CREATE FUNCTION check_journal_period() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  p accounting_period;
BEGIN
  -- Held until commit, so the period cannot be closed under this journal.
  SELECT * INTO p FROM accounting_period
    WHERE tenant_id = NEW.tenant_id AND id = NEW.period_id FOR SHARE;
  IF p.id IS NULL OR NEW.posting_date NOT BETWEEN p.starts_on AND p.ends_on THEN
    RAISE EXCEPTION 'Posting date % is outside its period', NEW.posting_date;
  END IF;
  IF p.status = 'closed' THEN
    RAISE EXCEPTION 'RULE:period_closed the period starting % is closed', p.starts_on;
  END IF;
  -- The database's own clock: the balance check below relies on it.
  NEW.created_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER check_journal_period BEFORE INSERT ON journal
  FOR EACH ROW EXECUTE FUNCTION check_journal_period();

CREATE FUNCTION check_journal_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  a account;
BEGIN
  SELECT * INTO a FROM account WHERE tenant_id = NEW.tenant_id AND id = NEW.account_id;
  IF a.needs_party <> (NEW.party_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Account % % a customer or supplier', a.name,
      CASE WHEN a.needs_party THEN 'needs' ELSE 'cannot have' END;
  END IF;
  IF a.is_control AND EXISTS (SELECT 1 FROM journal j WHERE j.tenant_id = NEW.tenant_id
      AND j.id = NEW.journal_id AND j.source_type = 'journal') THEN
    RAISE EXCEPTION 'RULE:control_account % is kept by the system', a.name;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER check_journal_line BEFORE INSERT ON journal_line
  FOR EACH ROW EXECUTE FUNCTION check_journal_line();

-- Both run at commit. The first catches a journal without lines; the second catches everything else.
CREATE FUNCTION assert_journal_balances(tenant uuid, journal_id uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  n integer;
  difference numeric;
BEGIN
  SELECT count(*), coalesce(sum(l.debit - l.credit), 0) INTO n, difference
    FROM journal_line l WHERE l.tenant_id = tenant AND l.journal_id = assert_journal_balances.journal_id;
  IF n < 2 OR difference <> 0 THEN
    RAISE EXCEPTION 'Journal % does not balance: % lines, difference %', journal_id, n, difference;
  END IF;
END
$$;
CREATE FUNCTION check_journal_balance() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM assert_journal_balances(NEW.tenant_id, NEW.id);
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER check_journal_balance AFTER INSERT ON journal
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_journal_balance();
CREATE FUNCTION check_late_journal_line() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- now() is when the transaction began, so a different time means the journal was committed before.
  IF (SELECT created_at FROM journal WHERE tenant_id = NEW.tenant_id AND id = NEW.journal_id)
      IS DISTINCT FROM now()::timestamptz(3) THEN
    RAISE EXCEPTION 'A posted journal cannot get more lines';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER check_late_journal_line BEFORE INSERT ON journal_line
  FOR EACH ROW EXECUTE FUNCTION check_late_journal_line();

-- Runs as the owner because locking an open item needs a right the app does not have.
CREATE FUNCTION check_settlement() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  total numeric;
  settled numeric;
BEGIN
  SELECT amount INTO total FROM open_item
    WHERE tenant_id = NEW.tenant_id AND id = NEW.open_item_id FOR UPDATE;
  SELECT coalesce(sum(amount), 0) INTO settled FROM settlement
    WHERE tenant_id = NEW.tenant_id AND open_item_id = NEW.open_item_id;
  IF settled + NEW.amount NOT BETWEEN 0 AND total THEN
    RAISE EXCEPTION 'RULE:settles_too_much settling % would exceed the bill: % of % is settled', NEW.amount, settled, total;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION check_settlement() FROM PUBLIC;
CREATE TRIGGER check_settlement BEFORE INSERT ON settlement
  FOR EACH ROW EXECUTE FUNCTION check_settlement();

CREATE FUNCTION keep_approval_decision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'waiting' THEN
    RAISE EXCEPTION 'RULE:already_decided this request was decided';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER keep_approval_decision BEFORE UPDATE ON approval_request
  FOR EACH ROW EXECUTE FUNCTION keep_approval_decision();

-- Starting accounts -----------------------------------------------------------------
-- The only list of default accounts. The app calls this for each new company. Later migrations may
-- replace it with a longer list; accounts and roles that exist are left alone.

CREATE FUNCTION add_default_accounts() RETURNS void LANGUAGE sql AS $$
  WITH defaults (role, name, category, money_kind, is_control, needs_party) AS (VALUES
    ('cash', 'Cash', 'cash_bank', 'cash', false, false),
    ('bank', 'Bank account', 'cash_bank', 'bank', false, false),
    ('receivables', 'Trade receivables', 'current_asset', NULL, true, true),
    ('payables', 'Trade payables', 'current_liability', NULL, true, true),
    ('supplier_advances', 'Advances to suppliers', 'current_asset', NULL, true, true),
    ('customer_advances', 'Advances from customers', 'current_liability', NULL, true, true),
    ('inventory', 'Inventory', 'current_asset', NULL, true, false),
    ('goods_delivered', 'Goods delivered, not invoiced', 'current_asset', NULL, true, false),
    ('goods_received', 'Goods received, not billed', 'current_liability', NULL, true, false),
    ('input_pending_cgst', 'CGST credit awaiting 2B', 'current_asset', NULL, true, false),
    ('input_pending_sgst', 'SGST credit awaiting 2B', 'current_asset', NULL, true, false),
    ('input_pending_igst', 'IGST credit awaiting 2B', 'current_asset', NULL, true, false),
    ('input_pending_cess', 'Cess credit awaiting 2B', 'current_asset', NULL, true, false),
    ('input_cgst', 'CGST credit available', 'current_asset', NULL, true, false),
    ('input_sgst', 'SGST credit available', 'current_asset', NULL, true, false),
    ('input_igst', 'IGST credit available', 'current_asset', NULL, true, false),
    ('input_cess', 'Cess credit available', 'current_asset', NULL, true, false),
    ('output_cgst', 'Output CGST', 'current_liability', NULL, true, false),
    ('output_sgst', 'Output SGST', 'current_liability', NULL, true, false),
    ('output_igst', 'Output IGST', 'current_liability', NULL, true, false),
    ('output_cess', 'Output cess', 'current_liability', NULL, true, false),
    ('reverse_charge_payable', 'Reverse-charge GST payable', 'current_liability', NULL, false, false),
    ('gst_payable', 'GST payable', 'current_liability', NULL, false, false),
    ('tds_payable', 'TDS payable', 'current_liability', NULL, false, false),
    ('tds_receivable', 'TDS receivable', 'current_asset', NULL, false, false),
    ('capital', 'Capital', 'capital', NULL, false, false),
    ('retained_earnings', 'Retained earnings', 'capital', NULL, false, false),
    ('opening_difference', 'Opening balance difference', 'capital', NULL, true, false),
    ('sales', 'Sales', 'sales', NULL, false, false),
    ('sales_returns', 'Sales returns', 'sales', NULL, false, false),
    ('freight_recovered', 'Freight recovered', 'other_income', NULL, false, false),
    ('discount_received', 'Discount received', 'other_income', NULL, false, false),
    ('interest_income', 'Interest income', 'other_income', NULL, false, false),
    ('stock_gain', 'Stock gain', 'other_income', NULL, false, false),
    ('cost_of_goods_sold', 'Cost of goods sold', 'cost_of_sales', NULL, true, false),
    ('purchase_difference', 'Purchase price difference', 'cost_of_sales', NULL, false, false),
    ('stock_written_off', 'Stock written off', 'cost_of_sales', NULL, false, false),
    ('freight_expense', 'Freight expense', 'direct_expense', NULL, false, false),
    ('discount_allowed', 'Discount allowed', 'indirect_expense', NULL, false, false),
    ('bad_debts', 'Bad debts', 'indirect_expense', NULL, false, false),
    ('bank_charges', 'Bank charges', 'indirect_expense', NULL, false, false),
    ('sales_promotion', 'Sales promotion', 'indirect_expense', NULL, false, false),
    ('round_off', 'Round-off', 'indirect_expense', NULL, false, false),
    ('interest_late_fee', 'Interest and late fee', 'indirect_expense', NULL, false, false),
    (NULL, 'Rent', 'indirect_expense', NULL, false, false),
    (NULL, 'Salaries', 'indirect_expense', NULL, false, false),
    (NULL, 'Electricity', 'indirect_expense', NULL, false, false),
    (NULL, 'Office expenses', 'indirect_expense', NULL, false, false),
    (NULL, 'Travel', 'indirect_expense', NULL, false, false),
    (NULL, 'Phone and internet', 'indirect_expense', NULL, false, false),
    (NULL, 'Furniture and equipment', 'fixed_asset', NULL, false, false),
    (NULL, 'Loans', 'loan', NULL, false, false),
    (NULL, 'Drawings', 'capital', NULL, false, false)
  ),
  missing AS (
    SELECT d.*, gen_random_uuid() AS id FROM defaults d
    WHERE NOT EXISTS (SELECT 1 FROM account_role r WHERE r.tenant_id = app_tenant_id() AND r.role = d.role)
      AND NOT EXISTS (SELECT 1 FROM account a WHERE a.tenant_id = app_tenant_id() AND lower(a.name) = lower(d.name))
  ),
  added AS (
    INSERT INTO account (id, tenant_id, name, category, money_kind, is_control, needs_party, created_by)
    SELECT id, app_tenant_id(), name, category, money_kind, is_control, needs_party, app_user_id()
    FROM missing RETURNING id
  )
  INSERT INTO account_role (tenant_id, role, account_id)
  SELECT app_tenant_id(), m.role, m.id FROM missing m JOIN added USING (id) WHERE m.role IS NOT NULL
$$;

-- Existing companies ----------------------------------------------------------------

ALTER TABLE tenant NO FORCE ROW LEVEL SECURITY;
DO $$
DECLARE
  company uuid;
  nobody constant uuid := '00000000-0000-0000-0000-000000000000';
  today date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
  FOR company IN SELECT id FROM tenant LOOP
    PERFORM set_config('app.tenant_id', company::text, true),
      set_config('app.user_id', nobody::text, true),
      set_config('app.request_id', 'migration:accounting', true);
    UPDATE role SET permissions = permissions || CASE code
      WHEN 'owner' THEN ARRAY['accounts.view', 'accounts.manage', 'journals.post', 'journals.approve',
        'receipts.view', 'receipts.create', 'receipts.post', 'payments.view', 'payments.post',
        'payments.approve', 'periods.manage', 'periods.reopen', 'approvals.view', 'approvals.manage',
        'supplier_bank.view', 'supplier_bank.manage', 'supplier_bank.approve']
      WHEN 'manager' THEN ARRAY['accounts.view', 'journals.approve', 'receipts.view', 'receipts.create',
        'receipts.post', 'payments.view', 'payments.approve', 'approvals.view', 'supplier_bank.view',
        'supplier_bank.approve']
      WHEN 'accountant' THEN ARRAY['accounts.view', 'accounts.manage', 'journals.post', 'receipts.view',
        'receipts.create', 'receipts.post', 'payments.view', 'payments.post', 'periods.manage',
        'approvals.view', 'supplier_bank.view', 'supplier_bank.manage']
      WHEN 'sales' THEN ARRAY['receipts.view', 'receipts.create']
      WHEN 'purchase' THEN ARRAY['payments.view']
      WHEN 'auditor' THEN ARRAY['accounts.view', 'receipts.view', 'payments.view', 'approvals.view',
        'supplier_bank.view']
      ELSE ARRAY[]::text[] END;
    PERFORM add_default_accounts();
    INSERT INTO accounting_setting (id, tenant_id, books_from, created_by)
      VALUES (gen_random_uuid(), company, make_date(extract(year FROM today)::int
        - CASE WHEN extract(month FROM today) < 4 THEN 1 ELSE 0 END, 4, 1), nobody);
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true), set_config('app.user_id', '', true);
END
$$;
ALTER TABLE tenant FORCE ROW LEVEL SECURITY;

-- Excel files of unpaid bills.
ALTER TABLE import_job DROP CONSTRAINT import_job_kind_check;
ALTER TABLE import_job ADD CONSTRAINT import_job_kind_check
  CHECK (kind IN ('customers', 'suppliers', 'items', 'customer_dues', 'supplier_dues'));
