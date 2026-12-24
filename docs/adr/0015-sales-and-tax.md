# 0015. Sales and GST

**Status:** Accepted with Phase 5, or revisit then. The CA should review the points marked CA.

## GST rules are data

- **No rate or GST rule is written in the program.** An operator loads a rule file that names who
  confirmed it, when, and from which sources. Without one, a company registered under GST cannot
  invoice. See [tax rules](../tax-rules.md).
- The file in `apps/api/test/fixtures` is **made up**. Production refuses it, and every document made
  with it prints "TEST ONLY".
- Each invoice keeps the code of its rules, and each line its rate, so a later change never alters it.
- Items without a rate cannot be invoiced. The error names them.
- Composition dealers and exports are refused, not guessed.

## Amounts

- **CA:** freight on an invoice is spread over the lines by value and taxed with them.
- **CA:** each tax part of each line is rounded once to a paisa. The total is rounded to a rupee when
  the company's setting says so.

## Changing an invoice

- **CA:** an invoice can be cancelled only on a date in its own month. Later, a credit note corrects it.
- Credit and debit notes cannot be cancelled. A note in the other direction corrects them.
- A return uses the price of the invoice less earlier price cuts, and the cost the goods left at. The
  last return takes any odd paise, so notes never add up to more than the invoice.
- **CA:** damaged goods that come back are written off. Giving back their GST credit is typed by hand.
- **CA:** goods sent on approval and returned need the whole delivery to be cancelled.

## Credit limit

- What counts: unpaid invoices and goods sent without an invoice, less advances. Open orders do not count.
- Two sales to one customer wait for each other, so they cannot share the last of the credit.
- A sale over the limit, or with old dues, waits for someone else. So does a large discount, measured
  against the customer's usual price.

## Credit on purchases

- **CA:** credit moves from "awaiting" to "available" only when a person accepts it. Without a matching
  GSTR-2B line they must say why.
- Bills match by GSTIN and bill number, ignoring spaces, signs and leading zeros. Returns have no
  common number, so they match by amount within 90 days.

## PDFs and links

- PDFs are made when asked for, from stored data, and not kept. Chromium prints them with JavaScript
  and network off. New libraries: `playwright-core` to drive it, `qrcode-generator` for the QR code.
- A link for a customer holds a signed token, opens one document, and ends after 30 days.

## E-invoices

- The invoice is posted first and a job sends it, as in [ADR 0009](0009-e-invoice-submission.md).
- **Only a test provider exists.** Its numbers start with `TEST-`. The real one needs a GSP contract.
- An invoice cannot be cancelled while its e-invoice or e-way bill is active.

## Left out

- Exports, invoice-level discounts, and choosing between several number series.
- E-way bills for transfers and for goods sent without an invoice.
- The GSTN upload format (JSON). The month can be downloaded as Excel for the CA.
- The GSTIN of a third person who receives the goods.
