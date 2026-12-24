# 0020. Proof of speed and of the backup

**Status:** Accepted with Phase 7, or revisit then.

- **Load test** in `apps/api/test/load`, with our own small program and no new tool. Requests start at a fixed rate,
  so a slow server shows up as waiting. Not in CI, because shared machines measure badly. [Results](../load-test.md).
- **Search keeps going without a text index** (see [0012](0012-masters-and-import.md)): 95 of 100 within 13 ms.
- **Backup** with PostgreSQL's own programs and three short scripts, for whoever does not use a managed database. We
  advise the managed one.
- **The restore drill runs in CI**, so a change that breaks restoring is seen at once.
- **Migrations only add.** The release before must work with the new database, because that is how we roll back. A
  test refuses the rest.
