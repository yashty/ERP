#!/usr/bin/env bash
# A full copy of the database server. Run it every night:
#   BACKUP_DIR=/backup PGHOST=... PGUSER=... ./base-backup.sh
# Together with the log from archive-wal.sh it can go back to any second since the oldest copy.
set -euo pipefail
: "${BACKUP_DIR:?}"
keep_days=${KEEP_DAYS:-35}
name=$(date -u +%Y%m%dT%H%M%SZ)
mkdir -p "$BACKUP_DIR/base"
pg_basebackup -D "$BACKUP_DIR/base/$name.part" -F plain -X none -c fast
pg_verifybackup --no-parse-wal "$BACKUP_DIR/base/$name.part"
mv "$BACKUP_DIR/base/$name.part" "$BACKUP_DIR/base/$name"

# Old copies go, but two always stay, whatever their age.
mapfile -t old < <(find "$BACKUP_DIR/base" -mindepth 1 -maxdepth 1 -type d -name '*Z' | sort | head -n -2)
for copy in "${old[@]}"; do
  [ -n "$(find "$copy" -maxdepth 0 -mtime "+$keep_days")" ] && rm -rf "$copy"
done
# The log is needed from the oldest copy on.
oldest=$(find "$BACKUP_DIR/base" -mindepth 1 -maxdepth 1 -type d -name '*Z' | sort | head -n 1)
first=$(sed -n 's/^START WAL LOCATION: .*(file \([0-9A-F]*\))$/\1/p' "$oldest/backup_label")
pg_archivecleanup -x .gz "$BACKUP_DIR/wal" "$first"

# For the alert ErpBackupOld: node_exporter reads this file.
printf 'erp_backup_last_success_seconds %s\n' "$(date +%s)" > "$BACKUP_DIR/erp_backup.prom.part"
mv "$BACKUP_DIR/erp_backup.prom.part" "$BACKUP_DIR/erp_backup.prom"
echo "Stored $BACKUP_DIR/base/$name"
