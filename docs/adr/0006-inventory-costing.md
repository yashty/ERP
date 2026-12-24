# 0006. Company-wide weighted average in posting order

**Status:** Proposed. Depends on open questions 6 and 7.

**Decision.** Keep total quantity and total value per item for the company. An issue
takes its share of the value, and the last unit takes whatever is left. Costs are
fixed at posting and follow posting order, not document date.

**Alternatives.**
- *Recalculate history after a back-dated entry* (as Tally does): matches document
  dates, but changes posted cost of sales, which breaks immutability and closed
  periods.
- *Average per warehouse:* more detail, but every transfer changes costs.

**Consequences.** The Inventory account always equals the stock ledger. Stock value
for a past date can differ from a date-ordered calculation when entries are late, and
that report will say so. Back-dated issues are checked against stock on every later
date, so history cannot go negative. Postings of the same item queue on one row lock.
