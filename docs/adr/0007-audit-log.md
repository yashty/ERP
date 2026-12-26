# 0007. Audit log written by database triggers

**Status:** Accepted

**Decision.** Triggers on every business table write before and after values to
`AUDIT_EVENT` in the same transaction. Actor, request id and support grant come from
transaction settings, and a write without an actor fails. The app can insert and read
audit rows but not change or delete them. There is no setting to turn it off.

**Alternative.** Logging in application code gives neater messages but misses raw SQL
and forgotten paths. The UI turns the raw rows into plain sentences instead.

**Consequences.** More storage, so the table is partitioned by month. Encrypted
fields are logged as "changed", without the value.
