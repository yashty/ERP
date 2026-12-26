#!/usr/bin/env bash
# Proves that the scripts beside this one can bring the books back. It makes a server of its own in a
# temporary directory, loses data on purpose, and restores it to the moment before.
# Needs PostgreSQL's programs, and must not run as root:  infra/backup/drill.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
bin=${PG_BIN:-$(ls -d /usr/lib/postgresql/*/bin | sort -V | tail -n 1)}
export PATH="$bin:$PATH"
work=$(mktemp -d)
export BACKUP_DIR="$work/backup" PGHOST="$work" PGUSER=postgres
mkdir -p "$BACKUP_DIR"
stop() { pg_ctl -D "$1" -m immediate stop > /dev/null 2>&1 || true; }
trap 'stop "$work/first"; stop "$work/second"; rm -rf "$work"' EXIT
start() { pg_ctl -D "$1" -w -t 120 -l "$1.log" -o "-c listen_addresses=127.0.0.1 -c port=$2 -c unix_socket_directories=$work" start > /dev/null || { tail "$1.log"; exit 1; }; }
say() { echo "$(date +%T) $*"; }

initdb -D "$work/first" -U postgres -A trust > /dev/null
cat >> "$work/first/postgresql.conf" <<CONF
wal_level = replica
archive_mode = on
archive_command = 'BACKUP_DIR=$BACKUP_DIR $PWD/infra/backup/archive-wal.sh %p %f'
CONF
start "$work/first" 5499
export PGPORT=5499
psql -qf infra/postgres/roles.sql
createdb -O erp_owner erp
export MIGRATION_DATABASE_URL="postgresql://erp_owner@127.0.0.1:5499/erp"
(cd apps/api && npx prisma migrate deploy > /dev/null)
export DATABASE_URL="postgresql://erp_app@127.0.0.1:5499/erp"
books() { (cd apps/api && npx tsx test/load/drill-books.ts "$@"); }
books post 5 new
say 'A company with 5 invoices'
infra/backup/base-backup.sh > /dev/null
say 'Copied, while it was running'
books post 3
before=$(books show)
psql -qAt erp -c 'SELECT pg_switch_wal()' > /dev/null
sleep 2
moment=$(date -u '+%Y-%m-%d %H:%M:%S+00')
sleep 2
say "3 more invoices after the copy. Now it is $moment"

books post 1
psql -q erp -c 'DROP TABLE settlement CASCADE' -c 'TRUNCATE journal_line CASCADE' 2> /dev/null
psql -qAt erp -c 'SELECT pg_switch_wal()' > /dev/null
psql -qAt erp -c 'CHECKPOINT' > /dev/null
for _ in $(seq 50); do
  [ "$(psql -qAt erp -c "SELECT count(*) FROM pg_ls_archive_statusdir() WHERE name LIKE '%.ready'")" = 0 ] && break
  sleep 0.2
done
stop "$work/first"
rm -rf "$work/first"
say 'The ledger was emptied, and then the whole server was lost'

began=$(date +%s)
infra/backup/restore.sh "$moment" "$work/second"
start "$work/second" 5499
for _ in $(seq 300); do
  [ "$(psql -qAt erp -c 'SELECT pg_is_in_recovery()')" = f ] && break
  sleep 0.2
done
after=$(books show)
[ "$before" = "$after" ] || { echo "Before: $before"; echo "After:  $after"; exit 1; }
books post 1
say "Restored in $(($(date +%s) - began)) seconds: $after"
say 'The books agree, companies are still kept apart, and a new invoice can be posted'
