# Architecture decisions

0001 to 0009 were accepted with the Phase 0 approval on 24 December 2026.

| ADR | Decision |
|---|---|
| [0001](0001-modular-monolith.md) | One modular monolith with enforced boundaries |
| [0002](0002-tenant-isolation.md) | Tenant isolation with row-level security |
| [0003](0003-money-and-rounding.md) | Decimal money and one rounding function |
| [0004](0004-document-numbering.md) | Gapless numbers from a locked counter |
| [0005](0005-posting-and-immutability.md) | Atomic posting and correction by reversal |
| [0006](0006-inventory-costing.md) | Company-wide weighted average in posting order |
| [0007](0007-audit-log.md) | Audit log written by database triggers |
| [0008](0008-identity-and-sessions.md) | Keycloak for login, roles in our database |
| [0009](0009-e-invoice-submission.md) | E-invoice sent after posting |
| [0010](0010-foundation-choices.md) | Choices made while building Phase 1 |
| [0011](0011-built-in-sign-in.md) | Sign-in built into the app instead of Keycloak |
| [0012](0012-masters-and-import.md) | Masters and Excel import |
| [0013](0013-ledger-and-approvals.md) | Ledger, money and approvals |
| [0014](0014-stock-and-purchases.md) | Stock and purchases |
| [0015](0015-sales-and-tax.md) | Sales and GST |
| [0016](0016-reports-and-exports.md) | Reports, exports and Tally |
| [0017](0017-billing.md) | Plans, payment and unpaid accounts |
| [0018](0018-staff-and-support.md) | Two-step login, support access and the staff console |
| [0019](0019-operations-and-privacy.md) | Clean-up, monitoring and privacy |
| [0020](0020-load-and-restore.md) | Proof of speed and of the backup |
| [0021](0021-free-goods-and-schemes.md) | Free goods and schemes |
| [0022](0022-salespeople-and-routes.md) | Salespeople, routes and commission |
| [0023](0023-orders-from-the-shop.md) | Orders from the shop |
| [0024](0024-payment-reminders.md) | Payment reminders |
| [0025](0025-orders-without-internet.md) | Orders without internet |
| [0026](0026-upi-and-bill-photos.md) | Paying by UPI, and supplier bills from a photo |
| [0027](0027-post-dated-cheques.md) | Post-dated cheques |
| [0028](0028-several-gstins.md) | Several GSTINs in one company |
| [0029](0029-shelves.md) | Shelves, and a minimum for each warehouse |
| [0030](0030-picking-and-packing.md) | Picking, packing, scanning and labels |
| [0031](0031-production.md) | Recipes, Make goods, production orders and tracing |
| [0032](0032-job-work.md) | Job work: goods made by someone outside |
| [0033](0033-payroll.md) | Payroll |
| [0034](0034-sourcing.md) | Requisitions, requests for quotation and supplier quotes |
| [0035](0035-supplier-quote-link.md) | A supplier's link for sending a quote |
| [0036](0036-credits-returns-and-self-invoices.md) | Credits without goods, returns without an invoice, set-off, self-invoices, and their papers |
| [0037](0037-beside-the-main-path.md) | Freight billed later, late orders, small suppliers, changing orders, credit after 180 days, files, claims and trips |
| [0038](0038-long-agreements.md) | Long agreements with prices and quantities |
| [0039](0039-quality-check-on-arrival.md) | Holding goods until they pass a quality check |
| [0040](0040-direct-shipping.md) | Goods sent straight from the supplier to the customer |
| [0041](0041-serial-numbers.md) | Serial numbers and warranty |
| [0042](0042-field-collections.md) | Dues and money on the salesperson's phone |
| [0043](0043-rules-in-the-console.md) | Tax and payroll rules in the staff console |
