-- Employees, attendance, advances and pay runs. See docs/adr/0033-payroll.md.
-- Rates are data that an operator loads after a CA has confirmed them (npm run payroll:load).

CREATE TABLE payroll_rule_set (
  code text PRIMARY KEY,
  effective_from date NOT NULL UNIQUE CHECK (extract(day FROM effective_from) = 1),
  is_fictional boolean NOT NULL,
  rules jsonb NOT NULL,
  loaded_at timestamptz(3) NOT NULL DEFAULT now()
);
ALTER TABLE payroll_rule_set ENABLE ROW LEVEL SECURITY;
ALTER TABLE payroll_rule_set FORCE ROW LEVEL SECURITY;
CREATE POLICY read_by_all ON payroll_rule_set FOR SELECT USING (true);
CREATE POLICY loaded_by_operator ON payroll_rule_set FOR ALL TO erp_owner USING (true) WITH CHECK (true);
GRANT SELECT ON payroll_rule_set TO erp_app;

-- No row: the company has not switched this part on.
CREATE TABLE payroll_setting (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  is_on boolean NOT NULL,
  pf boolean NOT NULL,
  pf_code text,
  esi boolean NOT NULL,
  esi_code text,
  professional_tax boolean NOT NULL,
  row_version integer NOT NULL DEFAULT 1,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX payroll_setting_tenant_id_id_key ON payroll_setting (tenant_id, id);
CREATE UNIQUE INDEX payroll_setting_tenant_id_key ON payroll_setting (tenant_id);

CREATE TABLE employee (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  code text NOT NULL,
  name text NOT NULL,
  designation text,
  phone text,
  gender text NOT NULL CHECK (gender IN ('female', 'male', 'other')),
  joined_on date NOT NULL,
  left_on date,
  warehouse_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouse (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  weekly_off integer CHECK (weekly_off BETWEEN 0 AND 6),
  salesperson_id uuid,
  FOREIGN KEY (tenant_id, salesperson_id) REFERENCES salesperson (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  pf text NOT NULL CHECK (pf IN ('none', 'ceiling', 'full')),
  pension boolean NOT NULL,
  uan text,
  esi text NOT NULL CHECK (esi IN ('auto', 'covered', 'none')),
  esi_number text,
  professional_tax boolean NOT NULL,
  pay_by text NOT NULL CHECK (pay_by IN ('bank', 'cash')),
  -- The account number and PAN are encrypted with a key that is not in the database.
  bank_holder text,
  bank_ifsc text,
  bank_last4 text,
  bank_account_encrypted text,
  pan_last4 text,
  pan_encrypted text,
  row_version integer NOT NULL DEFAULT 1,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  CHECK (left_on >= joined_on),
  CHECK (num_nulls(bank_holder, bank_ifsc, bank_last4, bank_account_encrypted) IN (0, 4)),
  CHECK (num_nulls(pan_last4, pan_encrypted) IN (0, 2))
);
CREATE UNIQUE INDEX employee_tenant_id_id_key ON employee (tenant_id, id);
CREATE UNIQUE INDEX employee_tenant_id_code_key ON employee (tenant_id, code);
-- The same number twice would put two people into one account at the PF or ESI office.
CREATE UNIQUE INDEX employee_uan_key ON employee (tenant_id, uan) WHERE uan IS NOT NULL;
CREATE UNIQUE INDEX employee_esi_number_key ON employee (tenant_id, esi_number) WHERE esi_number IS NOT NULL;

CREATE TABLE salary_structure (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  employee_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  from_month date NOT NULL CHECK (extract(day FROM from_month) = 1),
  -- Amounts as text in both lists, so none passes through floating point.
  parts jsonb NOT NULL,
  deductions jsonb NOT NULL,
  tax numeric(18,2) NOT NULL DEFAULT 0 CHECK (tax >= 0),
  total numeric(18,2) NOT NULL CHECK (total > 0),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX salary_structure_tenant_id_id_key ON salary_structure (tenant_id, id);
CREATE UNIQUE INDEX salary_structure_tenant_id_employee_id_from_month_key ON salary_structure (tenant_id, employee_id, from_month);

-- One letter for each day: P present, H half a day, A absent, L paid leave, W weekly day off, F holiday, - nothing yet.
CREATE TABLE attendance (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  employee_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  month date NOT NULL CHECK (extract(day FROM month) = 1),
  marks text NOT NULL CHECK (marks ~ '^[PHALWF-]+$'),
  row_version integer NOT NULL DEFAULT 1,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  CHECK (length(marks) = extract(day FROM (month + interval '1 month' - interval '1 day')))
);
CREATE UNIQUE INDEX attendance_tenant_id_id_key ON attendance (tenant_id, id);
CREATE UNIQUE INDEX attendance_tenant_id_employee_id_month_key ON attendance (tenant_id, employee_id, month);

-- Paid leave given. What was taken is in the attendance.
CREATE TABLE leave_entry (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  employee_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  entry_date date NOT NULL,
  days numeric(5,1) NOT NULL CHECK (days <> 0),
  note text,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX leave_entry_tenant_id_id_key ON leave_entry (tenant_id, id);
CREATE INDEX leave_entry_employee_idx ON leave_entry (tenant_id, employee_id);

CREATE TABLE staff_advance (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  employee_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  instalment numeric(18,2) NOT NULL CHECK (instalment > 0),
  first_month date NOT NULL CHECK (extract(day FROM first_month) = 1),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX staff_advance_tenant_id_id_key ON staff_advance (tenant_id, id);
CREATE INDEX staff_advance_employee_idx ON staff_advance (tenant_id, employee_id);

CREATE TABLE pay_run (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('month', 'leaving')),
  month date NOT NULL CHECK (extract(day FROM month) = 1),
  -- Who leaves.
  employee_id uuid,
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'waiting', 'posted', 'cancelled')),
  -- The rest is empty in a draft, which is worked out again each time someone looks.
  posting_date date,
  rule_set text,
  -- What the company pays the PF office on top of the shares, for everybody together.
  pf_insurance numeric(18,2) NOT NULL DEFAULT 0 CHECK (pf_insurance >= 0),
  pf_admin numeric(18,2) NOT NULL DEFAULT 0 CHECK (pf_admin >= 0),
  sent_by uuid,
  sent_at timestamptz(3),
  decided_by uuid,
  decided_at timestamptz(3),
  note text,
  row_version integer NOT NULL DEFAULT 1,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  CHECK ((kind = 'leaving') = (employee_id IS NOT NULL)),
  CHECK (status NOT IN ('waiting', 'posted') OR num_nulls(posting_date, rule_set, sent_by, sent_at) = 0),
  -- Whoever prepares a pay run never approves it.
  CONSTRAINT pay_run_second_person CHECK (status <> 'posted' OR (decided_by IS NOT NULL AND decided_by <> sent_by))
);
CREATE UNIQUE INDEX pay_run_tenant_id_id_key ON pay_run (tenant_id, id);
CREATE INDEX pay_run_month_idx ON pay_run (tenant_id, month);
-- One at a time, for a month or for one person.
CREATE UNIQUE INDEX pay_run_open_key ON pay_run (tenant_id, month, kind, coalesce(employee_id, '00000000-0000-0000-0000-000000000000'))
  WHERE status IN ('draft', 'waiting');

CREATE TABLE payroll_extra (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  pay_run_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, pay_run_id) REFERENCES pay_run (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  employee_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  line_no integer NOT NULL,
  kind text NOT NULL CHECK (kind IN ('back_pay', 'commission', 'overtime', 'bonus', 'other_pay', 'gratuity', 'leave_pay', 'expenses',
    'other_deduction', 'income_tax', 'professional_tax')),
  name text,
  amount numeric(18,2) NOT NULL CHECK (amount >= 0),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX payroll_extra_tenant_id_id_key ON payroll_extra (tenant_id, id);
CREATE UNIQUE INDEX payroll_extra_tenant_id_pay_run_id_employee_id_line_no_key ON payroll_extra (tenant_id, pay_run_id, employee_id, line_no);

-- Money given, taken back or paid out. An advance from before this software moves none now.
CREATE TABLE staff_payment (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('salary', 'advance', 'advance_return', 'office')),
  payment_date date NOT NULL,
  money_account_id uuid,
  FOREIGN KEY (tenant_id, money_account_id) REFERENCES account (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  reference text,
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  pay_run_id uuid,
  FOREIGN KEY (tenant_id, pay_run_id) REFERENCES pay_run (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  advance_id uuid,
  FOREIGN KEY (tenant_id, advance_id) REFERENCES staff_advance (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  office text CHECK (office IN ('pf', 'esi', 'professional_tax', 'income_tax')),
  is_cancelled boolean NOT NULL DEFAULT false,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  CHECK ((kind = 'salary') = (pay_run_id IS NOT NULL)),
  CHECK ((kind IN ('advance', 'advance_return')) = (advance_id IS NOT NULL)),
  CHECK ((kind = 'office') = (office IS NOT NULL)),
  CHECK (kind = 'advance' OR money_account_id IS NOT NULL)
);
CREATE UNIQUE INDEX staff_payment_tenant_id_id_key ON staff_payment (tenant_id, id);
CREATE INDEX staff_payment_date_idx ON staff_payment (tenant_id, payment_date);
CREATE UNIQUE INDEX staff_payment_one_giving ON staff_payment (tenant_id, advance_id) WHERE kind = 'advance';
CREATE INDEX staff_payment_advance_idx ON staff_payment (tenant_id, advance_id);

CREATE TABLE payslip (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  pay_run_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, pay_run_id) REFERENCES pay_run (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  employee_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employee (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  month date NOT NULL,
  -- As the person was then: name, code, place, PF and ESI numbers.
  person jsonb NOT NULL,
  pay_by text NOT NULL CHECK (pay_by IN ('bank', 'cash')),
  bank_holder text,
  bank_ifsc text,
  bank_last4 text,
  bank_account_encrypted text,
  days_in_month integer NOT NULL CHECK (days_in_month BETWEEN 28 AND 31),
  paid_days numeric(4,1) NOT NULL CHECK (paid_days >= 0),
  unpaid_days numeric(4,1) NOT NULL CHECK (unpaid_days >= 0),
  gross numeric(18,2) NOT NULL CHECK (gross >= 0),
  deductions numeric(18,2) NOT NULL CHECK (deductions >= 0),
  net numeric(18,2) NOT NULL CHECK (net >= 0),
  wages numeric(18,2) NOT NULL CHECK (wages >= 0),
  pf_wages numeric(18,2) NOT NULL CHECK (pf_wages >= 0),
  pension_wages numeric(18,2) NOT NULL CHECK (pension_wages >= 0),
  insurance_wages numeric(18,2) NOT NULL CHECK (insurance_wages >= 0),
  esi_wages numeric(18,2) NOT NULL CHECK (esi_wages >= 0),
  payment_id uuid,
  FOREIGN KEY (tenant_id, payment_id) REFERENCES staff_payment (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  is_cancelled boolean NOT NULL DEFAULT false,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  CHECK (net = gross - deductions),
  CHECK (pay_by = 'cash' OR bank_account_encrypted IS NOT NULL),
  CHECK (paid_days + unpaid_days <= days_in_month)
);
CREATE UNIQUE INDEX payslip_tenant_id_id_key ON payslip (tenant_id, id);
CREATE INDEX payslip_run_idx ON payslip (tenant_id, pay_run_id);
CREATE INDEX payslip_payment_idx ON payslip (tenant_id, payment_id);
-- Nobody is paid twice for a month, whatever the kind of the run.
CREATE UNIQUE INDEX payslip_one_a_month ON payslip (tenant_id, employee_id, month) WHERE NOT is_cancelled;

CREATE TABLE payslip_line (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  payslip_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, payslip_id) REFERENCES payslip (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  line_no integer NOT NULL,
  side text NOT NULL CHECK (side IN ('earning', 'deduction', 'employer')),
  kind text NOT NULL,
  name text,
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  advance_id uuid,
  FOREIGN KEY (tenant_id, advance_id) REFERENCES staff_advance (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK ((kind = 'advance') = (advance_id IS NOT NULL))
);
CREATE UNIQUE INDEX payslip_line_tenant_id_id_key ON payslip_line (tenant_id, id);
CREATE UNIQUE INDEX payslip_line_tenant_id_payslip_id_line_no_key ON payslip_line (tenant_id, payslip_id, line_no);
CREATE INDEX payslip_line_advance_idx ON payslip_line (tenant_id, advance_id);

-- The history log ------------------------------------------------------------------------
-- It is read by people who may not see pay. So it keeps only the columns named here, and for the
-- others says that they changed, not from what to what.
CREATE FUNCTION write_private_audit_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  old_row jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
  new_row jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
  row_data jsonb := coalesce(new_row, old_row);
  shown text[] := ARRAY['id', 'tenant_id', 'employee_id', 'row_version'] || TG_ARGV::text[];
  hidden text;
BEGIN
  IF old_row IS NOT DISTINCT FROM new_row THEN
    RETURN NULL;
  END IF;
  IF app_user_id() IS NULL THEN
    RAISE EXCEPTION 'A change to % needs a signed-in actor', TG_TABLE_NAME;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    SELECT string_agg(key, ', ' ORDER BY key) INTO hidden FROM jsonb_each(new_row)
      WHERE NOT key = ANY (shown) AND value IS DISTINCT FROM old_row -> key;
  END IF;
  SELECT jsonb_object_agg(key, value) INTO old_row FROM jsonb_each(old_row) WHERE key = ANY (shown);
  SELECT jsonb_object_agg(key, value) INTO new_row FROM jsonb_each(new_row) WHERE key = ANY (shown);
  INSERT INTO audit_event
    (tenant_id, actor_id, support_grant_id, request_id, table_name, row_id, action, before, after)
  VALUES (
    (row_data ->> 'tenant_id')::uuid,
    app_user_id(),
    nullif(current_setting('app.support_grant_id', true), '')::uuid,
    nullif(current_setting('app.request_id', true), ''),
    TG_TABLE_NAME,
    (row_data ->> 'id')::uuid,
    lower(TG_OP),
    old_row,
    new_row || CASE WHEN hidden IS NULL THEN '{}' ELSE jsonb_build_object('hidden_changes', hidden) END);
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION write_private_audit_event() FROM PUBLIC;

DO $$
DECLARE
  t text;
  shown text;
BEGIN
  FOR t, shown IN SELECT * FROM (VALUES
      ('payroll_setting', 'is_on, pf, esi, professional_tax'),
      ('employee', 'code, name, joined_on, left_on'),
      ('salary_structure', 'from_month'),
      ('attendance', 'month'),
      ('leave_entry', 'entry_date'),
      ('staff_advance', 'first_month'),
      ('pay_run', 'kind, month, status, posting_date, rule_set, sent_by, decided_by'),
      ('payroll_extra', 'pay_run_id'),
      ('staff_payment', 'kind, payment_date, office, is_cancelled'),
      ('payslip', 'pay_run_id, month, payment_id, is_cancelled'),
      ('payslip_line', NULL)) AS tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I
      USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO erp_app', t);
    IF shown IS NOT NULL AND t <> 'payslip' THEN
      EXECUTE format('CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON %I
        FOR EACH ROW EXECUTE FUNCTION write_private_audit_event(%s)', t,
        (SELECT string_agg(quote_literal(c), ', ') FROM unnest(string_to_array(shown, ', ')) c));
    END IF;
  END LOOP;
END
$$;
GRANT UPDATE (is_on, pf, pf_code, esi, esi_code, professional_tax, row_version) ON payroll_setting TO erp_app;
GRANT UPDATE (code, name, designation, phone, gender, joined_on, left_on, warehouse_id, weekly_off, salesperson_id, pf, pension, uan, esi, esi_number,
  professional_tax, pay_by, bank_holder, bank_ifsc, bank_last4, bank_account_encrypted, pan_last4, pan_encrypted, row_version) ON employee TO erp_app;
GRANT DELETE ON salary_structure TO erp_app;
GRANT UPDATE (marks, row_version) ON attendance TO erp_app;
GRANT UPDATE (status, posting_date, rule_set, pf_insurance, pf_admin, sent_by, sent_at, decided_by, decided_at, note, row_version) ON pay_run TO erp_app;
GRANT DELETE ON payroll_extra TO erp_app;
GRANT UPDATE (instalment, first_month) ON staff_advance TO erp_app;
GRANT UPDATE (is_cancelled) ON staff_payment TO erp_app;
GRANT UPDATE (payment_id, is_cancelled) ON payslip TO erp_app;
-- A run that is sent back is a draft again, and is worked out again.
GRANT DELETE ON payslip, payslip_line TO erp_app;

-- A copy of everything made by someone who may see pay is only for those who may too.
ALTER TABLE export_job ADD COLUMN with_payroll boolean NOT NULL DEFAULT false;
GRANT UPDATE (with_payroll) ON export_job TO erp_app;

-- What is fixed --------------------------------------------------------------------------

CREATE FUNCTION keep_pay_run() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> OLD.status AND NOT (OLD.status, NEW.status) IN (('draft', 'waiting'), ('draft', 'cancelled'), ('waiting', 'draft'),
      ('waiting', 'posted'), ('posted', 'cancelled')) THEN
    RAISE EXCEPTION 'RULE:pay_run_stage this pay run is %', OLD.status;
  END IF;
  IF OLD.status <> 'draft' AND NOT (OLD.status = 'waiting' AND NEW.status = 'draft') AND
      (NEW.posting_date, NEW.rule_set, NEW.pf_insurance, NEW.pf_admin, NEW.sent_by, NEW.sent_at)
      IS DISTINCT FROM (OLD.posting_date, OLD.rule_set, OLD.pf_insurance, OLD.pf_admin, OLD.sent_by, OLD.sent_at) THEN
    RAISE EXCEPTION 'RULE:pay_run_stage the numbers of this pay run are fixed';
  END IF;
  IF OLD.status IN ('posted', 'cancelled') AND (NEW.decided_by, NEW.decided_at) IS DISTINCT FROM (OLD.decided_by, OLD.decided_at) THEN
    RAISE EXCEPTION 'RULE:pay_run_stage this pay run is decided';
  END IF;
  IF OLD.status = 'posted' AND NEW.status = 'cancelled'
      AND EXISTS (SELECT 1 FROM payslip WHERE tenant_id = OLD.tenant_id AND pay_run_id = OLD.id AND payment_id IS NOT NULL) THEN
    RAISE EXCEPTION 'RULE:salary_paid salaries of this pay run are paid';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER keep_pay_run BEFORE UPDATE ON pay_run FOR EACH ROW EXECUTE FUNCTION keep_pay_run();

-- Payslips are written when a run is sent and go away when it comes back. After that they stay.
CREATE FUNCTION keep_payslip() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  p payslip := coalesce(NEW, OLD);
  run pay_run;
BEGIN
  SELECT * INTO run FROM pay_run WHERE tenant_id = p.tenant_id AND id = p.pay_run_id FOR SHARE;
  IF TG_OP = 'INSERT' AND (run.status <> 'waiting' OR p.month <> run.month OR p.employee_id <> coalesce(run.employee_id, p.employee_id)
      OR p.payment_id IS NOT NULL OR p.is_cancelled) THEN
    RAISE EXCEPTION 'RULE:pay_run_stage this pay run takes no such payslip';
  END IF;
  IF TG_OP = 'DELETE' AND run.status <> 'draft' THEN
    RAISE EXCEPTION 'RULE:pay_run_stage the numbers of this pay run are fixed';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.is_cancelled <> OLD.is_cancelled AND (OLD.is_cancelled OR run.status <> 'cancelled') THEN
      RAISE EXCEPTION 'RULE:pay_run_stage only with its pay run';
    END IF;
    IF NEW.payment_id IS DISTINCT FROM OLD.payment_id AND run.status <> 'posted' THEN
      RAISE EXCEPTION 'RULE:pay_run_stage this pay run is not approved';
    END IF;
    IF NEW.payment_id IS NOT NULL AND OLD.payment_id IS NOT NULL AND NEW.payment_id <> OLD.payment_id THEN
      RAISE EXCEPTION 'RULE:salary_paid this salary is paid';
    END IF;
  END IF;
  RETURN p;
END
$$;
CREATE TRIGGER keep_payslip BEFORE INSERT OR UPDATE OR DELETE ON payslip FOR EACH ROW EXECUTE FUNCTION keep_payslip();

CREATE FUNCTION keep_payslip_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  l payslip_line := coalesce(NEW, OLD);
  stage text;
BEGIN
  SELECT r.status INTO stage FROM payslip p JOIN pay_run r ON r.tenant_id = p.tenant_id AND r.id = p.pay_run_id
    WHERE p.tenant_id = l.tenant_id AND p.id = l.payslip_id;
  IF stage IS DISTINCT FROM (CASE TG_OP WHEN 'INSERT' THEN 'waiting' ELSE 'draft' END) THEN
    RAISE EXCEPTION 'RULE:pay_run_stage the numbers of this pay run are fixed';
  END IF;
  RETURN l;
END
$$;
CREATE TRIGGER keep_payslip_line BEFORE INSERT OR DELETE ON payslip_line FOR EACH ROW EXECUTE FUNCTION keep_payslip_line();

CREATE FUNCTION keep_payroll_extra() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  e payroll_extra := coalesce(NEW, OLD);
BEGIN
  IF (SELECT status FROM pay_run WHERE tenant_id = e.tenant_id AND id = e.pay_run_id FOR SHARE) IS DISTINCT FROM 'draft' THEN
    RAISE EXCEPTION 'RULE:pay_run_stage the numbers of this pay run are fixed';
  END IF;
  RETURN e;
END
$$;
CREATE TRIGGER keep_payroll_extra BEFORE INSERT OR DELETE ON payroll_extra FOR EACH ROW EXECUTE FUNCTION keep_payroll_extra();

-- Attendance of a month and salaries from a month stay as they were once a payslip was made with them.
-- The person's row is held first, as sending a run does, so neither can overtake the other.
CREATE FUNCTION keep_paid_month() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  row_data jsonb := to_jsonb(coalesce(NEW, OLD));
  who uuid := (row_data ->> 'employee_id')::uuid;
  firm uuid := (row_data ->> 'tenant_id')::uuid;
BEGIN
  PERFORM 1 FROM employee WHERE tenant_id = firm AND id = who FOR SHARE;
  IF EXISTS (SELECT 1 FROM payslip WHERE tenant_id = firm AND employee_id = who AND NOT is_cancelled
      AND CASE TG_TABLE_NAME WHEN 'attendance' THEN month = (row_data ->> 'month')::date ELSE month >= (row_data ->> 'from_month')::date END) THEN
    RAISE EXCEPTION 'RULE:payroll_fixed a payslip was made with this';
  END IF;
  RETURN coalesce(NEW, OLD);
END
$$;
CREATE TRIGGER keep_paid_month BEFORE INSERT OR UPDATE OR DELETE ON attendance FOR EACH ROW EXECUTE FUNCTION keep_paid_month();
CREATE TRIGGER keep_paid_month BEFORE INSERT OR UPDATE OR DELETE ON salary_structure FOR EACH ROW EXECUTE FUNCTION keep_paid_month();

-- When someone came and left cannot move across a month that is paid.
CREATE FUNCTION keep_employment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.joined_on, NEW.left_on) IS DISTINCT FROM (OLD.joined_on, OLD.left_on) AND EXISTS (SELECT 1 FROM payslip p
      WHERE p.tenant_id = OLD.tenant_id AND p.employee_id = OLD.id AND NOT p.is_cancelled
        AND (greatest(NEW.joined_on, p.month), least(coalesce(NEW.left_on, 'infinity'), (p.month + interval '1 month' - interval '1 day')::date))
          IS DISTINCT FROM
          (greatest(OLD.joined_on, p.month), least(coalesce(OLD.left_on, 'infinity'), (p.month + interval '1 month' - interval '1 day')::date))) THEN
    RAISE EXCEPTION 'RULE:payroll_fixed a payslip was made with this';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER keep_employment BEFORE UPDATE ON employee FOR EACH ROW EXECUTE FUNCTION keep_employment();

CREATE TRIGGER keep_document_state BEFORE UPDATE ON staff_payment FOR EACH ROW EXECUTE FUNCTION keep_document_state();

-- What a person still owes of an advance. Payslips count from the day they are sent.
CREATE FUNCTION advance_left(tenant uuid, advance uuid) RETURNS numeric
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT coalesce((SELECT sum(CASE kind WHEN 'advance' THEN amount ELSE -amount END) FROM staff_payment
      WHERE tenant_id = tenant AND advance_id = advance AND NOT is_cancelled), 0)
    - coalesce((SELECT sum(l.amount) FROM payslip_line l JOIN payslip p ON p.tenant_id = l.tenant_id AND p.id = l.payslip_id AND NOT p.is_cancelled
      WHERE l.tenant_id = tenant AND l.advance_id = advance), 0)
$$;

-- Checked at commit ----------------------------------------------------------------------
CREATE FUNCTION check_advance() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  advance uuid := (to_jsonb(NEW) ->> 'advance_id')::uuid;
BEGIN
  IF advance IS NOT NULL THEN
    PERFORM 1 FROM staff_advance WHERE tenant_id = NEW.tenant_id AND id = advance FOR UPDATE;
    IF advance_left(NEW.tenant_id, advance) < 0 THEN
      RAISE EXCEPTION 'RULE:advance_used more taken back than was given';
    END IF;
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER check_advance AFTER INSERT OR UPDATE ON staff_payment DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_advance();
CREATE CONSTRAINT TRIGGER check_advance AFTER INSERT ON payslip_line DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_advance();

-- The lines add up to the payslip.
CREATE FUNCTION check_payslip() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  earned numeric;
  taken numeric;
BEGIN
  SELECT coalesce(sum(amount) FILTER (WHERE side = 'earning'), 0), coalesce(sum(amount) FILTER (WHERE side = 'deduction'), 0) INTO earned, taken
    FROM payslip_line WHERE tenant_id = NEW.tenant_id AND payslip_id = NEW.id;
  IF EXISTS (SELECT 1 FROM payslip WHERE tenant_id = NEW.tenant_id AND id = NEW.id AND (gross, deductions) IS DISTINCT FROM (earned, taken)) THEN
    RAISE EXCEPTION 'The lines of payslip % do not add up', NEW.id;
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER check_payslip AFTER INSERT ON payslip DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_payslip();

-- A payment of salaries is exactly the payslips it pays.
CREATE FUNCTION check_salary_payment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  payment staff_payment;
  paid numeric;
BEGIN
  SELECT * INTO payment FROM staff_payment WHERE tenant_id = NEW.tenant_id
    AND id = (CASE TG_TABLE_NAME WHEN 'payslip' THEN to_jsonb(NEW) ->> 'payment_id' ELSE to_jsonb(NEW) ->> 'id' END)::uuid;
  IF payment.id IS NULL OR payment.kind <> 'salary' AND TG_TABLE_NAME <> 'payslip' THEN
    RETURN NULL;
  END IF;
  SELECT coalesce(sum(net), 0) INTO paid FROM payslip
    WHERE tenant_id = NEW.tenant_id AND payment_id = payment.id AND pay_run_id = payment.pay_run_id;
  IF paid <> (CASE WHEN payment.is_cancelled THEN 0 ELSE payment.amount END) THEN
    RAISE EXCEPTION 'Payment % does not fit its payslips', payment.id;
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER check_salary_payment AFTER INSERT OR UPDATE ON staff_payment DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_salary_payment();
CREATE CONSTRAINT TRIGGER check_salary_payment AFTER UPDATE ON payslip DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_salary_payment();

-- Only owners get these rights. They can give them to other roles.
ALTER TABLE tenant NO FORCE ROW LEVEL SECURITY;
DO $$
DECLARE
  company uuid;
  nobody constant uuid := '00000000-0000-0000-0000-000000000000';
BEGIN
  FOR company IN SELECT id FROM tenant LOOP
    PERFORM set_config('app.tenant_id', company::text, true),
      set_config('app.user_id', nobody::text, true),
      set_config('app.request_id', 'migration:payroll', true);
    UPDATE role SET permissions = permissions || ARRAY['payroll.view', 'payroll.manage', 'payroll.approve'] WHERE code = 'owner';
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true), set_config('app.user_id', '', true);
END
$$;
ALTER TABLE tenant FORCE ROW LEVEL SECURITY;
