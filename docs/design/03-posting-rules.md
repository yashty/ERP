# Posting rules

What each document does to the ledger and to stock when it is posted. **Please
have a CA review this file.** Account names are defaults; each tenant maps them
through account roles.

## Principles

- Everything on a row posts in one transaction, or nothing does.
- Post-dated cheques post nothing until they go to the bank (S-rules for receipts apply then).
- Quotations, orders, transfers inside one GST registration and stock counts have
  no journal.
- To undo a posted document, a reversal is posted with debits and credits swapped
  and stock moved back. The original stays, marked by its link to the reversal. A
  reversal is dated in an open period.
- One control account each for receivables, payables, inventory and GST. Manual
  journals cannot touch them, so the ledger always agrees with the party, stock
  and tax records.

## Opening balances

| Document | Debit | Credit | Stock |
|---|---|---|---|
| Opening stock | Inventory | Opening balance difference | + quantity and value |
| Opening customer dues (bill by bill) | Trade receivables | Opening balance difference | none |
| Opening supplier dues (bill by bill) | Opening balance difference | Trade payables | none |
| Opening bank, assets, loans, capital, GST credits | The account, or the difference account | The other side | none |

After a complete import, "Opening balance difference" is zero. The wizard shows
what remains, and the first period cannot be closed until it is zero.

## Procure to pay

| # | Document | Debit | Credit | Stock |
|---|---|---|---|---|
| P1 | Purchase order | none | none | none (shows as expected) |
| P2 | Goods receipt | Inventory, at order price before GST | Goods received, not billed | + quantity |
| P3 | Supplier bill, matched to receipt | Goods received, not billed; GST credit awaiting 2B (CGST, SGST or IGST) | Trade payables, bill total | none |
| P4 | Bill price differs from receipt price (higher shown) | Inventory for the share still in stock; Purchase price difference for the share already sold | Goods received, not billed | value only |
| P5 | Direct bill (goods and bill together) | Inventory; GST credit awaiting 2B | Trade payables | + quantity |
| P6 | Freight and other charges on the bill | Inventory, spread by value (or Freight expense, if chosen); GST credit | Trade payables | value only |
| P7 | GST credit not allowed by law | Inventory or the expense, instead of GST credit | Trade payables | value only |
| P8 | Expense or service bill | Expense; GST credit awaiting 2B | Trade payables | none |
| P9 | Reverse-charge bill | Expense or Inventory; GST credit awaiting 2B | Trade payables, without tax; Reverse-charge GST payable | as P5 or P8 |
| P10 | Return before billing | Goods received, not billed, at receipt price | Inventory at average cost; difference to Purchase price difference | − quantity |
| P11 | Return after billing (debit note) | Trade payables | Inventory at average cost; GST credit reversed; difference to Purchase price difference | − quantity |
| P12 | Payment to supplier | Trade payables | Bank or Cash; Discount received, if any | none |
| P13 | Advance to supplier | Advances to suppliers | Bank or Cash | none |
| P14 | Advance set against a bill | Trade payables | Advances to suppliers | none |
| P15 | Income-tax TDS on purchase, where it applies | Trade payables | TDS payable | none |
| P16 | GSTR-2B line matched and accepted | GST credit available | GST credit awaiting 2B | none |
| P17 | Supplier lowers a price, no goods go back | Trade payables | Inventory for the share still in stock, Purchase price difference for the rest; GST credit awaiting 2B, if their note has GST | value only |
| P18 | Discount or scheme money from a supplier | Trade payables, or Advances to suppliers when no bill is open | Discount received; GST credit awaiting 2B, if their note has GST | none |
| P19 | Old due to a supplier written back | Trade payables or Advances from customers | Old dues written back | none |
| P20 | Set-off of a party that buys and sells | Trade payables or Advances from customers | Trade receivables or Advances to suppliers | none |

Our own invoice for a purchase under reverse charge posts nothing, because P9 did. **For the CA:** should scheme money
(P18) lower the cost of the goods instead of being income?

P6 and P7: charges on goods that are already sold go to Purchase price
difference, as in P4.

**P21, freight billed later:** Inventory (share of goods still in stock) and Purchase price difference (the rest) are debited, and the
expense account of the freight bill's line is credited.

## Order to cash

