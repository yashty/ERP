# Backup and restore

**Goal:** lose at most 5 minutes of work, and be back within 2 hours. Copies are kept for 35 days.

## Two ways

1. **A managed PostgreSQL with point-in-time recovery.** This is what we advise. Switch on: recovery for 35
   days, a second zone, encryption, protection against deletion, and a copy in another region in India.
2. **Your own server**, with the scripts in `infra/backup`:

| Script | When |
|---|---|
| `archive-wal.sh` | PostgreSQL calls it for each piece of its log. Set `archive_timeout = 300`, so a quiet server also stores one every 5 minutes |
| `base-backup.sh` | Every night. Checks the copy, removes old ones, and writes the time for the alert `ErpBackupOld` |
| `restore.sh` | Builds a **new** server as it was at one second. It never touches the running one |

`BACKUP_DIR` must be on another machine or store, encrypted, and out of reach of the app.

Also keep safe, **apart from the backup**: `DATA_KEY`. Without it, bank account numbers and second steps cannot be
read. Redis needs no backup: people sign in again, and unfinished jobs start again from the database.

## The drill

```bash
infra/backup/drill.sh
```

It makes a server, posts invoices, copies the server while it runs, posts more, empties the ledger, destroys the
server, and restores the moment before. It passes only if the ledger, the audit log and the numbers are the same as
before, companies are still kept apart, and a new invoice can be posted. CI runs it on every push.

**Before the pilot, and then every three months,** do it with the real copies: restore last night's backup beside
production, compare the trial balance of two companies, and write down how long it took.

| Date | Restored | Took | By |
|---|---|---|---|
| | | | |

## Restore in an emergency

1. Stop the app and the worker, so nobody works on wrong data.
2. Find the moment: the audit log and the logs show when it went wrong. Take a second before.
3. Restore into a **new** server. Keep the old one.
4. Compare: number of companies, last invoice numbers, a trial balance.
5. Point `DATABASE_URL`, `DISPATCHER_DATABASE_URL` and `ADMIN_DATABASE_URL` to the new server. Empty Redis. Start.
6. Tell customers which minutes are missing. E-invoices made in those minutes still exist at the government.
