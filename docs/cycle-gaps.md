# Business cycles: what is missing

Checked on 26 December 2026. The usual cycles of an ERP were compared with **the code**, not with our design documents. **Numbers 1 to 6 were built on the same day**, see [ADR 36](adr/0036-credits-returns-and-self-invoices.md).

**How sure this is.** "Tried" means that the step was tried on a test company and refused, or that its address does not exist. "Code" means that no
table, field or endpoint for it was found. What other products do comes from search results that quote their makers, because those sites cannot be
opened from here. The order of importance is our judgement. Ask the pilot companies.

## In short

The main path of every cycle works, from order to payment. What is missing lies mostly **beside** that path: papers to hand out, corrections
without goods, and claims. Numbers 1 to 6 would have been met in the first weeks of a pilot, so they were built first.

| Cycle | Main path | Missing beside it |
|---|---|---|
| Buying to paying | Complete | What is still open below |
| Selling to collecting | Complete | 20 |
| Stock and warehouse | Complete | What is still open below |
| Books and closing | Complete for a trader | 20, 21, 22, 23 |
| GST | Built. Waits for rules a CA has signed, and a real e-invoice provider | Interest on credit given back |
| Making goods, job work | Complete for simple recipes | A quality check of goods made |
| Staff and salaries | Attendance to payment. Waits for rates a CA has signed | Hiring, leave requests, claims for expenses |

## Built: numbers 1 to 6

| # | Was missing | Now | Still open |
|---|---|---|---|
| 1 | Print or send a purchase order | *Print* and *WhatsApp* on the order. People who may not see costs print it without prices | |
| 2 | Receipt for money, payment slip, debit note for goods sent back | The same two buttons on each | |
| 3 | A supplier's credit without goods | On the bill: *Price or discount changed*. For the whole year: *Credits from suppliers* | The CA's word on P17, P18 and T59 |
| 4 | Goods returned without one of our invoices | *Return without an invoice*, on *Credit and debit notes* | The CA's word on T60 |
| 5 | Set-off, and writing back old dues to suppliers | On *Customer dues* and *Supplier dues* | The CA's word on P19 and P20. GST credit after 180 days: number 15 |
| 6 | Our own invoice and payment voucher under reverse charge | *Self-invoices*, with the last day for each. *Home* reminds of them. The payment slip becomes a payment voucher | Works only once a CA has confirmed T54 to T58. The e-invoice number for it: number 25 |

**Number 16 is built too** (request to buy, asking several suppliers, comparing their offers, and a link for a supplier to
answer): see [ADR 34](adr/0034-sourcing.md) and [ADR 35](adr/0035-supplier-quote-link.md). Still open there: splitting one request between suppliers.

## Built next: numbers 7 to 15 and 25

See [ADR 37](adr/0037-beside-the-main-path.md). Server tests cover all of them. Trips, claims, files, changing a purchase order and marking a small supplier were also tried once in a browser. **The screens for freight, GST credit after 180 days, claims on money received and changing a sales order were not.** No browser test was added.

| # | Was missing | Now | Still open |
|---|---|---|---|
| 7 | Freight billed later | *Freight on goods* adds it to the cost | Freight paid without a bill. A purchase order still has no amount for freight |
| 8 | Claims | *Claims*: claimed, accepted, received, still open | The item lines of a claim: it is an amount and a description |
| 9 | Sending | *Trips*: vehicle, driver, transporter, LR number, invoices, arrived or came back, money received | No screen of its own for the driver's phone |
| 10 | Small suppliers | Mark them; the last day for each unpaid bill | The CA's word on L6 |
| 11 | Selling below cost | A warning on the invoice, for people who may see costs | Not on orders and quotations. A salesperson sees nothing |
| 12 | Late orders | Two reports | |
| 13 | Change an order | *Change*: a new one takes its place, with a new number | |
| 14 | Files with a document | PDF and photos on orders, receipts, bills, credits, deliveries, invoices, claims and trips | |
| 15 | GST credit after 180 days | Offered on *GST credit*, and claimed again after payment | The CA's word on T19. Interest |
| 25 | E-invoice number for self-invoices | Typed in from the portal | Sending it to the portal |