| # | Document | Debit | Credit | Stock |
|---|---|---|---|---|
| S1 | Quotation, sales order | none | none | Order reserves stock |
| S2 | Dispatch with invoice (the default) | Trade receivables, invoice total | Sales, before GST; Output CGST and SGST, or IGST; Cess | − quantity |
| | and, in the same transaction | Cost of goods sold | Inventory at average cost | |
| S3 | Delivery without invoice | Goods delivered, not invoiced | Inventory at average cost | − quantity |
| S4 | Invoice for an earlier S3 delivery | As S2, first line; Cost of goods sold | As S2, first line; Goods delivered, not invoiced | none |
| S5 | Freight or packing charged to customer | Trade receivables | Freight recovered; Output GST | none |
| S6 | Round-off to whole rupee | Trade receivables or Round-off | Round-off or Trade receivables | none |
| S7 | Credit note, goods returned | Sales returns; Output GST | Trade receivables | |
| | and, for goods put back in stock | Inventory at the cost they left at | Cost of goods sold | + quantity |
| | or, for damaged goods | Stock written off | Cost of goods sold | none |
| S8 | Credit note, price correction or discount with GST | Sales returns or Discount allowed; Output GST | Trade receivables | none |
| S9 | Commercial credit note without GST | Discount allowed | Trade receivables | none |
| S10 | Debit note, customer under-charged | Trade receivables | Sales; Output GST | none |
| S11 | Receipt from customer | Bank or Cash; Discount allowed, if any | Trade receivables | none |
| S12 | Advance from customer (goods) | Bank or Cash | Advances from customers | none |
| S13 | Advance set against an invoice | Advances from customers | Trade receivables | none |
| S14 | Cheque bounced | Trade receivables (invoice reopens). Bank charges are entered separately | Bank | none |
| S15 | Bad debt written off | Bad debts | Trade receivables | none |
| S16 | TDS deducted by customer | TDS receivable | Trade receivables | none |
| S17 | Return without one of our invoices | Sales returns; Output GST, only with the old invoice | Advances from customers | |
| | and, for goods put back in stock | Inventory at today's average or a typed cost | Cost of goods sold | + quantity |

S16 is entered with the receipt. A **price cut** (S8) always goes to Sales returns.

**S2 or S3?** GST law generally expects the tax invoice at or before removal of
goods, and allows a delivery challan alone only in listed cases. So "Dispatch"
creates the invoice by default, and S3 asks for a reason. See question 5.

## Inventory

| # | Document | Debit | Credit | Stock |
|---|---|---|---|---|
| I1 | Transfer sent and received, same GST registration | none | none | − source, + in transit; then − in transit, + destination |
| I2 | Transfer sent to a warehouse of another GSTIN | GST waiting for 2B (receiving GSTIN) | Output GST (sending GSTIN) | as I1, at cost |
| I3 | Adjustment, stock found | Inventory at average cost | Stock gain | + quantity |
| I4 | Adjustment, stock lost, damaged or expired | Stock written off | Inventory at average cost | − quantity |
| I5 | GST credit reversed on goods in I4 | Stock written off | GST credit reversed | none |
| I6 | Free samples given out | Sales promotion | Inventory at average cost; GST credit reversed | − quantity |

Putting goods on a shelf, or moving them to another shelf of the same warehouse, posts nothing.
Picking and packing post nothing either and leave the stock as it is. The invoice or delivery made from the
picked goods posts as any other.

## Production

Not reviewed by a chartered accountant yet. See [ADR 0031](../adr/0031-production.md).

| # | Document | Debit | Credit | Stock |
|---|---|---|---|---|
| M1 | Material used | Work in progress | Inventory at average cost | − quantity |
| | Material brought back | Inventory, at the cost it went in with | Work in progress | + quantity |
| M2 | Job worker's charge, at the agreed rate, when the goods come | Work in progress | Goods received, not billed | none |
| M3 | Own work, only if the recipe has a rate | Work in progress | Production cost recovered | none |
| M4 | Finished goods, or parts of goods taken apart | Inventory at cost | Work in progress | + quantity |
| M5 | By-product, at the rate in the recipe | Inventory | Work in progress | + quantity |
| M6 | Loss when an order is closed | Production loss | Work in progress | none |
| M7 | Goods sent to a job worker, or sent back unused | none | none | moves between our warehouse and the job worker's place |

Make goods posts M1, M3, M4 and M5 in one journal, so nothing stays in work. For orders, Work in progress always equals
the cost in the started orders. The job worker's bill then posts like a bill for goods received: it clears what M2 put there,
and a difference changes the value of the goods. See [ADR 0032](../adr/0032-job-work.md).
Releasing or cancelling an order posts nothing.

