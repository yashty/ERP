-- Work done outside (docs/adr/0032-job-work.md). Goods that are with a job worker stay in our stock, in a place named after them.

-- A place of the system, like the one for goods on the way: never offered as a warehouse.
ALTER TABLE warehouse
  ADD COLUMN job_worker_id uuid,
  ADD FOREIGN KEY (tenant_id, job_worker_id) REFERENCES party (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT warehouse_job_worker CHECK (job_worker_id IS NULL OR is_transit);
CREATE UNIQUE INDEX warehouse_tenant_id_job_worker_id_key ON warehouse (tenant_id, job_worker_id);

-- Goods sent out -----------------------------------------------------------------------

CREATE TABLE job_work_challan (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  party_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, party_id) REFERENCES party (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  -- Where the goods are now.
  place_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, place_id) REFERENCES warehouse (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  warehouse_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouse (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  -- Empty: the main GSTIN.
  gst_registration_id uuid,
  FOREIGN KEY (tenant_id, gst_registration_id) REFERENCES gst_registration (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  challan_date date NOT NULL,
  -- The goods should be back by the end of this day. Empty without GST.
  last_day date,
  rule_set text,
  inter_state boolean NOT NULL DEFAULT false,
  -- Names and addresses as printed.
  sender jsonb NOT NULL,
  worker jsonb NOT NULL,
  total numeric(18,2) NOT NULL CHECK (total >= 0),
  notes text,
  is_cancelled boolean NOT NULL DEFAULT false,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  CHECK (last_day IS NULL OR last_day >= challan_date)
);
CREATE UNIQUE INDEX job_work_challan_tenant_id_id_key ON job_work_challan (tenant_id, id);
CREATE INDEX job_work_challan_place_idx ON job_work_challan (tenant_id, place_id, challan_date);

CREATE TABLE job_work_challan_line (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  challan_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, challan_id) REFERENCES job_work_challan (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  line_no integer NOT NULL,
  item_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  batch_id uuid,
  FOREIGN KEY (tenant_id, batch_id) REFERENCES batch (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  hsn_code text,
  quantity numeric(18,3) NOT NULL CHECK (quantity > 0),
  -- The value declared on the paper, not the cost in the books.
  price numeric(18,4) NOT NULL CHECK (price >= 0),
  amount numeric(18,2) NOT NULL CHECK (amount >= 0),
  gst_rate numeric(7,4) NOT NULL DEFAULT 0 CHECK (gst_rate >= 0),
  cess_rate numeric(7,4) NOT NULL DEFAULT 0 CHECK (cess_rate >= 0)
);
CREATE UNIQUE INDEX job_work_challan_line_tenant_id_id_key ON job_work_challan_line (tenant_id, id);
CREATE UNIQUE INDEX job_work_challan_line_tenant_id_challan_id_line_no_key ON job_work_challan_line (tenant_id, challan_id, line_no);
CREATE INDEX job_work_challan_line_item_idx ON job_work_challan_line (tenant_id, item_id, batch_id);

-- Goods that came back as they were ------------------------------------------------------

CREATE TABLE job_work_return (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  party_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, party_id) REFERENCES party (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  place_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, place_id) REFERENCES warehouse (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  warehouse_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouse (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  return_date date NOT NULL,
  -- The paper that the job worker sent with them, if any.
  worker_challan text,
  worker_challan_date date,
  notes text,
  is_cancelled boolean NOT NULL DEFAULT false,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  CHECK ((worker_challan IS NULL) = (worker_challan_date IS NULL))
);
CREATE UNIQUE INDEX job_work_return_tenant_id_id_key ON job_work_return (tenant_id, id);

CREATE TABLE job_work_return_line (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  return_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, return_id) REFERENCES job_work_return (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  line_no integer NOT NULL,
  challan_line_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, challan_line_id) REFERENCES job_work_challan_line (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  quantity numeric(18,3) NOT NULL CHECK (quantity > 0)
);
CREATE UNIQUE INDEX job_work_return_line_tenant_id_id_key ON job_work_return_line (tenant_id, id);
CREATE UNIQUE INDEX job_work_return_line_tenant_id_return_id_line_no_key ON job_work_return_line (tenant_id, return_id, line_no);
CREATE INDEX job_work_return_line_challan_line_idx ON job_work_return_line (tenant_id, challan_line_id);

-- Goods used in production ----------------------------------------------------------------

ALTER TABLE production_order
  -- The place of the job worker who makes the goods. Empty: made here.
  ADD COLUMN job_place_id uuid,
  ADD COLUMN job_nature text,
  ADD FOREIGN KEY (tenant_id, job_place_id) REFERENCES warehouse (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT production_order_job CHECK ((job_place_id IS NULL) = (job_nature IS NULL));
GRANT UPDATE (job_place_id, job_nature) ON production_order TO erp_app;
ALTER TABLE production_entry
  ADD COLUMN worker_challan text,
  ADD COLUMN worker_challan_date date,
  ADD CONSTRAINT production_entry_worker_challan CHECK ((worker_challan IS NULL) = (worker_challan_date IS NULL));

-- Which challans the used goods had gone out with. Below zero: put back after they were counted as used.
CREATE TABLE job_work_use (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  entry_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, entry_id) REFERENCES production_entry (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  challan_line_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, challan_line_id) REFERENCES job_work_challan_line (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  quantity numeric(18,3) NOT NULL CHECK (quantity <> 0)
);
CREATE UNIQUE INDEX job_work_use_tenant_id_id_key ON job_work_use (tenant_id, id);
CREATE INDEX job_work_use_entry_idx ON job_work_use (tenant_id, entry_id);
CREATE INDEX job_work_use_challan_line_idx ON job_work_use (tenant_id, challan_line_id);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['job_work_challan', 'job_work_challan_line', 'job_work_return', 'job_work_return_line', 'job_work_use'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I
      USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO erp_app', t);
    IF t IN ('job_work_challan', 'job_work_return') THEN
      EXECUTE format('CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON %I
        FOR EACH ROW EXECUTE FUNCTION write_audit_event(''tenant_id'')', t);
      EXECUTE format('CREATE TRIGGER keep_document_state BEFORE UPDATE ON %I
        FOR EACH ROW EXECUTE FUNCTION keep_document_state()', t);
      EXECUTE format('GRANT UPDATE (is_cancelled) ON %I TO erp_app', t);
    END IF;
  END LOOP;
END
$$;

-- What left the job worker again: brought back, or used for goods that they made.
CREATE FUNCTION job_work_used(tenant uuid, line uuid) RETURNS numeric
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT (SELECT coalesce(sum(l.quantity), 0) FROM job_work_return_line l
      JOIN job_work_return r ON r.tenant_id = l.tenant_id AND r.id = l.return_id AND NOT r.is_cancelled
      WHERE l.tenant_id = tenant AND l.challan_line_id = line)
    + (SELECT coalesce(sum(u.quantity), 0) FROM job_work_use u
      JOIN production_entry e ON e.tenant_id = u.tenant_id AND e.id = u.entry_id AND NOT e.is_cancelled
      WHERE u.tenant_id = tenant AND u.challan_line_id = line)
$$;

-- Checked at commit: no more comes back than was sent, and a cancelled challan has nothing out.
CREATE FUNCTION check_job_work_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  sent numeric;
  used numeric := job_work_used(NEW.tenant_id, NEW.challan_line_id);
  gone boolean;
BEGIN
  SELECT l.quantity, c.is_cancelled INTO sent, gone FROM job_work_challan_line l
    JOIN job_work_challan c ON c.tenant_id = l.tenant_id AND c.id = l.challan_id
    WHERE l.tenant_id = NEW.tenant_id AND l.id = NEW.challan_line_id;
  IF used < 0 OR used > sent OR (gone AND used <> 0) THEN
    RAISE EXCEPTION 'Challan line % has % of % used', NEW.challan_line_id, used, sent;
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER check_job_work_line AFTER INSERT ON job_work_return_line
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_job_work_line();
CREATE CONSTRAINT TRIGGER check_job_work_line AFTER INSERT ON job_work_use
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_job_work_line();

CREATE FUNCTION keep_used_challan() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.is_cancelled AND EXISTS (SELECT 1 FROM job_work_challan_line l
      WHERE l.tenant_id = NEW.tenant_id AND l.challan_id = NEW.id AND job_work_used(l.tenant_id, l.id) <> 0) THEN
    RAISE EXCEPTION 'RULE:has_later_documents some of these goods came back';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER keep_used_challan BEFORE UPDATE ON job_work_challan
  FOR EACH ROW EXECUTE FUNCTION keep_used_challan();

-- As before, and who makes the goods is part of the plan.
CREATE OR REPLACE FUNCTION keep_production_order() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> OLD.status AND NOT (OLD.status, NEW.status) IN (('draft', 'released'), ('draft', 'cancelled'),
      ('released', 'started'), ('released', 'cancelled'), ('started', 'closed'),
      -- Back again when an entry is cancelled.
      ('started', 'released'), ('closed', 'started')) THEN
    RAISE EXCEPTION 'RULE:production_stage this order is %', OLD.status;
  END IF;
  IF OLD.status <> 'draft' AND (NEW.recipe_version_id, NEW.item_id, NEW.warehouse_id, NEW.order_date, NEW.due_date, NEW.unit_id,
      NEW.unit_quantity, NEW.quantity, NEW.work_rate, NEW.notes, NEW.job_place_id, NEW.job_nature)
      IS DISTINCT FROM (OLD.recipe_version_id, OLD.item_id, OLD.warehouse_id,
      OLD.order_date, OLD.due_date, OLD.unit_id, OLD.unit_quantity, OLD.quantity, OLD.work_rate, OLD.notes, OLD.job_place_id, OLD.job_nature) THEN
    RAISE EXCEPTION 'RULE:production_stage the plan of this order is fixed';
  END IF;
  RETURN NEW;
END
$$;

-- The job worker's bill ---------------------------------------------------------------------

ALTER TABLE supplier_bill_line
  ADD COLUMN production_entry_id uuid,
  ADD FOREIGN KEY (tenant_id, production_entry_id) REFERENCES production_entry (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  DROP CONSTRAINT supplier_bill_line_kind_check,
  ADD CONSTRAINT supplier_bill_line_kind_check CHECK (kind IN ('receipt', 'goods', 'expense', 'work')),
  DROP CONSTRAINT supplier_bill_line_kind,
  ADD CONSTRAINT supplier_bill_line_kind CHECK ((kind = 'work') = (production_entry_id IS NOT NULL) AND CASE kind
    WHEN 'expense' THEN account_id IS NOT NULL AND item_id IS NULL
    WHEN 'receipt' THEN receipt_line_id IS NOT NULL AND item_id IS NOT NULL AND quantity IS NOT NULL
    ELSE item_id IS NOT NULL AND quantity IS NOT NULL AND receipt_line_id IS NULL END);
CREATE INDEX supplier_bill_line_production_entry_idx ON supplier_bill_line (tenant_id, production_entry_id);

CREATE FUNCTION keep_billed_work() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.is_cancelled AND EXISTS (SELECT 1 FROM supplier_bill_line l
      JOIN supplier_bill b ON b.tenant_id = l.tenant_id AND b.id = l.bill_id AND NOT b.is_cancelled
      WHERE l.tenant_id = NEW.tenant_id AND l.production_entry_id = NEW.id) THEN
    RAISE EXCEPTION 'RULE:has_later_documents the work of this entry is billed';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER keep_billed_work BEFORE UPDATE ON production_entry
  FOR EACH ROW EXECUTE FUNCTION keep_billed_work();
