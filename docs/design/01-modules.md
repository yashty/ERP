# Module boundaries

One deployable codebase, run as three processes: `api` (Express), `worker`
(BullMQ) and `web` (Next.js, UI only: it holds no business logic and never
touches the database).

## Modules

| Module | Owns | Public service (examples) | Must not do |
|---|---|---|---|
| identity | tenants, users, password hashes, memberships, roles, support-access grants | `authorize`, `getMembership`, `grantSupportAccess` | Let another module read password hashes |
| masters | company, GST registrations, parties, items, units, warehouses, price lists, imports | `getItem`, `getPartySnapshot` | Hold balances or stock quantities |
| procurement | requisition, request for quotation, supplier quote, purchase order, goods receipt, supplier bill, purchase return, 3-way match | `postGoodsReceipt`, `postBill` | Write journals or stock rows directly |
| sales | quotation, sales order, pick list, boxes, delivery, invoice, credit note, debit note, credit-limit check | `postInvoice`, `postCreditNote` | Same |
| inventory | stock movements, stock positions, batches, transfers, adjustments, counts, costing | `issue`, `receive`, `revalue`, `getAvailability` | Know about invoices or tax |
| direct | nothing: one step that saves a supplier's receipt and the customer's delivery together | `directDelivery` | Own any data |
| production | recipes, Make goods, production orders, work in progress, goods with job workers | `doneWork`: what a job worker may bill | Set the cost of goods other than what it made |
| payroll | employees, salaries, attendance, leave, advances, pay runs, payslips, payments to staff and offices | none: only its own pages | Show one person's pay outside its own pages and files |
| accounting | accounts, journals, periods, open items, receipts, payments, money collected by salespeople, bank reconciliation | `postJournal`, `openItem`, `allocate`, `assertPeriodOpen` | Decide which accounts a sale uses without a posting rule |
| tax | rates, place of supply, tax calculation, GSTR data, 2B reconciliation, e-invoice, e-way bill | `calculate`, `submitEInvoice` | Post stock |
| reporting | read-only report queries, exports, Tally export, global search, tracing of batches | `runReport`, `requestExport` | Write business data |
| settings | nothing: screens over kernel data (number series, audit log) | none | Hold business rules |
| billing | plans, subscriptions, entitlements, Razorpay webhooks | `Billing` screens; the checks are in `kernel/entitlements.ts` | Read tenant business data |

A small **platform kernel** (not a business module) provides what all of them
need: database transaction with tenant context, audit, numbering, idempotency,
approvals, outbox, job runner, files, money type, i18n.

`settings` was added in Phase 1, because the kernel may not depend on identity and
so cannot check permissions itself.

## Allowed dependencies

```mermaid
flowchart TD
  procurement --> inventory
  procurement --> accounting
  procurement --> tax
  sales --> inventory
  sales --> accounting
  sales --> tax
  production --> inventory
  production --> accounting
  production --> masters
  production --> tax
  procurement --> production
  payroll --> accounting
  payroll --> masters
  payroll -. "commission" .-> reporting
  inventory --> accounting
  accounting --> masters
  inventory --> masters
  tax --> accounting
  tax --> masters
  procurement --> masters
  sales --> masters
  reporting -. "read-only views" .-> sales
  reporting -.-> procurement
  reporting -.-> inventory
  reporting -.-> production
  reporting -.-> accounting
  reporting -.-> tax
```

Every module may also call `identity` and the kernel. `billing` is called only by
the request pipeline (entitlements and read-only state). Arrows never point back
up; the lint step in CI fails on a cycle, or on an import of another module's
internals or tables.

`tax` calls `accounting` only for GST set-off and 2B credit entries, and
`inventory` only for documents it owns (adjustments,
write-offs). For sales and purchases the calling module builds one posting that
contains both the stock and the journal parts.

## Synchronous call or event?

- **Same transaction, direct service call:** anything that must be true together:
  document, stock movement, journal, open item, number, audit row, outbox row.
- **Outbox event after commit:** anything that may be late or retried: e-invoice,
  e-way bill, PDF, notifications, search index, exports.

| Event | Raised by | Consumed by |
|---|---|---|
| `InvoicePosted`, `CreditNotePosted`, `DebitNotePosted` | sales | tax (e-invoice), PDF, search |
| `InvoiceCancelled` | sales | tax (cancel IRN and e-way bill) |
| `DeliveryPosted` | sales | tax (e-way bill) |
| `BillPosted` | procurement | tax (2B reconciliation) |
| `StockBelowReorderLevel` | inventory | notifications |
| `ApprovalRequested`, `ApprovalDecided` | kernel | notifications |
| `EInvoiceFailed`, `EWayBillFailed` | tax | failure queue, notifications |
| `PeriodClosed` | accounting | reporting (balance snapshot) |
| `SubscriptionStateChanged` | billing | entitlement cache |

Delivery is at least once, so every consumer records the event id it handled and
ignores repeats.

## Request pipeline

Each write goes through the same steps, in this order:

1. Verify session and membership, then set the tenant for the transaction.
2. Validate the body with Zod (the same schema generates the OpenAPI entry).
3. Check permission, plan entitlement and read-only state.
4. Claim the idempotency key. A repeat with the same body returns the first
   response; the same key with a different body is rejected.
5. Run the command: lock, check, write.
6. Write outbox rows; audit rows are written by database triggers.
7. Commit. Deferred database checks run here (journal balances).

### Lock order

All commands take locks in this fixed order to prevent deadlocks: document →
source document lines → stock positions (sorted by id) → party credit row →
accounting period (shared) → number counter. The counter is last so that it is
held for the shortest time.
