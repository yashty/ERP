-- Shelves in a warehouse, and a minimum stock for each warehouse. See docs/adr/0029-shelves.md.
-- A shelf holds a quantity and never a value. What is in the warehouse and on no shelf is "unsorted":
-- it is worked out as the difference, so documents need not know about shelves.

CREATE TABLE shelf (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  warehouse_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouse (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  code text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  row_version integer NOT NULL DEFAULT 1,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX shelf_tenant_id_id_key ON shelf (tenant_id, id);
CREATE UNIQUE INDEX shelf_tenant_id_warehouse_id_id_key ON shelf (tenant_id, warehouse_id, id);
CREATE UNIQUE INDEX shelf_tenant_id_warehouse_id_code_key ON shelf (tenant_id, warehouse_id, code);

CREATE TABLE shelf_movement (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  seq bigserial NOT NULL,
  warehouse_id uuid NOT NULL,
  shelf_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, warehouse_id, shelf_id) REFERENCES shelf (tenant_id, warehouse_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  item_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  batch_id uuid,
  FOREIGN KEY (tenant_id, batch_id) REFERENCES batch (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  quantity numeric(18,3) NOT NULL CHECK (quantity <> 0),
  -- 'shelf_move', 'stock_count', or the document that took the goods.
  source_type text NOT NULL,
  source_id uuid NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX shelf_movement_tenant_id_id_key ON shelf_movement (tenant_id, id);
CREATE INDEX shelf_movement_warehouse_idx ON shelf_movement (tenant_id, warehouse_id, seq);

CREATE TABLE shelf_position (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  warehouse_id uuid NOT NULL,
  shelf_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, warehouse_id, shelf_id) REFERENCES shelf (tenant_id, warehouse_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  item_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  batch_id uuid,
  FOREIGN KEY (tenant_id, batch_id) REFERENCES batch (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  quantity numeric(18,3) NOT NULL
);
CREATE UNIQUE INDEX shelf_position_tenant_id_id_key ON shelf_position (tenant_id, id);
CREATE UNIQUE INDEX shelf_position_place_key
  ON shelf_position (tenant_id, item_id, shelf_id, (coalesce(batch_id, '00000000-0000-0000-0000-000000000000'::uuid)));
CREATE INDEX shelf_position_shelf_idx ON shelf_position (tenant_id, shelf_id);

CREATE TABLE warehouse_level (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  item_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  warehouse_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouse (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  minimum numeric(18,3) NOT NULL CHECK (minimum > 0),
  -- Bring the stock up to this when it falls under the minimum.
  fill_to numeric(18,3) NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  CHECK (fill_to >= minimum)
);
CREATE UNIQUE INDEX warehouse_level_tenant_id_id_key ON warehouse_level (tenant_id, id);
CREATE UNIQUE INDEX warehouse_level_tenant_id_item_id_warehouse_id_key ON warehouse_level (tenant_id, item_id, warehouse_id);

-- A line of a count is about one shelf. Empty: unsorted goods, or a warehouse without shelves.
ALTER TABLE stock_count_line
  ADD COLUMN shelf_id uuid,
  ADD CONSTRAINT stock_count_line_tenant_id_shelf_id_fkey FOREIGN KEY (tenant_id, shelf_id)
    REFERENCES shelf (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE stock_count ADD COLUMN by_shelf boolean NOT NULL DEFAULT false;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['shelf', 'shelf_movement', 'shelf_position', 'warehouse_level'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I
      USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
    EXECUTE format('GRANT SELECT ON %I TO erp_app', t);
    -- Movements say who and when themselves, and positions follow them.
    IF t IN ('shelf', 'warehouse_level') THEN
      EXECUTE format('CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON %I
        FOR EACH ROW EXECUTE FUNCTION write_audit_event(''tenant_id'')', t);
    END IF;
  END LOOP;
END
$$;
GRANT INSERT ON shelf, shelf_movement, warehouse_level TO erp_app;
GRANT USAGE ON SEQUENCE shelf_movement_seq_seq TO erp_app;
GRANT UPDATE (code, is_active, row_version) ON shelf TO erp_app;
GRANT UPDATE (minimum, fill_to) ON warehouse_level TO erp_app;
GRANT DELETE ON warehouse_level TO erp_app;

-- Keeps the quantity on each shelf, and never lets the shelves hold more than the warehouse does.
CREATE FUNCTION apply_shelf_movement() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  here numeric;
  left_over numeric;
BEGIN
  -- Whoever changes the stock of this place holds the same row, so the two take turns.
  SELECT quantity INTO here FROM stock_position WHERE tenant_id = NEW.tenant_id AND item_id = NEW.item_id
    AND warehouse_id = NEW.warehouse_id AND batch_id IS NOT DISTINCT FROM NEW.batch_id FOR UPDATE;
  IF NEW.quantity > 0 THEN
    PERFORM 1 FROM shelf WHERE tenant_id = NEW.tenant_id AND id = NEW.shelf_id AND is_active FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'RULE:shelf_off this shelf is switched off';
    END IF;
  END IF;
  INSERT INTO shelf_position AS p (id, tenant_id, warehouse_id, shelf_id, item_id, batch_id, quantity)
    VALUES (gen_random_uuid(), NEW.tenant_id, NEW.warehouse_id, NEW.shelf_id, NEW.item_id, NEW.batch_id, NEW.quantity)
    ON CONFLICT (tenant_id, item_id, shelf_id, (coalesce(batch_id, '00000000-0000-0000-0000-000000000000'::uuid)))
    DO UPDATE SET quantity = p.quantity + NEW.quantity
    RETURNING quantity INTO left_over;
  IF left_over < 0 THEN
    RAISE EXCEPTION 'RULE:not_on_shelf % would be left on the shelf', left_over;
  END IF;
  IF NEW.quantity > 0 AND (SELECT sum(quantity) FROM shelf_position WHERE tenant_id = NEW.tenant_id AND item_id = NEW.item_id
      AND warehouse_id = NEW.warehouse_id AND batch_id IS NOT DISTINCT FROM NEW.batch_id) > greatest(coalesce(here, 0), 0) THEN
    RAISE EXCEPTION 'RULE:not_on_shelf there are not that many unsorted';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION apply_shelf_movement() FROM PUBLIC;
CREATE TRIGGER apply_shelf_movement AFTER INSERT ON shelf_movement
  FOR EACH ROW EXECUTE FUNCTION apply_shelf_movement();

-- Goods that leave the warehouse come from the unsorted ones first, then from the shelves in order of their names.
-- The name sorts after apply_stock_movement, so the new stock is already known here.
CREATE FUNCTION take_from_shelves() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  too_much numeric;
  place record;
  part numeric;
BEGIN
  SELECT coalesce(sum(quantity), 0) INTO too_much FROM shelf_position WHERE tenant_id = NEW.tenant_id AND item_id = NEW.item_id
    AND warehouse_id = NEW.warehouse_id AND batch_id IS NOT DISTINCT FROM NEW.batch_id;
  IF too_much = 0 THEN
    RETURN NULL;
  END IF;
  too_much := too_much - (SELECT greatest(quantity, 0) FROM stock_position WHERE tenant_id = NEW.tenant_id AND item_id = NEW.item_id
    AND warehouse_id = NEW.warehouse_id AND batch_id IS NOT DISTINCT FROM NEW.batch_id);
  FOR place IN SELECT p.shelf_id, p.quantity FROM shelf_position p JOIN shelf s ON s.tenant_id = p.tenant_id AND s.id = p.shelf_id
      WHERE p.tenant_id = NEW.tenant_id AND p.item_id = NEW.item_id AND p.warehouse_id = NEW.warehouse_id
        AND p.batch_id IS NOT DISTINCT FROM NEW.batch_id AND p.quantity > 0 ORDER BY s.code COLLATE "C" LOOP
    EXIT WHEN too_much <= 0;
    part := least(place.quantity, too_much);
    INSERT INTO shelf_movement (id, tenant_id, warehouse_id, shelf_id, item_id, batch_id, quantity, source_type, source_id, created_by)
      VALUES (gen_random_uuid(), NEW.tenant_id, NEW.warehouse_id, place.shelf_id, NEW.item_id, NEW.batch_id, -part,
        NEW.source_type, NEW.source_id, NEW.created_by);
    too_much := too_much - part;
  END LOOP;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION take_from_shelves() FROM PUBLIC;
CREATE TRIGGER take_from_shelves AFTER INSERT ON stock_movement
  FOR EACH ROW WHEN (NEW.quantity < 0) EXECUTE FUNCTION take_from_shelves();

CREATE FUNCTION keep_shelf_with_goods() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM shelf_position WHERE tenant_id = OLD.tenant_id AND shelf_id = OLD.id AND quantity > 0) THEN
    RAISE EXCEPTION 'RULE:shelf_not_empty there are goods on this shelf';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER keep_shelf_with_goods BEFORE UPDATE OF is_active ON shelf
  FOR EACH ROW WHEN (OLD.is_active AND NOT NEW.is_active) EXECUTE FUNCTION keep_shelf_with_goods();
