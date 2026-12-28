# 41. Serial numbers and warranty

Status: accepted.

## Context

Number 19 of [business cycles](../cycle-gaps.md): sellers of electronics and machines must say which piece went to whom, and whether it
is still under warranty.

## Decision

- An item can be marked *Each piece has a serial number*, with a warranty in months.
- Numbers are written against a saved goods receipt, supplier bill, delivery, invoice, goods return or purchase return, on the document
  itself. **Posting does not wait for them.** A shop can bill in a hurry and scan later; the *Serial numbers* page lists what is still
  missing from the last 90 days. Stock and accounts never depend on them.
- What is written must be possible: a piece is received before it is sold, is sold once until it comes back, and no document has more
  numbers than pieces. Pieces that were in stock before can be entered, up to the stock there is.
- A cancelled document's numbers no longer count. Saving a document's numbers again replaces them; the audit history keeps the old ones.
- The warranty runs from the date of the delivery or invoice, and is kept with the sale.
- **Not built:** demanding numbers before posting, choosing numbers while billing, numbers for transfers, adjustments and production
  (a piece is not tied to a warehouse), numbers printed on the invoice, warranty claims and repair jobs.
