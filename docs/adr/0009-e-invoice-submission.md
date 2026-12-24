# 0009. E-invoice sent after posting

**Status:** Accepted

**Context.** The government portal can be slow or down. Calling it inside the posting
transaction would hold locks on stock and numbering, and could leave an accepted
e-invoice for a document that was rolled back.

**Decision.** Check everything the portal checks before posting. Post, then send from
the outbox through an `EInvoiceProvider` interface. The job is retried with
increasing delays; before a retry it asks the provider whether the first attempt
succeeded. Data errors go straight to the failure queue.

Until the IRN arrives, a sale that needs one shows "Waiting for e-invoice" and can
only be printed with a "Not a valid tax invoice" mark. Tenants get warnings as the
reporting limit approaches.

A rejected invoice cannot be edited. "Correct" cancels it and opens a replacement
with a new number.

**Consequences.** Usually the wait is short, but goods may be held up in an outage. A
fake provider, covering success, rejection, timeout and duplicates, is used in tests
and never enabled in production.
