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
| Buying to paying | Complete | 7, 8, 10, 12, 13, 15, 17 |
| Selling to collecting | Complete | 9, 11, 12, 13, 18, 20 |
| Stock and warehouse | Complete | 8, 17, 19 |
| Books and closing | Complete for a trader | 14, 20, 21, 22, 23 |
| GST | Built. Waits for rules a CA has signed, and a real e-invoice provider | 15, 25 |
| Making goods, job work | Complete for simple recipes | 17 |
| Staff and salaries | Attendance to payment. Waits for rates a CA has signed | Hiring, leave requests, claims for expenses |

## Built: numbers 1 to 6

| # | Was missing | Now | Still open |
|---|---|---|---|
| 1 | Print or send a purchase order | *Print* and *WhatsApp* on the order. People who may not see costs print it without prices | |
| 2 | Receipt for money, payment slip, debit note for goods sent back | The same two buttons on each | |
| 3 | A supplier's credit without goods | On the bill: *Price or discount changed*. For the whole year: *Credits from suppliers* | The CA's word on P17, P18 and T59 |
| 4 | Goods returned without one of our invoices | *Return without an invoice*, on *Credit and debit notes* | The CA's word on T60 |
| 5 | Set-off, and writing back old dues to suppliers | On *Customer dues* and *Supplier dues* | The CA's word on P19 and P20. GST credit after 180 days is number 15 |
| 6 | Our own invoice and payment voucher under reverse charge | *Self-invoices*, with the last day for each. *Home* reminds of them. The payment slip becomes a payment voucher | Works only once a CA has confirmed T54 to T58. The e-invoice number for it is number 25 |

**Number 16 is built too** (request to buy, asking several suppliers, comparing their offers, and a link for a supplier to
answer): see [ADR 34](adr/0034-sourcing.md) and [ADR 35](adr/0035-supplier-quote-link.md). Still open there: splitting one request between suppliers.

## Build next

| # | Missing | What happens today | How we know |
|---|---|---|---|
| 25 | **E-invoice number for self-invoices,** needed from 1 January 2027 by businesses above ₹5 crore. First in line if a pilot company is that large | From that date the screen says that the number must come from the portal. An invoice without one does not count | Code. The rule is T58 in [tax rules](tax-rules.md), from secondary sources: a CA must confirm |
| 7 | **Freight that is billed later** by someone else, added to the cost of goods | Freight goes into the cost only when it is on the supplier's own bill. Otherwise it is an expense, and the profit of an item looks too good. A purchase order has no amount for freight either; it is written in the notes ([ADR 34](adr/0034-sourcing.md)) | Code |
| 8 | **Claims:** expired and broken goods, and schemes that the manufacturer pays back. What was claimed, accepted, and is still open | Such goods can be returned or written off. Nobody can see what is still owed | Code |
| 9 | **Sending:** transporter, lorry receipt number, which van takes which invoices, proof that goods arrived, cash collected on the way | Transporter and vehicle exist only for an e-way bill. The salesman's page takes orders but no money | Code |
| 10 | **Small suppliers** (Udyam) who must be paid within 15 or 45 days, or the expense counts only when paid | No mark on the supplier, no list | Code |
| 11 | **Warning when selling below cost** | Only a discount off the list price is checked. Without a list price, goods that cost ₹50 were sold at ₹1 without a word | Tried |
| 12 | **Orders that are late,** from suppliers and to customers, as a list with dates and quantities | Open orders are listed, but no report shows what is late | Code |
| 13 | **Change an order** after saving | Cancel or close it, and enter it again. A purchase order can be copied; a sales order cannot | Code |
| 14 | **Files kept with a document,** such as the supplier's bill | Photos are erased after 30 days at the latest | Code |
| 15 | **GST credit given back** when a supplier is not paid within 180 days | Known, T19 in [tax rules](tax-rules.md) | Code |

## Later, or when a customer asks

| # | Missing | Who needs it |
|---|---|---|
| 17 | Checking quality on arrival, with goods kept apart until they pass. A separate warehouse can stand in | Food, medicine, makers of goods |
| 18 | Long agreements with prices and quantities, drawn on by orders. Goods sent straight from supplier to customer | Few traders |
| 19 | Serial numbers and warranty | Electronics, machines. **For them it belongs at the top** |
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

Ask the pilot companies. Our guess is 9 (what the van brings back) and 8 (claims), because money is lost there without anybody seeing it.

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
