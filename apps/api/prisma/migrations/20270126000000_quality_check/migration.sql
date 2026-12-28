-- Goods of some items are held on arrival until someone has checked them. They are in stock and in the books, but
-- nothing may take them: not a sale, a transfer, production or a correction. Triggers do the holding, so every way of
-- receiving goods is covered.
ALTER TABLE item ADD COLUMN check_on_arrival boolean NOT NULL DEFAULT false;

CREATE TABLE quality_check (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  source_type text NOT NULL,
  source_id uuid NOT NULL,
  movement_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, movement_id) REFERENCES stock_movement (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  item_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  warehouse_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouse (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  batch_id uuid,
  FOREIGN KEY (tenant_id, batch_id) REFERENCES batch (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  arrival_date date NOT NULL,
  quantity numeric(18,3) NOT NULL CHECK (quantity > 0),
  -- Not looked at yet, and found bad but still here. Kept by the trigger on quality_entry.
  pending numeric(18,3) NOT NULL CHECK (pending >= 0),
  rejected numeric(18,3) NOT NULL DEFAULT 0 CHECK (rejected >= 0),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX quality_check_tenant_id_id_key ON quality_check (tenant_id, id);
CREATE INDEX quality_check_held_idx ON quality_check (tenant_id, item_id, warehouse_id) WHERE pending + rejected > 0;
CREATE INDEX quality_check_movement_idx ON quality_check (tenant_id, movement_id);

-- Everything that happened to a check. Never changed.
CREATE TABLE quality_entry (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  check_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, check_id) REFERENCES quality_check (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('passed', 'rejected', 'returned', 'written_off', 'cancelled', 'restored')),
  pending_change numeric(18,3) NOT NULL,
  rejected_change numeric(18,3) NOT NULL,
  movement_id uuid,
  FOREIGN KEY (tenant_id, movement_id) REFERENCES stock_movement (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  note text CHECK (length(note) BETWEEN 1 AND 200),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  -- The app records only what a person found. The rest comes from stock movements.
  CHECK (kind IN ('passed', 'rejected') = (movement_id IS NULL))
);
CREATE UNIQUE INDEX quality_entry_tenant_id_id_key ON quality_entry (tenant_id, id);
CREATE INDEX quality_entry_check_idx ON quality_entry (tenant_id, check_id);
CREATE INDEX quality_entry_movement_idx ON quality_entry (tenant_id, movement_id) WHERE movement_id IS NOT NULL;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['quality_check', 'quality_entry'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I
      USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
    EXECUTE format('CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON %I
      FOR EACH ROW EXECUTE FUNCTION write_audit_event(''tenant_id'')', t);
  END LOOP;
END
$$;
GRANT SELECT ON quality_check TO erp_app;
GRANT SELECT, INSERT ON quality_entry TO erp_app;

CREATE FUNCTION apply_quality_entry() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  UPDATE quality_check SET pending = pending + NEW.pending_change, rejected = rejected + NEW.rejected_change
    WHERE tenant_id = NEW.tenant_id AND id = NEW.check_id;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION apply_quality_entry() FROM PUBLIC;
CREATE TRIGGER apply_quality_entry AFTER INSERT ON quality_entry
  FOR EACH ROW EXECUTE FUNCTION apply_quality_entry();

CREATE FUNCTION held_for_check(tenant uuid, item uuid, warehouse uuid, batch uuid) RETURNS numeric
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT coalesce(sum(pending + rejected), 0) FROM quality_check
  WHERE tenant_id = tenant AND item_id = item AND warehouse_id = warehouse AND batch_id IS NOT DISTINCT FROM batch
    AND pending + rejected > 0
$$;

-- All goods that nobody else may have now: kept for an order, or held for a check. Choosing batches, picking and
-- "free to sell" already ask this.
CREATE OR REPLACE FUNCTION kept_for_orders(tenant uuid, item uuid, warehouse uuid, batch uuid) RETURNS numeric
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT (SELECT coalesce(sum(kept), 0) FROM pick_line
      WHERE tenant_id = tenant AND item_id = item AND warehouse_id = warehouse AND batch_id IS NOT DISTINCT FROM batch AND kept > 0)
    + held_for_check(tenant, item, warehouse, batch)
$$;

CREATE OR REPLACE FUNCTION keep_picked_goods() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  kept_here numeric := kept_for_orders(NEW.tenant_id, NEW.item_id, NEW.warehouse_id, NEW.batch_id);
  held numeric;
BEGIN
  IF kept_here > 0 AND kept_here > (SELECT quantity FROM stock_position WHERE tenant_id = NEW.tenant_id AND item_id = NEW.item_id
      AND warehouse_id = NEW.warehouse_id AND batch_id IS NOT DISTINCT FROM NEW.batch_id) THEN
    held := held_for_check(NEW.tenant_id, NEW.item_id, NEW.warehouse_id, NEW.batch_id);
    IF held > 0 THEN
      RAISE EXCEPTION 'RULE:held_for_check % are held for a quality check', held;
    END IF;
    RAISE EXCEPTION 'RULE:kept_for_orders % are kept for orders', kept_here;
  END IF;
  RETURN NULL;
END
$$;

-- Starts a check for goods that arrive, and lets go of held goods that are cancelled, sent back or written off.
-- The name sorts after apply_stock_movement and before keep_picked_goods.
CREATE FUNCTION hold_arrivals() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  held record;
  wanted numeric;
  part numeric;
  short numeric;
BEGIN
  IF NEW.reverses_id IS NOT NULL THEN
    IF NEW.quantity < 0 THEN
      INSERT INTO quality_entry (id, tenant_id, check_id, kind, pending_change, rejected_change, movement_id, created_by)
        SELECT gen_random_uuid(), tenant_id, id, 'cancelled', -pending, -rejected, NEW.id, NEW.created_by FROM quality_check
        WHERE tenant_id = NEW.tenant_id AND movement_id = NEW.reverses_id AND pending + rejected > 0;
    ELSE
      INSERT INTO quality_entry (id, tenant_id, check_id, kind, pending_change, rejected_change, movement_id, created_by)
        SELECT gen_random_uuid(), tenant_id, check_id, 'restored', -pending_change, -rejected_change, NEW.id, NEW.created_by
        FROM quality_entry WHERE tenant_id = NEW.tenant_id AND movement_id = NEW.reverses_id AND kind IN ('returned', 'written_off');
    END IF;
  ELSIF NEW.quantity > 0 THEN
    IF NEW.source_type IN ('goods_receipt', 'supplier_bill')
        AND (SELECT check_on_arrival FROM item WHERE tenant_id = NEW.tenant_id AND id = NEW.item_id) THEN
      INSERT INTO quality_check (id, tenant_id, source_type, source_id, movement_id, item_id, warehouse_id, batch_id,
          arrival_date, quantity, pending, created_by)
        VALUES (gen_random_uuid(), NEW.tenant_id, NEW.source_type, NEW.source_id, NEW.id, NEW.item_id, NEW.warehouse_id,
          NEW.batch_id, NEW.effective_date, NEW.quantity, NEW.quantity, NEW.created_by);
    END IF;
  -- Only a return to the supplier and a write-off may take held goods: a return takes the bad ones first.
  ELSIF NEW.quantity < 0 AND NEW.source_type IN ('purchase_return', 'stock_adjustment') THEN
    wanted := -NEW.quantity;
    FOR held IN SELECT id, rejected FROM quality_check WHERE tenant_id = NEW.tenant_id AND item_id = NEW.item_id
        AND warehouse_id = NEW.warehouse_id AND batch_id IS NOT DISTINCT FROM NEW.batch_id AND rejected > 0
        ORDER BY arrival_date, created_at, id FOR UPDATE LOOP
      EXIT WHEN wanted <= 0;
      part := least(held.rejected, wanted);
      INSERT INTO quality_entry (id, tenant_id, check_id, kind, pending_change, rejected_change, movement_id, created_by)
        VALUES (gen_random_uuid(), NEW.tenant_id, held.id,
          CASE WHEN NEW.source_type = 'purchase_return' THEN 'returned' ELSE 'written_off' END, 0, -part, NEW.id, NEW.created_by);
      wanted := wanted - part;
    END LOOP;
    -- Goods not looked at yet go back only as far as there is nothing else to send.
    IF NEW.source_type = 'purchase_return' THEN
      short := kept_for_orders(NEW.tenant_id, NEW.item_id, NEW.warehouse_id, NEW.batch_id)
        - (SELECT quantity FROM stock_position WHERE tenant_id = NEW.tenant_id AND item_id = NEW.item_id
            AND warehouse_id = NEW.warehouse_id AND batch_id IS NOT DISTINCT FROM NEW.batch_id);
      wanted := least(wanted, greatest(short, 0));
      FOR held IN SELECT id, pending FROM quality_check WHERE tenant_id = NEW.tenant_id AND item_id = NEW.item_id
          AND warehouse_id = NEW.warehouse_id AND batch_id IS NOT DISTINCT FROM NEW.batch_id AND pending > 0
          ORDER BY (source_id <> NEW.source_id), arrival_date, created_at, id FOR UPDATE LOOP
        EXIT WHEN wanted <= 0;
        part := least(held.pending, wanted);
        INSERT INTO quality_entry (id, tenant_id, check_id, kind, pending_change, rejected_change, movement_id, created_by)
          VALUES (gen_random_uuid(), NEW.tenant_id, held.id, 'returned', -part, 0, NEW.id, NEW.created_by);
        wanted := wanted - part;
      END LOOP;
    END IF;
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION hold_arrivals() FROM PUBLIC;
CREATE TRIGGER hold_arrivals AFTER INSERT ON stock_movement
  FOR EACH ROW EXECUTE FUNCTION hold_arrivals();
