#!/bin/bash
# One copy at the start if this server never made one, also after a recovery, then one every night at 20:30 UTC, which is 2:00 in India.
set -uo pipefail
copy() { bash /erp/backup/base-backup.sh || echo "THE BACKUP FAILED at $(date -u)" >&2; }
[ -e "$BACKUP_DIR/erp_backup.prom" ] || copy
while true; do
  now=$(date +%s)
  next=$(date -u -d '20:30' +%s)
  [ "$next" -gt "$now" ] || next=$((next + 86400))
  sleep $((next - now)) &
  wait $!
  copy
done
