-- An order on a supplier for goods that go straight to our customer. The order remembers the customer's order, and
-- the receipt and the delivery are then saved in one step, so the goods never rest in our warehouse.
ALTER TABLE purchase_order ADD COLUMN sales_order_id uuid,
  ADD CONSTRAINT purchase_order_sales_order_fkey FOREIGN KEY (tenant_id, sales_order_id)
    REFERENCES sales_order (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX purchase_order_sales_order_idx ON purchase_order (tenant_id, sales_order_id) WHERE sales_order_id IS NOT NULL;
ALTER TABLE purchase_order_line ADD COLUMN sales_order_line_id uuid,
  ADD CONSTRAINT purchase_order_line_sales_line_fkey FOREIGN KEY (tenant_id, sales_order_line_id)
    REFERENCES sales_order_line (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE goods_receipt ADD COLUMN is_direct boolean NOT NULL DEFAULT false;

-- As before, but goods that go straight to the customer cannot be checked by us, so they are not held.
CREATE FUNCTION starts_check(tenant uuid, arrived uuid, came_with text, source uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT came_with IN ('goods_receipt', 'supplier_bill')
    AND (SELECT check_on_arrival FROM item WHERE tenant_id = tenant AND id = arrived)
    AND NOT EXISTS (SELECT 1 FROM goods_receipt WHERE tenant_id = tenant AND id = source AND is_direct)
$$;

CREATE OR REPLACE FUNCTION hold_arrivals() RETURNS trigger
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
    IF starts_check(NEW.tenant_id, NEW.item_id, NEW.source_type, NEW.source_id) THEN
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
