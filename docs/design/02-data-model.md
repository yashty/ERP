# Data model

Diagrams show the important columns only. Rules that apply to every table come
first.

## Conventions

- **Ids:** UUIDv7 primary keys. Every tenant table has `tenant_id`, `created_at`
  and `created_by`; editable ones also have `row_version` for optimistic locking.
- **Isolation:** `ENABLE` and `FORCE ROW LEVEL SECURITY` with `USING` and
  `WITH CHECK` on `tenant_id` for every tenant table.
- **Foreign keys are composite:** `(tenant_id, x_id)` references `(tenant_id, id)`.
  PostgreSQL's own foreign-key checks ignore RLS, so a plain foreign key would let
  a row in tenant A point at a row in tenant B.
- **Money** is `NUMERIC(18,2)`, unit price `NUMERIC(18,4)`, quantity
  `NUMERIC(18,3)`, tax rate `NUMERIC(7,4)`. `float` columns are banned by a CI check.
- **Snapshots:** posting copies party name, address, GSTIN, HSN and rates onto the
  document, so editing a master later never changes an old invoice.
- **Drafts are editable and unnumbered.** After posting, triggers reject `UPDATE`
  and `DELETE`. Anything that changes later (payment status, e-invoice status) is
  held in its own table, not on the document.

## Identity, platform and billing

```mermaid
erDiagram
  TENANT ||--o{ MEMBERSHIP : has
  APP_USER ||--o{ MEMBERSHIP : has
  MEMBERSHIP ||--o{ MEMBERSHIP_ROLE : has
  ROLE ||--o{ MEMBERSHIP_ROLE : given
  TENANT ||--o{ SUPPORT_ACCESS_GRANT : consents
  TENANT ||--|| SUBSCRIPTION : pays
  PLAN ||--o{ SUBSCRIPTION : priced
  SUBSCRIPTION ||--o{ SUBSCRIPTION_EVENT : logs
  TENANT ||--o{ NUMBER_SERIES : owns
  NUMBER_SERIES ||--o{ NUMBER_COUNTER : "per financial year"
  NUMBER_COUNTER ||--o{ DOCUMENT_NUMBER : issued
  TENANT ||--o{ INVITATION : sends
  APP_USER ||--o| USER_CREDENTIAL : "signs in with"
  TENANT ||--o{ APPROVAL_POLICY : sets
  APPROVAL_POLICY ||--o{ APPROVAL_REQUEST : triggers
  APPROVAL_REQUEST ||--o{ APPROVAL_DECISION : receives
  TENANT ||--o{ AUDIT_EVENT : records
  TENANT ||--o{ OUTBOX_EVENT : emits
  TENANT ||--o{ IDEMPOTENCY_KEY : claims
  APP_USER {
    uuid id PK
    string email UK
    string locale "en or hi"
  }
  USER_CREDENTIAL {
    uuid user_id PK
    string password_hash
  }
  MEMBERSHIP {
    uuid tenant_id FK
    uuid user_id FK
    string status
  }
  ROLE {
    string code UK
    string permissions "list"
  }
  DOCUMENT_NUMBER {
    bigint number PK
    string formatted UK
    string document_type
    uuid document_id UK
  }
  NUMBER_SERIES {
    uuid id PK
    string document_type
    string prefix UK
    int pad_width
  }
  NUMBER_COUNTER {
    uuid series_id FK
    int financial_year
    bigint last_number
    date last_document_date
  }
  APPROVAL_POLICY {
    string document_type
    string trigger "amount, credit limit, discount, price variance"
    decimal threshold
    uuid approver_role_id FK
  }
  APPROVAL_REQUEST {
    uuid document_id
    string content_hash "approval is void if the draft changes"
    string status
  }
  AUDIT_EVENT {
    bigint seq
    uuid actor_id
    uuid support_grant_id "set when support staff acted"
    string request_id
    string table_name
    uuid row_id
    string action
    jsonb before
    jsonb after
  }
  IDEMPOTENCY_KEY {
    string key UK
    string request_hash
    jsonb response
  }
  SUBSCRIPTION_EVENT {
    string provider_event_id UK
    jsonb payload
  }
```

`TENANT`, `APP_USER`, `PLAN` and `SUBSCRIPTION` are platform tables. The app role
sees only the current tenant's rows, plus the current user's own memberships for
the company switcher.

## Masters

Built in Phase 2, except: `TAX_CATEGORY` (waits for the rate notifications), `REORDER_RULE`
(Phase 4), `pan` and registration dates. See [ADR 0012](../adr/0012-masters-and-import.md).

