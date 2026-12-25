#!/bin/bash
# One copy at the start if there is none, then one every night at 20:30 UTC, which is 2:00 in India.
set -uo pipefail
copy() { bash /erp/backup/base-backup.sh || echo "THE BACKUP FAILED at $(date -u)" >&2; }
[ -n "$(ls "$BACKUP_DIR/base" 2>/dev/null)" ] || copy
while true; do
  now=$(date +%s)
  next=$(date -u -d '20:30' +%s)
  [ "$next" -gt "$now" ] || next=$((next + 86400))
  sleep $((next - now)) &
  wait $!
  copy
done
