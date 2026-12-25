-- Asking before buying: purchase requisitions, requests for quotation and supplier quotes.
-- See docs/adr/0034-sourcing.md. None of them moves stock or money.

CREATE TABLE purchase_requisition (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  warehouse_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouse (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  requisition_date date NOT NULL,
  needed_by date,
  notes text,
  is_cancelled boolean NOT NULL DEFAULT false,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  CHECK (needed_by IS NULL OR needed_by >= requisition_date)
);
CREATE UNIQUE INDEX purchase_requisition_tenant_id_id_key ON purchase_requisition (tenant_id, id);
CREATE INDEX purchase_requisition_date_idx ON purchase_requisition (tenant_id, requisition_date);

CREATE TABLE purchase_requisition_line (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  requisition_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, requisition_id) REFERENCES purchase_requisition (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  line_no integer NOT NULL,
  item_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  unit_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, unit_id) REFERENCES unit (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  unit_quantity numeric(18,3) NOT NULL CHECK (unit_quantity > 0),
  quantity numeric(18,3) NOT NULL CHECK (quantity > 0)
);
CREATE UNIQUE INDEX purchase_requisition_line_tenant_id_id_key ON purchase_requisition_line (tenant_id, id);
CREATE UNIQUE INDEX purchase_requisition_line_no_key ON purchase_requisition_line (tenant_id, requisition_id, line_no);
CREATE INDEX purchase_requisition_line_item_idx ON purchase_requisition_line (tenant_id, item_id);

CREATE TABLE rfq (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  requisition_id uuid,
  FOREIGN KEY (tenant_id, requisition_id) REFERENCES purchase_requisition (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  -- Where the goods are wanted.
  warehouse_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouse (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  rfq_date date NOT NULL,
  reply_by date,
  notes text,
  is_cancelled boolean NOT NULL DEFAULT false,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  CHECK (reply_by IS NULL OR reply_by >= rfq_date)
);
CREATE UNIQUE INDEX rfq_tenant_id_id_key ON rfq (tenant_id, id);
CREATE INDEX rfq_date_idx ON rfq (tenant_id, rfq_date);
-- A requisition is asked about once at a time.
CREATE UNIQUE INDEX rfq_live_requisition_idx ON rfq (tenant_id, requisition_id) WHERE NOT is_cancelled;

CREATE TABLE rfq_line (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  rfq_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, rfq_id) REFERENCES rfq (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  line_no integer NOT NULL,
  item_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, item_id) REFERENCES item (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  unit_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, unit_id) REFERENCES unit (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  unit_quantity numeric(18,3) NOT NULL CHECK (unit_quantity > 0),
  quantity numeric(18,3) NOT NULL CHECK (quantity > 0)
);
CREATE UNIQUE INDEX rfq_line_tenant_id_id_key ON rfq_line (tenant_id, id);
CREATE UNIQUE INDEX rfq_line_no_key ON rfq_line (tenant_id, rfq_id, line_no);
CREATE INDEX rfq_line_item_idx ON rfq_line (tenant_id, item_id);

CREATE TABLE rfq_supplier (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  rfq_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, rfq_id) REFERENCES rfq (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  party_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, party_id) REFERENCES party (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  email_state text NOT NULL DEFAULT 'none' CHECK (email_state IN ('none', 'waiting', 'sent', 'failed')),
  sent_to text,
  emailed_at timestamptz(3),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL
);
CREATE UNIQUE INDEX rfq_supplier_tenant_id_id_key ON rfq_supplier (tenant_id, id);
CREATE UNIQUE INDEX rfq_supplier_once_key ON rfq_supplier (tenant_id, rfq_id, party_id);
CREATE INDEX rfq_supplier_party_idx ON rfq_supplier (tenant_id, party_id);

-- What a supplier answered. A new answer cancels the old one, which stays on record.
CREATE TABLE supplier_quote (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  rfq_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, rfq_id) REFERENCES rfq (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  party_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, party_id) REFERENCES party (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  quote_date date NOT NULL,
  reference text,
  valid_until date,
  delivery_days integer CHECK (delivery_days BETWEEN 0 AND 365),
  payment_terms text,
  freight numeric(18,2) NOT NULL DEFAULT 0 CHECK (freight >= 0),
  notes text,
  is_cancelled boolean NOT NULL DEFAULT false,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  CHECK (valid_until IS NULL OR valid_until >= quote_date)
);
CREATE UNIQUE INDEX supplier_quote_tenant_id_id_key ON supplier_quote (tenant_id, id);
CREATE UNIQUE INDEX supplier_quote_live_idx ON supplier_quote (tenant_id, rfq_id, party_id) WHERE NOT is_cancelled;
CREATE INDEX supplier_quote_rfq_idx ON supplier_quote (tenant_id, rfq_id);

CREATE TABLE supplier_quote_line (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  quote_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, quote_id) REFERENCES supplier_quote (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  rfq_line_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, rfq_line_id) REFERENCES rfq_line (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  price numeric(18,4) NOT NULL CHECK (price >= 0),
  discount numeric(7,4) NOT NULL DEFAULT 0 CHECK (discount BETWEEN 0 AND 100),
  gst_rate numeric(7,4) NOT NULL DEFAULT 0 CHECK (gst_rate BETWEEN 0 AND 100)
);
CREATE UNIQUE INDEX supplier_quote_line_tenant_id_id_key ON supplier_quote_line (tenant_id, id);
CREATE UNIQUE INDEX supplier_quote_line_once_key ON supplier_quote_line (tenant_id, quote_id, rfq_line_id);

-- The quote an order was made from, and why it was not the cheapest.
ALTER TABLE purchase_order
  ADD COLUMN supplier_quote_id uuid,
  ADD COLUMN choice_reason text,
  ADD FOREIGN KEY (tenant_id, supplier_quote_id) REFERENCES supplier_quote (tenant_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX purchase_order_quote_idx ON purchase_order (tenant_id, supplier_quote_id);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['purchase_requisition', 'purchase_requisition_line', 'rfq', 'rfq_line', 'rfq_supplier',
    'supplier_quote', 'supplier_quote_line'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I
      USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO erp_app', t);
    IF t IN ('purchase_requisition', 'rfq', 'rfq_supplier', 'supplier_quote') THEN
      EXECUTE format('CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON %I
        FOR EACH ROW EXECUTE FUNCTION write_audit_event(''tenant_id'')', t);
    END IF;
    IF t IN ('purchase_requisition', 'rfq', 'supplier_quote') THEN
      EXECUTE format('CREATE TRIGGER keep_document_state BEFORE UPDATE ON %I
        FOR EACH ROW EXECUTE FUNCTION keep_document_state()', t);
      EXECUTE format('GRANT UPDATE (is_cancelled) ON %I TO erp_app', t);
    END IF;
  END LOOP;
END
$$;
GRANT UPDATE (email_state, sent_to, emailed_at) ON rfq_supplier TO erp_app;

-- Buyers and managers ask suppliers; most people may ask for goods.
ALTER TABLE tenant NO FORCE ROW LEVEL SECURITY;
DO $$
DECLARE
  company uuid;
  nobody constant uuid := '00000000-0000-0000-0000-000000000000';
BEGIN
  FOR company IN SELECT id FROM tenant LOOP
    PERFORM set_config('app.tenant_id', company::text, true),
      set_config('app.user_id', nobody::text, true),
      set_config('app.request_id', 'migration:sourcing', true);
    UPDATE role SET permissions = permissions || ARRAY['requisitions.view', 'requisitions.create', 'requisitions.approve', 'rfqs.view', 'rfqs.manage']
      WHERE code IN ('owner', 'manager');
    UPDATE role SET permissions = permissions || ARRAY['requisitions.view', 'requisitions.create', 'rfqs.view', 'rfqs.manage'] WHERE code = 'purchase';
    UPDATE role SET permissions = permissions || ARRAY['requisitions.view', 'requisitions.create'] WHERE code IN ('warehouse', 'sales');
    UPDATE role SET permissions = permissions || ARRAY['requisitions.view', 'rfqs.view'] WHERE code IN ('accountant', 'auditor');
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true), set_config('app.user_id', '', true);
END
$$;
ALTER TABLE tenant FORCE ROW LEVEL SECURITY;

-- As before, and requisitions and requests for quotation keep quantities in the item's own unit too.
CREATE OR REPLACE FUNCTION keep_item_unit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.unit_id, NEW.kind, NEW.track_batch) IS DISTINCT FROM (OLD.unit_id, OLD.kind, OLD.track_batch)
    AND (EXISTS (SELECT 1 FROM stock_movement WHERE tenant_id = OLD.tenant_id AND item_id = OLD.id)
      OR EXISTS (SELECT 1 FROM purchase_order_line WHERE tenant_id = OLD.tenant_id AND item_id = OLD.id)
      OR EXISTS (SELECT 1 FROM recipe WHERE tenant_id = OLD.tenant_id AND item_id = OLD.id)
      OR EXISTS (SELECT 1 FROM recipe_line WHERE tenant_id = OLD.tenant_id AND item_id = OLD.id)
      OR EXISTS (SELECT 1 FROM production_order_line WHERE tenant_id = OLD.tenant_id AND item_id = OLD.id)
      OR EXISTS (SELECT 1 FROM purchase_requisition_line WHERE tenant_id = OLD.tenant_id AND item_id = OLD.id)
      OR EXISTS (SELECT 1 FROM rfq_line WHERE tenant_id = OLD.tenant_id AND item_id = OLD.id)) THEN
    RAISE EXCEPTION 'RULE:item_in_use this item has stock entries';
  END IF;
  RETURN NEW;
END
$$;