```mermaid
erDiagram
  COMPANY ||--o{ GST_REGISTRATION : holds
  GST_REGISTRATION ||--o{ WAREHOUSE : covers
  PARTY ||--o{ PARTY_ADDRESS : has
  ITEM_GROUP ||--o{ ITEM : groups
  UNIT ||--o{ ITEM : "stock unit"
  ITEM ||--o{ ITEM_PACK : "1 box = 12 pcs"
  ITEM ||--o{ REORDER_RULE : has
  WAREHOUSE ||--o{ REORDER_RULE : has
  PRICE_LIST ||--o{ PRICE_LIST_LINE : contains
  ITEM ||--o{ PRICE_LIST_LINE : priced
  PRICE_LIST ||--o{ PARTY : "default for"
  TAX_CATEGORY ||--o{ ITEM : classifies
  IMPORT_JOB ||--o{ IMPORT_ROW : has
  COMPANY ||--|| COMPANY_PROFILE : "legal name, address"
  COMPANY {
    uuid id PK
    string pan "encrypted"
    int fy_start_month "4"
  }
  GST_REGISTRATION {
    string gstin UK
    string state_code
    string scheme "regular, composition, unregistered"
    date effective_from
    date effective_to
  }
  PARTY {
    boolean is_customer
    boolean is_supplier
    string gstin "nullable"
    string gst_treatment "registered, unregistered, composition, SEZ"
    decimal credit_limit "null means no limit"
    int credit_days
  }
  ITEM {
    string sku UK
    string name
    string hsn_code
    string kind "stocked or service"
    boolean track_batch
    boolean track_expiry
    decimal mrp
    decimal sale_price "standard price"
  }
  IMPORT_ROW {
    int row_number
    text_array raw "deleted when the import ends"
    jsonb fixes "typed over the file"
    jsonb problems
    string status
  }
```

## Procurement

```mermaid
erDiagram
  PURCHASE_ORDER ||--|{ PURCHASE_ORDER_LINE : has
  GOODS_RECEIPT ||--|{ GOODS_RECEIPT_LINE : has
  SUPPLIER_BILL ||--|{ SUPPLIER_BILL_LINE : has
  PURCHASE_RETURN ||--|{ PURCHASE_RETURN_LINE : has
  PURCHASE_ORDER_LINE ||--o{ GOODS_RECEIPT_LINE : "received by"
  GOODS_RECEIPT_LINE ||--o{ SUPPLIER_BILL_LINE : "billed by"
  SUPPLIER_BILL_LINE ||--o{ PURCHASE_RETURN_LINE : "returned by"
  GOODS_RECEIPT_LINE ||--o{ PURCHASE_RETURN_LINE : "returned by"
  PARTY ||--o{ PURCHASE_ORDER : supplies
  PARTY ||--o{ SUPPLIER_BILL : bills
  SUPPLIER_BILL {
    string number "our gapless number"
    string supplier_bill_number "unique per supplier and year"
    date supplier_bill_date
    boolean reverse_charge
    decimal total
  }
  SUPPLIER_BILL_LINE {
    string kind "receipt, goods or expense"
    decimal quantity
    decimal difference "billed minus received value"
  }
```

## Sales

```mermaid
erDiagram
  QUOTATION ||--|{ QUOTATION_LINE : has
  SALES_ORDER ||--|{ SALES_ORDER_LINE : has
  DELIVERY ||--|{ DELIVERY_LINE : has
  SALES_INVOICE ||--|{ SALES_INVOICE_LINE : has
  SALES_INVOICE_LINE ||--|{ SALES_INVOICE_LINE_TAX : "per tax component"
  CREDIT_NOTE ||--|{ CREDIT_NOTE_LINE : has
  QUOTATION ||--o{ SALES_ORDER : becomes
  SALES_ORDER_LINE ||--o{ DELIVERY_LINE : "delivered by"
  DELIVERY_LINE ||--o{ SALES_INVOICE_LINE : "invoiced by"
  SALES_INVOICE_LINE ||--o{ CREDIT_NOTE_LINE : "credited by"
  PARTY ||--o{ SALES_ORDER : orders
  PARTY ||--o{ SALES_INVOICE : billed
  PARTY ||--|| PARTY_CREDIT_POSITION : "locked for limit check"
  SALES_INVOICE {
    string number UK "gapless, max 16 characters"
    date invoice_date
    string place_of_supply
    jsonb bill_to_snapshot
    jsonb ship_to_snapshot
    boolean affects_stock "direct invoice without a delivery"
    decimal taxable_total
    decimal tax_total
    decimal round_off
    decimal grand_total
  }
  SALES_INVOICE_LINE_TAX {
    string component "CGST SGST IGST CESS"
    decimal rate
    decimal amount
    uuid tax_rate_id FK "the exact rate version used"
  }
  CREDIT_NOTE {
    string reason "return, price, discount, commercial"
    boolean adjusts_gst
    string itc_reversal_evidence
  }
```

A sales debit note (under-charged customer) has the same shape as a credit note.