## Payroll

Not reviewed by a chartered accountant yet. See [ADR 0033](../adr/0033-payroll.md) and [payroll rules](../payroll-rules.md).

| # | Document | Debit | Credit |
|---|---|---|---|
| Y1 | Pay run approved | Salaries from pay runs; Employer's PF and ESI, with the PF insurance and administration charge | Salaries payable; PF, ESI, professional tax and TDS payable; Staff advances, for what is taken back |
| Y2 | Salaries paid | Salaries payable | Bank or Cash |
| Y3 | Advance given | Staff advances | Bank or Cash |
| | Money came back from an advance | Bank or Cash | Staff advances |
| | Advance from before this software was used | Staff advances | Opening balance difference |
| Y4 | Paid to the PF, ESI or a tax office | PF, ESI, professional tax or TDS payable | Bank or Cash |

Y1 is one entry with totals only, so nobody reads one person's salary from the accounts. If one person alone is paid, the entry shows
that amount, but no name. **A deduction the company agreed with a person**, such as rent for a room, makes the salary expense
smaller. There is no account of its own for money that has to be passed on, such as an insurance premium: enter that by journal.
A pay run nobody was paid from can be cancelled, which reverses Y1. After that, a mistake becomes a line in the next month.

## Bank, tax and close

| # | Document | Debit | Credit |
|---|---|---|---|
| A1 | Contra (cash to bank, bank to bank) | Receiving account | Giving account |
| A2 | Bank charges or interest found in reconciliation | Bank charges, or Bank | Bank, or Interest income |
| A3 | Manual journal | Any non-control account | Any non-control account |
| A4 | Monthly GST set-off | Output CGST, SGST, IGST | GST credit available, in the legal order; remainder to GST payable |
| A5 | GST paid | GST payable; Reverse-charge GST payable; Interest and late fee | Bank |
| A6 | TDS paid | TDS payable | Bank |
| A7 | Year close | Income accounts | Expense accounts; net to Retained earnings |
| A8 | Reversal of any document | The original credits | The original debits |
| A9 | GST credit given back, supplier not paid (T19). Claiming it again is the reverse | GST credit given back | GST credit available |

A7 is marked `year_close` and left out of the P&L report, so last year's P&L still
shows its figures.

## Costing: weighted average

The system stores total **quantity** and total **value** per item for the whole
company, and does not store a rounded average.

- Receipt: add quantity and value.
- Issue: value = `round(total value × quantity issued ÷ total quantity)`. When an
  issue empties the stock, it takes all the remaining value, so no stray paise are
  left behind.
- Return from customer: comes back at the cost it left at.
- Costs follow **posting order**. A back-dated receipt does not change the cost of
  sales that are already posted. See question 6.
- If a tenant allows negative stock, goods go out at the last known average. The
  next receipt posts the correction to Purchase price difference.

**Invariant, tested and checked nightly:** Inventory account balance = sum of
stock movement values = sum of item cost positions.

## Rounding (one shared function)

1. Round half away from zero, to 2 decimals.
2. Line taxable value = `round(quantity × price − line discount)`. An invoice-level
   discount is spread over lines by value; the last paise go to the largest
   remainders so the total is exact.
3. Tax is worked out per line and per component. CGST and SGST are each computed
   at half the rate, so they are always equal.
4. Document totals are sums of rounded lines, never recomputed.
5. The grand total is rounded to the nearest rupee through Round-off. Tenants can
   turn this off.

## Worked example

Intra-state, 18% GST, item starts with no stock.

| Step | Debit | Credit |
|---|---|---|
| Receive 100 at ₹50 | Inventory 5,000.00 | Goods received, not billed 5,000.00 |
| Sell 40 at ₹80, dispatched with invoice | Trade receivables 3,776.00 | Sales 3,200.00; Output CGST 288.00; Output SGST 288.00 |
| | Cost of goods sold 2,000.00 | Inventory 2,000.00 |
| Bill arrives at ₹52, tolerated | Goods received, not billed 5,000.00; Inventory 120.00 (60 in stock × ₹2); Purchase price difference 80.00 (40 sold × ₹2); GST credit CGST 468.00, SGST 468.00 | Trade payables 6,136.00 |

Afterwards: 60 in stock worth 3,120.00 (₹52 each), Goods received not billed is
zero, and gross profit is 3,200 − 2,000 − 80 = 1,120.00, the same as if the ₹52
price had been known from the start.
