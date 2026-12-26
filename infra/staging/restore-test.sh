#!/bin/bash
# Restores the backup of this server into a second, temporary one and compares the two. It changes
# nothing in the running one. Run it when nobody is working, or the numbers differ.
#   restore-test.sh                             all at once, from the backup on this server
#   restore-test.sh mark                        only note the numbers and the moment
#   restore-test.sh compare <numbers> <moment>  restore from BACKUP_DIR to that moment and compare. offsite.sh uses it
set -euo pipefail
step=${1:-both}
work=$(mktemp -d /tmp/restore.XXXXXX)
bin=/usr/lib/postgresql/16/bin
trap '"$bin/pg_ctl" -D "$work/data" -m immediate stop > /dev/null 2>&1 || true; rm -rf "$work"' EXIT
count() {
  psql -h "$1" -U postgres -At erp -c "SELECT 'companies ' || (SELECT count(*) FROM tenant)
    || ', journal lines ' || (SELECT count(*) FROM journal_line) || ', debit ' || (SELECT coalesce(sum(debit), 0) FROM journal_line)
    || ', stock movements ' || (SELECT count(*) FROM stock_movement) || ', audit entries ' || (SELECT count(*) FROM audit_event)"
}
here=/var/run/postgresql
began=$(date +%s)
if [ "$step" = compare ]; then
  before=$2 moment=$3
else
  before=$(count $here)
  moment=$(date -u '+%Y-%m-%d %H:%M:%S+00')
  sleep 2
  # PostgreSQL stops at a moment only when it finds something later in its log.
  psql -h $here -U postgres -qAt -c "SELECT pg_logical_emit_message(true, 'restore-test', 'after')" > /dev/null
  piece=$(psql -h $here -U postgres -At -c 'SELECT pg_walfile_name(pg_switch_wal())')
  for _ in $(seq 60); do [ -e "$BACKUP_DIR/wal/$piece.gz" ] && break; sleep 1; done
  [ -e "$BACKUP_DIR/wal/$piece.gz" ] || { echo "The log $piece was not stored within a minute" >&2; exit 1; }
  [ "$step" != mark ] || { echo "$before"; echo "$moment"; exit 0; }
fi
bash /erp/backup/restore.sh "$moment" "$work/data"
"$bin/pg_ctl" -D "$work/data" -w -t 600 -l "$work/log" \
  -o "-c listen_addresses= -c unix_socket_directories=$work -c config_file=$work/data/postgresql.conf" start > /dev/null || { cat "$work/log"; exit 1; }
for _ in $(seq 600); do [ "$(psql -h "$work" -U postgres -At -c 'SELECT pg_is_in_recovery()')" = f ] && break; sleep 1; done
after=$(count "$work")
echo "Running:  $before"
echo "Restored: $after"
[ "$before" = "$after" ] || { echo 'They differ' >&2; exit 1; }
echo "The backup is good. It took $(($(date +%s) - began)) seconds."