**Built in Phase 5 with these changes:** quotations and orders share `sales_order` (`kind`); credit and
debit notes share `sales_note`; tax parts are columns on each line; there is no credit position row,
because the limit check locks the customer. See [ADR 0015](../adr/0015-sales-and-tax.md).

**Added later:** `sales_order` has a third `kind`, `request`, for what a customer sends through a link. It has no
number and keeps no stock. `order_link` holds those links, at most one active for each customer. See
[ADR 0023](../adr/0023-orders-from-the-shop.md). `reminder_setting` has one row for
each company, `payment_reminder` one for each message to a customer. See
[ADR 0024](../adr/0024-payment-reminders.md).

## Inventory

```mermaid
erDiagram
  ITEM ||--o{ STOCK_MOVEMENT : moves
  WAREHOUSE ||--o{ STOCK_MOVEMENT : at
  BATCH ||--o{ STOCK_MOVEMENT : of
  ITEM ||--o{ BATCH : has
  ITEM ||--|| ITEM_COST : "quantity and value"
  ITEM ||--o{ STOCK_POSITION : "per warehouse and batch"
  WAREHOUSE ||--o{ SHELF : has
  SHELF ||--o{ SHELF_MOVEMENT : "goods on and off"
  SHELF ||--o{ SHELF_POSITION : "per item and batch"
  WAREHOUSE ||--o{ WAREHOUSE_LEVEL : "minimum per item"
  PICK_LIST ||--|{ PICK_LINE : has
  SALES_ORDER_LINE ||--o{ PICK_LINE : "picked for"
  PICK_LIST ||--o{ PACKAGE : "boxes per order"
  PACKAGE ||--|{ PACKAGE_LINE : holds
  STOCK_TRANSFER ||--|{ STOCK_TRANSFER_LINE : has
  STOCK_ADJUSTMENT ||--|{ STOCK_ADJUSTMENT_LINE : has
  STOCK_COUNT ||--|{ STOCK_COUNT_LINE : has
  STOCK_COUNT ||--o| STOCK_ADJUSTMENT : produces
  STOCK_MOVEMENT ||--o| STOCK_MOVEMENT : reverses
  STOCK_MOVEMENT {
    bigint seq "posting order"
    date effective_date
    decimal quantity "signed, may be 0 for value-only"
    decimal value "signed, 2 decimals"
    string source_type
    uuid source_line_id
    uuid journal_id FK
  }
  ITEM_COST {
    decimal quantity
    decimal value
    decimal last_rate
  }
  STOCK_POSITION {
    decimal quantity
  }
  BATCH {
    string batch_number
    date expiry_date
    decimal mrp
  }
```

**Added later:** the shelf tables and `warehouse_level`. Shelves hold quantities and no value; what is on none is worked
out. See [ADR 0029](../adr/0029-shelves.md). `pick_list`, `pick_line`, `package` and `package_line` belong to sales;
`pick_line.kept` is what a line keeps for its order until the goods are sent. See [ADR 0030](../adr/0030-picking-and-packing.md).
Production has `production_setting`, `recipe`, `recipe_version`, `recipe_line`, `production_order`, `production_order_line`,
`production_entry` and `production_entry_line`. Versions and entries cannot be changed. See [ADR 0031](../adr/0031-production.md).
Job work has `job_work_challan`, `job_work_return`, their lines, and `job_work_use`, which says which challan used materials went
out with. See [ADR 0032](../adr/0032-job-work.md).
Payroll has `payroll_setting`, `employee`, `salary_structure`, `attendance`, `leave_entry`, `staff_advance`, `staff_payment`,
`pay_run`, `payroll_extra`, `payslip` and `payslip_line`. `payroll_rule_set` holds the rates and belongs to no company. An approved
payslip cannot be changed. See [ADR 0033](../adr/0033-payroll.md).

`ITEM_COST` and `STOCK_POSITION` are totals that a trigger writes in the same transaction
as the movement. The app may not write to them. Closing a month recomputes them and
refuses to close on any difference; nothing is silently corrected.

## Accounting

