-- Pick lists and boxes. See docs/adr/0030-picking-and-packing.md.
-- A pick list keeps goods for its orders. Stock changes only with the invoice or delivery.

CREATE TABLE pick_list (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  warehouse_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouse (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'cancelled')),
  row_version integer NOT NULL DEFAULT 1,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX pick_list_tenant_id_id_key ON pick_list (tenant_id, id);
CREATE INDEX pick_list_status_idx ON pick_list (tenant_id, status);

CREATE TABLE pick_line (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  pick_list_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, pick_list_id) REFERENCES pick_list (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  order_line_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, order_line_id) REFERENCES sales_order_line (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  item_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  warehouse_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouse (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  batch_id uuid,
  FOREIGN KEY (tenant_id, batch_id) REFERENCES batch (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  -- Where to take them. Empty: the goods are on no shelf.
  shelf_id uuid,
  FOREIGN KEY (tenant_id, shelf_id) REFERENCES shelf (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  -- All in the item's own unit.
  quantity numeric(18,3) NOT NULL CHECK (quantity >= 0),
  picked numeric(18,3) NOT NULL DEFAULT 0,
  -- What nobody else may have now: all of it while picking, then what was picked, then nothing once it is sent.
  kept numeric(18,3) NOT NULL,
  short_reason text CHECK (short_reason IN ('not_found', 'damaged', 'later')),
  picked_at timestamptz(3),
  picked_by uuid,
  CHECK (picked BETWEEN 0 AND quantity),
  CHECK (kept BETWEEN 0 AND quantity)
);
CREATE UNIQUE INDEX pick_line_tenant_id_id_key ON pick_line (tenant_id, id);
CREATE INDEX pick_line_list_idx ON pick_line (tenant_id, pick_list_id);
CREATE INDEX pick_line_order_line_idx ON pick_line (tenant_id, order_line_id);
CREATE INDEX pick_line_kept_idx ON pick_line (tenant_id, item_id, warehouse_id) WHERE kept > 0;

CREATE TABLE package (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  pick_list_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, pick_list_id) REFERENCES pick_list (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  order_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, order_id) REFERENCES sales_order (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  box_no integer NOT NULL CHECK (box_no > 0),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX package_tenant_id_id_key ON package (tenant_id, id);
CREATE UNIQUE INDEX package_tenant_id_pick_list_id_order_id_box_no_key ON package (tenant_id, pick_list_id, order_id, box_no);

CREATE TABLE package_line (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  package_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, package_id) REFERENCES package (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  pick_line_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, pick_line_id) REFERENCES pick_line (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  quantity numeric(18,3) NOT NULL CHECK (quantity > 0)
);
CREATE UNIQUE INDEX package_line_tenant_id_id_key ON package_line (tenant_id, id);
CREATE UNIQUE INDEX package_line_tenant_id_package_id_pick_line_id_key ON package_line (tenant_id, package_id, pick_line_id);
CREATE INDEX package_line_pick_line_idx ON package_line (tenant_id, pick_line_id);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['pick_list', 'pick_line', 'package', 'package_line'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I
      USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO erp_app', t);
  END LOOP;
END
$$;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON pick_list
  FOR EACH ROW EXECUTE FUNCTION write_audit_event('tenant_id');
GRANT UPDATE (status, row_version) ON pick_list TO erp_app;
GRANT UPDATE (quantity, picked, kept, short_reason, picked_at, picked_by) ON pick_line TO erp_app;
-- A line that was planned and not picked can be planned again. Boxes are packed again as a whole.
GRANT DELETE ON pick_line, package, package_line TO erp_app;

-- Goods that are off the shelf and not sent yet.
CREATE FUNCTION picked_waiting(tenant uuid, item uuid, warehouse uuid, batch uuid) RETURNS numeric
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT coalesce(sum(least(picked, kept)), 0) FROM pick_line
  WHERE tenant_id = tenant AND item_id = item AND warehouse_id = warehouse AND batch_id IS NOT DISTINCT FROM batch AND kept > 0
$$;

-- All goods that nobody else may have now, picked or not.
CREATE FUNCTION kept_for_orders(tenant uuid, item uuid, warehouse uuid, batch uuid) RETURNS numeric
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT coalesce(sum(kept), 0) FROM pick_line
  WHERE tenant_id = tenant AND item_id = item AND warehouse_id = warehouse AND batch_id IS NOT DISTINCT FROM batch AND kept > 0
$$;

-- Nobody can keep or pick goods that are not there, or that someone else has.
CREATE FUNCTION check_pick_line() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  here numeric;
  waiting numeric;
  on_shelves numeric;
BEGIN
  -- Whoever changes the stock of this place holds the same row, so the two take turns.
  SELECT quantity INTO here FROM stock_position WHERE tenant_id = NEW.tenant_id AND item_id = NEW.item_id
    AND warehouse_id = NEW.warehouse_id AND batch_id IS NOT DISTINCT FROM NEW.batch_id FOR UPDATE;
  IF NEW.kept > 0 AND kept_for_orders(NEW.tenant_id, NEW.item_id, NEW.warehouse_id, NEW.batch_id) > coalesce(here, 0) THEN
    RAISE EXCEPTION 'RULE:kept_for_orders there are not that many free';
  END IF;
  waiting := picked_waiting(NEW.tenant_id, NEW.item_id, NEW.warehouse_id, NEW.batch_id);
  IF waiting > 0 AND NEW.picked > 0 THEN
    SELECT coalesce(sum(quantity), 0) INTO on_shelves FROM shelf_position WHERE tenant_id = NEW.tenant_id AND item_id = NEW.item_id
      AND warehouse_id = NEW.warehouse_id AND batch_id IS NOT DISTINCT FROM NEW.batch_id;
    IF on_shelves + waiting > coalesce(here, 0) THEN
      RAISE EXCEPTION 'RULE:not_on_shelf there are not that many unsorted';
    END IF;
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION check_pick_line() FROM PUBLIC;
CREATE TRIGGER check_pick_line AFTER INSERT OR UPDATE OF quantity, picked, kept ON pick_line
  FOR EACH ROW EXECUTE FUNCTION check_pick_line();

-- Goods kept for an order cannot leave with another document. The name sorts after apply_stock_movement.
CREATE FUNCTION keep_picked_goods() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  kept_here numeric := kept_for_orders(NEW.tenant_id, NEW.item_id, NEW.warehouse_id, NEW.batch_id);
BEGIN
  IF kept_here > 0 AND kept_here > (SELECT quantity FROM stock_position WHERE tenant_id = NEW.tenant_id AND item_id = NEW.item_id
      AND warehouse_id = NEW.warehouse_id AND batch_id IS NOT DISTINCT FROM NEW.batch_id) THEN
    RAISE EXCEPTION 'RULE:kept_for_orders % are kept for orders', kept_here;
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION keep_picked_goods() FROM PUBLIC;
CREATE TRIGGER keep_picked_goods AFTER INSERT ON stock_movement
  FOR EACH ROW WHEN (NEW.quantity < 0) EXECUTE FUNCTION keep_picked_goods();

-- As before, but goods that wait in the packing area are neither unsorted nor on a shelf.
CREATE OR REPLACE FUNCTION apply_shelf_movement() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  here numeric;
  left_over numeric;
BEGIN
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
      AND warehouse_id = NEW.warehouse_id AND batch_id IS NOT DISTINCT FROM NEW.batch_id)
      + picked_waiting(NEW.tenant_id, NEW.item_id, NEW.warehouse_id, NEW.batch_id) > greatest(coalesce(here, 0), 0) THEN
    RAISE EXCEPTION 'RULE:not_on_shelf there are not that many unsorted';
  END IF;
  RETURN NULL;
END
$$;

CREATE OR REPLACE FUNCTION take_from_shelves() RETURNS trigger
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
  too_much := too_much + picked_waiting(NEW.tenant_id, NEW.item_id, NEW.warehouse_id, NEW.batch_id)
    - (SELECT greatest(quantity, 0) FROM stock_position WHERE tenant_id = NEW.tenant_id AND item_id = NEW.item_id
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

-- Boxes hold no more than was picked.
CREATE FUNCTION check_package_line() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF (SELECT sum(quantity) FROM package_line WHERE tenant_id = NEW.tenant_id AND pick_line_id = NEW.pick_line_id)
      > (SELECT picked FROM pick_line WHERE tenant_id = NEW.tenant_id AND id = NEW.pick_line_id FOR UPDATE) THEN
    RAISE EXCEPTION 'RULE:more_than_picked more goods in boxes than were picked';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION check_package_line() FROM PUBLIC;
CREATE TRIGGER check_package_line AFTER INSERT ON package_line
  FOR EACH ROW EXECUTE FUNCTION check_package_line();

-- People who may send goods or change orders today may pick and see picking.
ALTER TABLE tenant NO FORCE ROW LEVEL SECURITY;
DO $$
DECLARE
  company uuid;
  nobody constant uuid := '00000000-0000-0000-0000-000000000000';
BEGIN
  FOR company IN SELECT id FROM tenant LOOP
    PERFORM set_config('app.tenant_id', company::text, true),
      set_config('app.user_id', nobody::text, true),
      set_config('app.request_id', 'migration:picking', true);
    UPDATE role SET permissions = permissions || ARRAY['picking.view', 'picking.manage'] WHERE code IN ('owner', 'manager', 'warehouse');
    UPDATE role SET permissions = permissions || ARRAY['picking.view'] WHERE code IN ('accountant', 'sales', 'auditor');
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true), set_config('app.user_id', '', true);
END
$$;
ALTER TABLE tenant FORCE ROW LEVEL SECURITY;
