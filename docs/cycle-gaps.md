# Business cycles: what is missing

Checked on 26 December 2026. The usual cycles of an ERP were compared with **the code**, not with our design documents. Nothing was built.

**How sure this is.** "Tried" means that the step was tried on a test company and refused, or that its address does not exist. "Code" means that no
table, field or endpoint for it was found. What other products do comes from search results that quote their makers, because those sites cannot be
opened from here. The order of importance is our judgement. Ask the pilot companies.

## In short

The main path of every cycle works, from order to payment. What is missing lies mostly **beside** that path: papers to hand out, corrections
without goods, and claims. **Numbers 1 to 6 will probably be met in the first weeks of a pilot.**

| Cycle | Main path | Missing beside it |
|---|---|---|
| Buying to paying | Complete | 1, 2, 3, 6, 7, 8, 10, 12, 15, 16, 17 |
| Selling to collecting | Complete | 2, 4, 9, 11, 12, 13, 18, 20 |
| Stock and warehouse | Complete | 8, 17, 19 |
| Books and closing | Complete for a trader | 5, 14, 20, 21, 22, 23 |
| GST | Built. Waits for rules a CA has signed, and a real e-invoice provider | 6, 15 |
| Making goods, job work | Complete for simple recipes | 17 |
| Staff and salaries | Attendance to payment. Waits for rates a CA has signed | Hiring, leave requests, claims for expenses |

## Build first

| # | Missing | What happens today | How we know |
|---|---|---|---|
| 1 | **Print or send a purchase order** | The order can be saved, but the supplier cannot be given it | Tried |
| 2 | **Print or send** a receipt for money, a payment slip, and the debit note for goods sent back | Only on the screen. A customer who pays cash gets no receipt | Tried |
| 3 | **A supplier's credit without goods:** price difference, discount after the sale, scheme money | A return needs goods, and a journal may not touch suppliers' balances. The GST credit cannot be lowered either | Code, a test of ours |
| 4 | **Goods returned without one of our invoices:** sold before the company moved in, or nobody knows which invoice | A credit note needs an invoice. In the pilot **every return of older goods** meets this | Tried |
| 5 | **Set off** what someone owes us as a customer against what we owe them as a supplier, and **write back** a supplier's old balance | Only customers' dues can be written off | Tried |
| 6 | **Our own invoice and payment voucher** for purchases under reverse charge from someone without GSTIN | The tax is posted, but neither paper is made. The law gives 30 days for the invoice. **Not yet in the list for the CA** | Code |

## Build next

| # | Missing | What happens today | How we know |
|---|---|---|---|
| 7 | **Freight that is billed later** by someone else, added to the cost of goods | Freight goes into the cost only when it is on the supplier's own bill. Otherwise it is an expense, and the profit of an item looks too good | Code |
| 8 | **Claims:** expired and broken goods, and schemes that the manufacturer pays back. What was claimed, accepted, and is still open | Such goods can be returned or written off. Nobody can see what is still owed | Code |
| 9 | **Sending:** transporter, lorry receipt number, which van takes which invoices, proof that goods arrived, cash collected on the way | Transporter and vehicle exist only for an e-way bill. The salesman's page takes orders but no money | Code |
| 10 | **Small suppliers** (Udyam) who must be paid within 15 or 45 days, or the expense counts only when paid | No mark on the supplier, no list | Code |
| 11 | **Warning when selling below cost** | Only a discount off the list price is checked. Without a list price, goods that cost ₹50 were sold at ₹1 without a word | Tried |
| 12 | **Orders that are late,** from suppliers and to customers, as a list with dates and quantities | Open orders are listed, but no report shows what is late | Code |
| 13 | **Change an order** after saving | Cancel or close it, and enter it again | Tried for purchases, code for sales |
| 14 | **Files kept with a document,** such as the supplier's bill | Photos are erased after 30 days at the latest | Code |
| 15 | **GST credit given back** when a supplier is not paid within 180 days | Known, T19 in [tax rules](tax-rules.md) | Code |

## Later, or when a customer asks

| # | Missing | Who needs it |
|---|---|---|
| 16 | Request to buy, asking several suppliers for a price, comparing offers | Companies where many people ask for goods |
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

- **Buying:** items to reorder with the last supplier, order with approval, goods in parts, bill compared with order and goods, bill from a photo, direct bills,
  expenses, free goods (at price 0, tried: the average cost falls as it should), returns, advances, part payments, TDS recorded, post-dated cheques.
- **Selling:** quotation, order, goods kept for an order, picking and packing, delivery before the invoice, invoice, credit limit and late payers, price lists, schemes,
  e-way bill on request, returns, credit and debit notes, receipts, advances, reminders, statements, bad debts, commission.
- **Stock:** transfers, counts, adjustments with approval, batches and expiry, shelves, tracing.
- **Books:** opening balances, bank matching, closing of months and years, profit and loss, balance sheet, export to Tally.
- **Approvals** need a second person. In a company with one user nothing waits, on purpose.

## A first step

Numbers 1 to 5 before the pilot, because each one stops somebody in the middle of their work, and none needs a new outside service. Number 3 needs
the CA's word on the GST, and number 6 goes to the CA first.

## Sources

Processes: Microsoft's catalogue for [buying](https://learn.microsoft.com/en-us/dynamics365/guidance/business-processes/source-to-pay-areas),
[selling](https://learn.microsoft.com/en-us/dynamics365/guidance/business-processes/order-to-cash-overview),
[stock and delivery](https://learn.microsoft.com/en-us/dynamics365/guidance/business-processes/inventory-to-deliver-overview) and
[books](https://learn.microsoft.com/en-us/dynamics365/guidance/business-processes/record-to-report-overview);
ERPNext on [buying](https://docs.frappe.io/erpnext/procurement-cycle-overview) and [freight billed later](https://docs.frappe.io/erpnext/landed-cost-voucher).

India: TallyPrime on [debit notes without goods](https://help.tallysolutions.com/tally-prime/purchase-process/purchase-returns-tally/);
Marg on [expired and broken goods](https://care.margcompusoft.com/marg-book/brk-exp-issue/175716/9/What-is-the-process-of);
[Rule 47A, own invoice within 30 days](https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/rules/cgst_rules/active/chapter6/rule47a_v1.00.html) (the page did not
open from here; a CA must confirm); [paying small suppliers in 45 days](https://busy.in/accounting/section-43bh-msme-payment-rule-and-45-day-limit-explained/).
