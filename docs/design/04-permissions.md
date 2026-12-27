# Permission matrix

Permissions are checked on the server for every request; the UI only hides what a
user cannot do. Roles below are templates that a tenant can copy and adjust. One
person can hold several roles.

There is one more role, **Field salesman** (`field`). It has `field.order` and nothing else: that person sees only
the customers given to them, and their own orders. The login must also be chosen on the Salespeople page.

**V** view · **C** create and edit drafts · **P** post · **A** approve ·
**X** reverse or cancel · **–** no access

| Area | Owner | Manager | Accountant | Sales | Purchase | Warehouse | Auditor (CA) |
|---|---|---|---|---|---|---|---|
| Company, GSTIN, tax settings | VC | V | V | – | – | – | V |
| Users and roles | VC | – | – | – | – | – | V |
| Plan and billing | VC | – | – | – | – | – | – |
| Approval limits | VC | V | V | – | – | – | V |
| Customers | VC | VC | VC | VC | – | V | V |
| Customer credit limit | VC | VC | V | V | – | – | V |
| Salespeople, routes, commission | VC | VC | V (no commission) | V (no commission) | – | – | V (no commission) |
| Suppliers | VC | VC | VC | – | VC | V | V |
| Supplier bank details | VCA | VA | VC | – | – | – | V |
| Items and price lists | VC | VC | V | V | VC | V | V |
| Cost price and margin | V | V | V | – | V | – | V |
| Excel import | VCP | VCP | VCP | – | – | – | V |
| Quotation, sales order | VCPAX | VCPAX | V | VCPX | – | V | V |
| Orders in the shop (`field.order`), for own customers only unless they may also post orders | VC | VC | – | VC | – | – | – |
| Link a customer orders with | VCX | VCX | VCX | VCX | – | – | – |
| Delivery | VCPX | VCPX | V | VC | – | VCP | V |
| Pick lists and packing (`picking.*`) | VCPX | VCPX | V | V | – | VCPX | V |
| Sales invoice | VCPAX | VCPAX | VCPX | VCP | – | V | V |
| Credit and debit note (sales) | VCPAX | VCPAX | VCP | VC | – | – | V |
| Requisition (C = ask, A = approve) | VCA | VCA | V | VC | VC | VC | V |
| Request for quotation and supplier quotes (C = manage) | VC | VC | V | – | VC | – | V |
| Purchase order | VCPAX | VCPAX | V | – | VCP | V | V |
| Goods receipt | VCPX | VCPX | V | – | VCP | VCP | V |
| Supplier bill | VCPAX | VCPAX | VCPX | – | VC | – | V |
| Purchase return | VCPAX | VCPAX | VCP | – | VCP | VCP | V |
| Receipt from customer | VCPAX | VCPAX | VCPX | VC | – | – | V |
| Payment reminders to customers (`reminders.manage`) | VC | VC | VC | V | – | – | V |
| Payment to supplier | VCPAX | VAX | VCP | – | V | – | V |
| Stock transfer | VCPX | VCPX | V | – | V | VCP | V |
| Stock adjustment and count | VCPAX | VCPAX | V | – | – | VC | V |
| Recipes (`production.recipes`) | VC | VC | V | – | V | V | V |
| Make goods, production orders, job work (`production.manage`), trace a batch (`production.view`) | VCPX | VCPX | V | – | V | VCPX | V |
| Staff, attendance, pay runs, paying (`payroll.view`, `payroll.manage`) | VCPX | – | – | – | – | – | – |
| Approve a pay run (`payroll.approve`) | A | – | – | – | – | – | – |
| Manual journal | VCPAX | VA | VCPX | – | – | – | V |
| Bank reconciliation | VCP | V | VCP | – | – | – | V |
| Close period | VCP | – | VCP | – | – | – | V |
| Reopen period | VCP | – | – | – | – | – | V |
| GST returns, 2B, e-invoice queue | VCP | V | VCP | V (own) | – | – | V |
| Sales and stock reports | V | V | V | V (no cost) | V | V (no value) | V |
| Accounts reports | V | V | V | – | – | – | V |
| Export to Excel or Tally | V | V | V | Own reports | Own reports | Own reports | V |
| Full data export | V | – | – | – | – | – | – |
| Audit log | V | V | V | – | – | – | V |
| Grant support access | VC | – | – | – | – | – | – |

With `billing.*` and `support.*` as the names in the code. Support staff who were let in can only read.

- Only the owner sees pay, until an owner gives a role the right under Roles. Whoever sent a pay run cannot approve it, not even an
  owner. Support staff who were let in do not see pay either.
- An Excel import also needs the right to change that list. An Accountant can import customers
  and suppliers, but not items. Credit columns need the credit right.
- A party that is both customer and supplier can be changed only by someone with both rights.
- A customer added without the credit right starts with no limit, shown as "no limit".

## Maker-checker

An approval policy says: for this document type, when this condition holds, this
role must approve before posting. All limits are per tenant. The starting values
below are suggestions.

| Trigger | Starting limit | Approver |
|---|---|---|
| Purchase order above amount | ₹1,00,000 | Manager |
| Bill price or quantity outside match tolerance | 1% or ₹500, whichever is lower | Manager |
| Supplier payment above amount | ₹50,000 | Manager |
| Supplier bank details added or changed | Always | Owner or Manager |
| Sale over customer credit limit, or overdue beyond the set days | Always | Manager |
| Discount above percentage | 10% | Manager |
| Sales credit note above amount | ₹10,000 | Manager |
| Stock adjustment above value | ₹5,000 | Manager |
| Manual journal above amount | ₹50,000 | Manager |
| Reopening a closed period | Always (reason required) | Owner |

- The person who made or last edited a draft cannot approve it, whatever roles
  they hold.
- An approval is tied to the draft's exact contents. Any edit cancels it.
- Below the limit, anyone with P can post directly. Above it, the document waits, and
  the approver's decision posts it.
- Limits, stock and period are checked again at the moment of posting.
- A company with one user has no second person: see question 9.

## Platform staff

Platform staff have separate accounts, with multi-factor login, and use a separate
admin console.

| Can | Cannot |
|---|---|
| See tenant name, plan, seats, usage counts, job and error status | See any business data without a grant |
| Extend a trial, change a plan (logged) | Post, edit, approve or export tenant data |
| Ask for support access | Grant it to themselves |

Support access is granted by the tenant's Owner for a set time (24 hours by
default), is read-only, can be withdrawn at any time, and appears in the tenant's
own audit log.

## Added with ADR 36

- **Credits from suppliers and self-invoices** follow the rights for supplier bills: seeing needs `bills.view`, making and cancelling `bills.post`.
- **Set-off and writing back** need `journals.post`, and above the limit for journals a second person with `journals.approve`.
- **A return without an invoice** needs `credit_notes.create`. It always waits for a second person with `credit_notes.approve`, if there is one.
- **Sending an order or debit note to a supplier** needs the right to make it, and the right to see costs, because the paper shows prices.
- **Receipts and payment slips** open with `receipts.view` or `payments.view`, each for its own kind.

## Added with ADR 37

- **Freight on goods** and **claims**: seeing needs `bills.view`, making `bills.post`.
- **Small suppliers**: the list needs `payments.view`, marking a supplier `suppliers.manage`.
- **GST credit given back**: seeing needs `gst.view`, posting `gst.manage`.
- **Trips**: seeing needs `deliveries.view`, making and reporting `deliveries.post`.
- **Files** follow their record: whoever may see it may see them, whoever may make it may add and remove them.
- **Changing an order** needs the right to make one.
