# 0001. One modular monolith with enforced boundaries

**Status:** Accepted

**Context.** A sale must update the document, stock and ledger together. Separate
services would need distributed transactions.

**Decision.** One codebase and one database, with the modules in
[module boundaries](../design/01-modules.md). Modules pass the open transaction
through public services. Work that can happen later goes through a transactional
outbox to BullMQ. CI fails on forbidden imports.

**Consequences.** Posting is simple and safe. Modules cannot be scaled
separately, which the target load does not need. Redis loss delays jobs but does not
lose them, because the outbox in PostgreSQL is the source of truth.
