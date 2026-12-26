-- A supplier can send their own quote through a private link. See docs/adr/0035-supplier-quote-link.md.

-- The link is computed from this id and a secret of the server. Empty: no link works.
ALTER TABLE rfq_supplier ADD COLUMN link_id uuid;
GRANT UPDATE (link_id) ON rfq_supplier TO erp_app;

-- Who typed the quote: the supplier through the link, or someone in the company.
ALTER TABLE supplier_quote ADD COLUMN by_supplier boolean NOT NULL DEFAULT false;
