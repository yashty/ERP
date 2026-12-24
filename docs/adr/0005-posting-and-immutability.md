# 0005. Atomic posting and correction by reversal

**Status:** Proposed

**Decision.** A single posting command writes the document's posted state, stock
movements, journal, open items, number and outbox rows in one transaction. The
posting rules name account *roles*, which each tenant maps to accounts.

The database checks balance at commit, refuses postings to closed periods, and
refuses changes to posted rows. Corrections post a linked reversal. Later status,
such as "paid" or "e-invoice accepted", is derived or kept in separate tables.

Periods have three states: open, soft-closed (accountants only) and closed.
Balances are summed from journal lines, with a snapshot saved when a period closes.

**Consequences.** Users see "Cancel" and "Correct", which run a reversal and open a
pre-filled replacement draft, so they need no accounting knowledge. A wrong
invoice uses up its number.
