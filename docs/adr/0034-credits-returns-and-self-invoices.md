# 34. Credits without goods, returns without an invoice, set-off, self-invoices, and their papers

Status: accepted. The rules T54 to T60 in the [tax rules](../tax-rules.md) and the postings P17 to P20, S15 and S17 still need a
chartered accountant.

## Context

The check of [business cycles](../cycle-gaps.md) found six gaps beside the main path. Each one stops somebody in the middle of their work:
a supplier who cannot be sent an order, a customer without a receipt, a price cut nobody can enter.

## Decision

- **One way to print.** `kernel/print-sheet.ts` draws every paper, and `kernel/share-links.ts` makes every link. A module says who may share and
  gives the file. Papers for suppliers show prices only to people who may see costs. The supplier's link always has them, so only
  such a person can make it.
- **A slip for money is one paper with three names.** Money in is a receipt, money out a payment advice, and a payment voucher when it pays a bill
  under reverse charge (T56). A receipt by cheque says that it counts once the cheque is cleared.
- **A supplier's credit has three reasons.** A *price difference* belongs to lines of a bill and lowers the value of stock. The share of what is
  sold already goes to Purchase price difference, as with a bill that differs from the receipt. A *discount* or *scheme* is income (Discount received)
  and leaves the cost alone. What the bill cannot take becomes money the supplier owes.
- **GST changes only with the supplier's own credit note**, with its number and date. The person copies the amounts, as with a bill. The credit then
  goes into the same matching with 2B as bills do. Without that note our paper asks the supplier for one.
- **No more than was billed.** Returns and credits share one limit for each bill line. The bill is locked while it is checked. A return after a price
  cut is worth the lower price, and after a discount on the whole bill its share of it. A random-order test guards this.
- **A return without an invoice always makes a credit note**, and its amount an advance that the customer may use or get back. It always asks a second person,
  because nothing shows that the goods were sold here. In a company with one user nothing waits, as everywhere.
- **GST in such a return needs the old invoice**: number and date, a date before the books began, and within the time limit (T15). An invoice after that day
  is in the program, so the return starts from there. Rate and state are copied from the old invoice.
- **Goods come in at the average cost of today**, or at a typed cost. An item without any cost is refused, so that no stock is worth nothing by accident.
- **Set-off** is one journal in which both sides must be equal. **Writing back** a supplier's old due is income in an account of its own. One entry goes one way, so a loss never
  hides behind a gain. Both follow the limit for journals.
- **A self-invoice posts nothing.** The bill already did. It adds the HSN codes and rates, and its GST must agree with the bill within ₹1 for each part; the rest goes to the
  largest line. One for each bill. It needs the `selfInvoice` entry of a confirmed rule file, else it is refused.
- **Locks:** bill, then open items, then number series, as with returns.

## Consequences

- An old return cannot be cancelled. A new invoice for the same goods corrects it.
- A return of damaged goods without an invoice posts no loss: their cost was booked in the old program.
- **Not built:** the e-invoice for self-invoices from 1 January 2027 (T58). The screen says so. A payment voucher for an advance to a supplier under
  reverse charge, paid before the bill. A new self-invoice after goods under reverse charge went back. One self-invoice for a whole month. GST credit given back after
  180 days (T19): writing back a due only warns about it.
- Money that a supplier pays for a service, such as space on a shelf, is a sale of ours. It needs an invoice and not a credit. The screen says so.