```mermaid
erDiagram
  ACCOUNT ||--o{ JOURNAL_LINE : posted
  JOURNAL ||--|{ JOURNAL_LINE : has
  JOURNAL ||--o| JOURNAL : reverses
  ACCOUNTING_PERIOD ||--o{ JOURNAL : contains
  FINANCIAL_YEAR ||--|{ ACCOUNTING_PERIOD : has
  ACCOUNT_ROLE ||--|| ACCOUNT : "maps to"
  PARTY ||--o{ OPEN_ITEM : owes
  JOURNAL_LINE ||--o| OPEN_ITEM : creates
  OPEN_ITEM ||--o{ ALLOCATION : "settled by"
  MONEY_VOUCHER ||--o{ ALLOCATION : allocates
  ACCOUNT ||--o{ MONEY_VOUCHER : through
  ACCOUNT ||--o{ BANK_STATEMENT : has
  PARTY ||--o| PARTY_BANK : "is paid at"
  APPROVAL_REQUEST }o--|| APPROVAL_LIMIT : "asked by"
  BANK_STATEMENT ||--|{ BANK_STATEMENT_LINE : has
  BANK_STATEMENT_LINE ||--o{ BANK_MATCH : matched
  JOURNAL_LINE ||--o{ BANK_MATCH : matched
  ACCOUNT {
    string name
    string category "sales, direct expense, cash and bank..."
    boolean is_control "manual posting blocked"
  }
  ACCOUNT_ROLE {
    string role UK "e.g. INVENTORY, OUTPUT_CGST"
    uuid account_id FK
  }
  JOURNAL {
    string number
    date posting_date
    string source_type
    uuid source_id
    string kind "normal, reversal, opening, year_close"
  }
  JOURNAL_LINE {
    uuid account_id FK
    uuid party_id FK
    decimal debit
    decimal credit
  }
  ACCOUNTING_PERIOD {
    date starts_on
    date ends_on
    string status "open, soft_closed, closed"
  }
  MONEY_VOUCHER {
    string kind "receipt, payment, contra"
    string mode "cash, bank, UPI, cheque"
    string reference
    decimal amount
  }
```

## Tax

```mermaid
erDiagram
  TAX_CATEGORY ||--|{ TAX_RATE : "rate over time"
  HSN_CODE ||--o{ TAX_CATEGORY : suggests
  SALES_INVOICE ||--o| E_DOCUMENT : "e-invoice"
  E_DOCUMENT ||--o{ E_DOCUMENT_ATTEMPT : tries
  GST_RETURN_PERIOD ||--o{ GST_RETURN_SNAPSHOT : freezes
  GSTR2B_IMPORT ||--|{ GSTR2B_LINE : has
  GSTR2B_LINE ||--o{ GSTR2B_MATCH : matched
  SUPPLIER_BILL ||--o{ GSTR2B_MATCH : matched
  TAX_RATE {
    decimal gst_rate
    decimal cess_rate
    string valuation_basis "transaction value or retail price"
    date effective_from
    date effective_to
    string notification_reference
  }
  TENANT_TAX_SETTING {
    string key "e-invoice threshold, reporting days, e-way limit"
    jsonb value
    date effective_from
  }
  E_DOCUMENT {
    string kind "e-invoice or e-way bill"
    string status "pending, submitted, accepted, rejected, cancelled"
    string irn
    text signed_qr
    timestamp acknowledged_at
  }
  E_DOCUMENT_ATTEMPT {
    int attempt
    string error_code
    jsonb request
    jsonb response
  }
```

`HSN_CODE`, `TAX_CATEGORY` and `TAX_RATE` are shared reference data, read-only to
tenants. A tenant may override an item's category, and that is audited. An
exclusion constraint stops two rates for one category from overlapping in time.
E-way bills link to an invoice, delivery, transfer or purchase return by document
type and id.

**Built in Phase 5 with these changes:** a `tax_rule_set` holds one rule file and is the only shared
table; rates are given to items (`item_tax_rate`, by date); `tax_entry` is the list of taxed sales;
`input_document` is one purchase with its `gstr2b_line`; `gst_setoff` and `tax_payment` close a month.
Tries of an e-document are counted by the job queue.

**Added in Phase 7:** `plan` (shared), `subscription` and `billing_event` for paying; `user_second_step`; `support_access` and `support_visit` with
consent; `platform_staff` and `staff_action` for the staff console, whose role `erp_admin` can read company names,
plans and job health, and no business data.

## Rules the database itself enforces

| Rule | How |
|---|---|
| Journal balances and has at least two lines | Deferred constraint trigger checked at commit |
| A journal line is a debit or a credit, never both, never negative | `CHECK` |
| Posted documents, journals, movements, allocations and audit rows cannot change | `UPDATE`/`DELETE` not granted on append-only tables; triggers reject changes to posted documents |
| No posting into a closed period | Trigger on journal insert, holding a shared lock on the period row; closing takes the exclusive lock |
| No negative stock unless allowed | Trigger on `STOCK_POSITION` that reads the tenant setting |
| A document is posted, or reversed, once | Unique `(tenant_id, source_type, source_id, kind)` on journals, and unique `reverses_id` |
| Numbers are unique, and a document has only one | `DOCUMENT_NUMBER` keys on the number, its text and the document |
| An open item is not over-settled | Trigger that locks the open item and compares the total |
| Tenant isolation | RLS plus composite foreign keys |
| Received, billed, delivered or returned quantity stays within its source | Checked in the command under a lock on the source line; property-tested |
