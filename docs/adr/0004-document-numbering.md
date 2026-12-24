# 0004. Gapless numbers from a locked counter

**Status:** Proposed

**Decision.** Drafts have no number. When a document is posted, the last step locks
the counter row for its series and financial year, adds one and writes the number.
If the transaction fails, the counter rolls back too, so no gap appears. A cancelled
document keeps its number.

- PostgreSQL sequences are not used, because they skip numbers on rollback.
- Tax documents are limited to 16 characters, upper case, letters, digits, `-` and
  `/`. The year is part of the format, for example `INV/26-27/00042`.
- Within a series, an invoice cannot be dated earlier than the last one posted. A
  separate series can be used for late entries.

**Consequences.** Postings in one series happen one at a time. Nothing slow, such
as a network call, may run inside a posting. Tests post in parallel, force
failures and check for gaps and duplicates.