## Built later: numbers 17 to 19

Server tests cover all of them, and one browser test goes through each once. **The screens for returns with serial numbers, opening numbers, a purchase agreement and batch goods sent straight were not tried.**

| # | Was missing | Now | Still open |
|---|---|---|---|
| 17 | Checking quality on arrival | An item is marked, and its goods are held until passed: see [ADR 39](adr/0039-quality-check-on-arrival.md) | Test values, checks in production |
| 18 | Long agreements, and goods sent straight from supplier to customer | *Agreements* that orders draw from, and *Buy from a supplier* on a customer's order: see [ADR 38](adr/0038-long-agreements.md) and [ADR 40](adr/0040-direct-shipping.md) | The CA's word on goods billed to one and sent to another |
| 19 | Serial numbers and warranty | Entered on the document, with a page to look a piece up: see [ADR 41](adr/0041-serial-numbers.md) | They are not demanded before posting |

## Later, or when a customer asks

| # | Missing | Who needs it |
|---|---|---|
| 20 | Interest on late payment, entries that repeat every month | Some |
| 21 | Fixed assets with depreciation. Today a journal by the CA | All, but once a year |
| 22 | Cost centres, budgets, profit by branch | Larger companies |
| 23 | Cash flow, and money expected in the coming weeks | Useful to owners, and small to build |
| 24 | Other currencies, imports and exports | Importers. Left out on purpose |

## What is there

So that nobody builds it twice.

- **Buying:** requisitions, quote requests and comparison, items to reorder with the last supplier, order with approval, goods in parts, bill compared with order and goods, bill from a photo, direct bills,
  expenses, free goods (at price 0, tried: the average cost falls as it should), returns, credits without goods, advances, part payments, self-invoices, TDS recorded, post-dated cheques.
- **Selling:** quotation, order, goods kept for an order, picking and packing, delivery before the invoice, invoice, credit limit and late payers, price lists, schemes,
  e-way bill on request, returns, credit and debit notes, receipts, advances, reminders, statements, bad debts, set-off, commission.
- **Stock:** transfers, counts, adjustments with approval, batches and expiry, shelves, tracing.
- **Books:** opening balances, bank matching, closing of months and years, profit and loss, balance sheet, export to Tally.
- **Approvals** need a second person. In a company with one user nothing waits, on purpose.

## A next step

Try the remaining screens in a browser, add browser tests, then ask the pilot companies what they still miss.

## Sources

Processes: Microsoft's catalogue for [buying](https://learn.microsoft.com/en-us/dynamics365/guidance/business-processes/source-to-pay-areas),
[selling](https://learn.microsoft.com/en-us/dynamics365/guidance/business-processes/order-to-cash-overview),
[stock and delivery](https://learn.microsoft.com/en-us/dynamics365/guidance/business-processes/inventory-to-deliver-overview) and
[books](https://learn.microsoft.com/en-us/dynamics365/guidance/business-processes/record-to-report-overview);
ERPNext on [buying](https://docs.frappe.io/erpnext/procurement-cycle-overview) and [freight billed later](https://docs.frappe.io/erpnext/landed-cost-voucher).

India: TallyPrime on [debit notes without goods](https://help.tallysolutions.com/tally-prime/purchase-process/purchase-returns-tally/);
Marg on [expired and broken goods](https://care.margcompusoft.com/marg-book/brk-exp-issue/175716/9/What-is-the-process-of);
[Rule 47A, own invoice within 30 days](https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/rules/cgst_rules/active/chapter6/rule47a_v1.00.html) (the page did not
open from here; a CA must confirm), read as [Notification 20/2024](https://gstcouncil.gov.in/sites/default/files/2024-10/ct-20-2024.pdf); [paying small suppliers in 45 days](https://busy.in/accounting/section-43bh-msme-payment-rule-and-45-day-limit-explained/).
