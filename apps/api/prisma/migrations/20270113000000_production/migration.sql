-- Recipes, making goods in one step, and production orders. See docs/adr/0031-production.md.
-- Quantities are in the item's own unit. What an order has cost and not delivered yet is work in progress.

-- No row: the company has not switched this part on.
CREATE TABLE production_setting (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  is_on boolean NOT NULL,
  row_version integer NOT NULL DEFAULT 1,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX production_setting_tenant_id_id_key ON production_setting (tenant_id, id);
CREATE UNIQUE INDEX production_setting_tenant_id_key ON production_setting (tenant_id);

-- 'make': materials become the item. 'apart': the item becomes its parts.
CREATE TABLE recipe (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('make', 'apart')),
  item_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  name text NOT NULL,
  -- The newest version, which new work uses.
  version_no integer NOT NULL DEFAULT 1,
  is_active boolean NOT NULL DEFAULT true,
  row_version integer NOT NULL DEFAULT 1,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX recipe_tenant_id_id_key ON recipe (tenant_id, id);
CREATE UNIQUE INDEX recipe_name_key ON recipe (tenant_id, lower(name));

CREATE TABLE recipe_version (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  recipe_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, recipe_id) REFERENCES recipe (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  version_no integer NOT NULL CHECK (version_no > 0),
  unit_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, unit_id) REFERENCES unit (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  unit_quantity numeric(18,3) NOT NULL CHECK (unit_quantity > 0),
  quantity numeric(18,3) NOT NULL CHECK (quantity > 0),
  -- Own labour and machines for one finished unit. Empty: not counted.
  work_rate numeric(18,4) CHECK (work_rate > 0),
  notes text,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX recipe_version_tenant_id_id_key ON recipe_version (tenant_id, id);
CREATE UNIQUE INDEX recipe_version_tenant_id_recipe_id_version_no_key ON recipe_version (tenant_id, recipe_id, version_no);

CREATE TABLE recipe_line (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  version_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, version_id) REFERENCES recipe_version (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  line_no integer NOT NULL,
  role text NOT NULL CHECK (role IN ('material', 'byproduct', 'part')),
  item_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  unit_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, unit_id) REFERENCES unit (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  unit_quantity numeric(18,3) NOT NULL CHECK (unit_quantity > 0),
  quantity numeric(18,3) NOT NULL CHECK (quantity > 0),
  -- Materials: how much more is used than the quantity says, in percent.
  waste numeric(5,2) NOT NULL DEFAULT 0 CHECK (waste BETWEEN 0 AND 100),
  -- By-products: what one unit is worth.
  rate numeric(18,4) CHECK (rate >= 0),
  -- Parts: their share of the cost, in percent.
  share numeric(5,2) CHECK (share BETWEEN 0 AND 100),
  CHECK ((role = 'byproduct') = (rate IS NOT NULL)),
  CHECK ((role = 'part') = (share IS NOT NULL)),
  CHECK (role = 'material' OR waste = 0)
);
CREATE UNIQUE INDEX recipe_line_tenant_id_id_key ON recipe_line (tenant_id, id);
CREATE UNIQUE INDEX recipe_line_tenant_id_version_id_line_no_key ON recipe_line (tenant_id, version_id, line_no);
CREATE UNIQUE INDEX recipe_line_tenant_id_version_id_item_id_key ON recipe_line (tenant_id, version_id, item_id);

CREATE TABLE production_order (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  recipe_version_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, recipe_version_id) REFERENCES recipe_version (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  item_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  warehouse_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouse (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  order_date date NOT NULL,
  due_date date,
  unit_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, unit_id) REFERENCES unit (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  unit_quantity numeric(18,3) NOT NULL CHECK (unit_quantity > 0),
  quantity numeric(18,3) NOT NULL CHECK (quantity > 0),
  work_rate numeric(18,4) CHECK (work_rate > 0),
  notes text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'released', 'started', 'closed', 'cancelled')),
  row_version integer NOT NULL DEFAULT 1,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX production_order_tenant_id_id_key ON production_order (tenant_id, id);
CREATE INDEX production_order_status_idx ON production_order (tenant_id, status);

-- The recipe, copied to the order and adjusted there.
CREATE TABLE production_order_line (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  order_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, order_id) REFERENCES production_order (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  line_no integer NOT NULL,
  role text NOT NULL CHECK (role IN ('material', 'byproduct')),
  item_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  quantity numeric(18,3) NOT NULL CHECK (quantity >= 0),
  rate numeric(18,4) CHECK (rate >= 0),
  CHECK ((role = 'byproduct') = (rate IS NOT NULL))
);
CREATE UNIQUE INDEX production_order_line_tenant_id_id_key ON production_order_line (tenant_id, id);
CREATE UNIQUE INDEX production_order_line_tenant_id_order_id_line_no_key ON production_order_line (tenant_id, order_id, line_no);
CREATE UNIQUE INDEX production_order_line_tenant_id_order_id_item_id_key ON production_order_line (tenant_id, order_id, item_id);
CREATE INDEX production_order_line_item_idx ON production_order_line (tenant_id, item_id);

-- What happened, and what it was worth. Without an order: goods made or taken apart in one step.
CREATE TABLE production_entry (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('make', 'apart', 'order')),
  order_id uuid,
  FOREIGN KEY (tenant_id, order_id) REFERENCES production_order (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  recipe_version_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, recipe_version_id) REFERENCES recipe_version (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  warehouse_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouse (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  entry_date date NOT NULL,
  notes text,
  -- Materials used less materials brought back.
  material_value numeric(18,2) NOT NULL,
  work_value numeric(18,2) NOT NULL DEFAULT 0 CHECK (work_value >= 0),
  goods_value numeric(18,2) NOT NULL DEFAULT 0 CHECK (goods_value >= 0),
  byproduct_value numeric(18,2) NOT NULL DEFAULT 0 CHECK (byproduct_value >= 0),
  -- Below zero when materials came back after all their cost had gone to the goods.
  loss_value numeric(18,2) NOT NULL DEFAULT 0,
  -- Goods that were spoiled, in the unit of the finished item.
  lost_quantity numeric(18,3) NOT NULL DEFAULT 0 CHECK (lost_quantity >= 0),
  closes_order boolean NOT NULL DEFAULT false,
  is_cancelled boolean NOT NULL DEFAULT false,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  CHECK ((kind = 'order') = (order_id IS NOT NULL)),
  CHECK (kind = 'order' OR NOT closes_order),
  CHECK (closes_order OR (loss_value = 0 AND lost_quantity = 0)),
  -- Nothing made in one step stays in work in progress.
  CHECK (kind = 'order' OR material_value + work_value = goods_value + byproduct_value)
);
CREATE UNIQUE INDEX production_entry_tenant_id_id_key ON production_entry (tenant_id, id);
CREATE INDEX production_entry_order_idx ON production_entry (tenant_id, order_id);

CREATE TABLE production_entry_line (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  entry_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, entry_id) REFERENCES production_entry (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  line_no integer NOT NULL,
  -- 'returned': a material that was not needed. 'product': finished goods, or the parts of something taken apart.
  role text NOT NULL CHECK (role IN ('material', 'returned', 'product', 'byproduct')),
  item_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  batch_id uuid,
  FOREIGN KEY (tenant_id, batch_id) REFERENCES batch (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  quantity numeric(18,3) NOT NULL CHECK (quantity > 0),
  value numeric(18,2) NOT NULL
);
CREATE UNIQUE INDEX production_entry_line_tenant_id_id_key ON production_entry_line (tenant_id, id);
CREATE UNIQUE INDEX production_entry_line_tenant_id_entry_id_line_no_key ON production_entry_line (tenant_id, entry_id, line_no);
CREATE INDEX production_entry_line_item_idx ON production_entry_line (tenant_id, item_id, batch_id);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['production_setting', 'recipe', 'recipe_version', 'recipe_line', 'production_order',
    'production_order_line', 'production_entry', 'production_entry_line'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I
      USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO erp_app', t);
    IF t NOT LIKE '%\_line' THEN
      EXECUTE format('CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON %I
        FOR EACH ROW EXECUTE FUNCTION write_audit_event(''tenant_id'')', t);
    END IF;
  END LOOP;
END
$$;
GRANT UPDATE (is_on, row_version) ON production_setting TO erp_app;
GRANT UPDATE (name, version_no, is_active, row_version) ON recipe TO erp_app;
GRANT UPDATE (recipe_version_id, item_id, warehouse_id, order_date, due_date, unit_id, unit_quantity, quantity, work_rate, notes,
  status, row_version) ON production_order TO erp_app;
GRANT UPDATE (is_cancelled) ON production_entry TO erp_app;
-- The plan of a draft is written again as a whole.
GRANT DELETE ON production_order_line TO erp_app;

CREATE TRIGGER keep_document_state BEFORE UPDATE ON production_entry
  FOR EACH ROW EXECUTE FUNCTION keep_document_state();

-- The plan can change only in a draft, and an order goes through its stages in order.
CREATE FUNCTION keep_production_order() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> OLD.status AND NOT (OLD.status, NEW.status) IN (('draft', 'released'), ('draft', 'cancelled'),
      ('released', 'started'), ('released', 'cancelled'), ('started', 'closed'),
      -- Back again when an entry is cancelled.
      ('started', 'released'), ('closed', 'started')) THEN
    RAISE EXCEPTION 'RULE:production_stage this order is %', OLD.status;
  END IF;
  IF OLD.status <> 'draft' AND (NEW.recipe_version_id, NEW.item_id, NEW.warehouse_id, NEW.order_date, NEW.due_date, NEW.unit_id,
      NEW.unit_quantity, NEW.quantity, NEW.work_rate, NEW.notes) IS DISTINCT FROM (OLD.recipe_version_id, OLD.item_id, OLD.warehouse_id,
      OLD.order_date, OLD.due_date, OLD.unit_id, OLD.unit_quantity, OLD.quantity, OLD.work_rate, OLD.notes) THEN
    RAISE EXCEPTION 'RULE:production_stage the plan of this order is fixed';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER keep_production_order BEFORE UPDATE ON production_order
  FOR EACH ROW EXECUTE FUNCTION keep_production_order();

CREATE FUNCTION keep_production_plan() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  l production_order_line := coalesce(NEW, OLD);
BEGIN
  IF (SELECT status FROM production_order WHERE tenant_id = l.tenant_id AND id = l.order_id) IS DISTINCT FROM 'draft' THEN
    RAISE EXCEPTION 'RULE:production_stage the plan of this order is fixed';
  END IF;
  RETURN l;
END
$$;
CREATE TRIGGER keep_production_plan BEFORE INSERT OR DELETE ON production_order_line
  FOR EACH ROW EXECUTE FUNCTION keep_production_plan();

-- What an order has cost and not delivered yet.
CREATE FUNCTION production_wip(tenant uuid, production uuid) RETURNS numeric
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT coalesce(sum(material_value + work_value - goods_value - byproduct_value - loss_value), 0) FROM production_entry
  WHERE tenant_id = tenant AND order_id = production AND NOT is_cancelled
$$;

-- Checked at commit: work in progress belongs to started orders only.
CREATE FUNCTION check_production_order() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  production uuid;
  stage text;
BEGIN
  production := CASE TG_TABLE_NAME WHEN 'production_order' THEN to_jsonb(NEW) ->> 'id' ELSE to_jsonb(NEW) ->> 'order_id' END;
  IF production IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT status INTO stage FROM production_order WHERE tenant_id = NEW.tenant_id AND id = production;
  IF stage <> 'started' AND production_wip(NEW.tenant_id, production) <> 0 THEN
    RAISE EXCEPTION 'Order % is % and still has work in progress', production, stage;
  END IF;
  IF stage IN ('draft', 'released', 'cancelled') AND EXISTS (SELECT 1 FROM production_entry
      WHERE tenant_id = NEW.tenant_id AND order_id = production AND NOT is_cancelled) THEN
    RAISE EXCEPTION 'Order % is % and has entries', production, stage;
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER check_production_order AFTER INSERT OR UPDATE ON production_order
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_production_order();
CREATE CONSTRAINT TRIGGER check_production_order AFTER INSERT OR UPDATE ON production_entry
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_production_order();

-- As before, and recipes keep quantities in the item's own unit too.
CREATE OR REPLACE FUNCTION keep_item_unit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.unit_id, NEW.kind, NEW.track_batch) IS DISTINCT FROM (OLD.unit_id, OLD.kind, OLD.track_batch)
    AND (EXISTS (SELECT 1 FROM stock_movement WHERE tenant_id = OLD.tenant_id AND item_id = OLD.id)
      OR EXISTS (SELECT 1 FROM purchase_order_line WHERE tenant_id = OLD.tenant_id AND item_id = OLD.id)
      OR EXISTS (SELECT 1 FROM recipe WHERE tenant_id = OLD.tenant_id AND item_id = OLD.id)
      OR EXISTS (SELECT 1 FROM recipe_line WHERE tenant_id = OLD.tenant_id AND item_id = OLD.id)
      OR EXISTS (SELECT 1 FROM production_order_line WHERE tenant_id = OLD.tenant_id AND item_id = OLD.id)) THEN
    RAISE EXCEPTION 'RULE:item_in_use this item has stock entries';
  END IF;
  RETURN NEW;
END
$$;

ALTER TABLE tenant NO FORCE ROW LEVEL SECURITY;
DO $$
DECLARE
  company uuid;
  nobody constant uuid := '00000000-0000-0000-0000-000000000000';
BEGIN
  FOR company IN SELECT id FROM tenant LOOP
    PERFORM set_config('app.tenant_id', company::text, true),
      set_config('app.user_id', nobody::text, true),
      set_config('app.request_id', 'migration:production', true);
    UPDATE role SET permissions = permissions || ARRAY['production.view', 'production.manage', 'production.recipes'] WHERE code IN ('owner', 'manager');
    UPDATE role SET permissions = permissions || ARRAY['production.view', 'production.manage'] WHERE code = 'warehouse';
    UPDATE role SET permissions = permissions || ARRAY['production.view'] WHERE code IN ('accountant', 'purchase', 'auditor');
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true), set_config('app.user_id', '', true);
END
$$;
ALTER TABLE tenant FORCE ROW LEVEL SECURITY;
