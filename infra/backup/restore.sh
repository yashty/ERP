#!/usr/bin/env bash
# Builds a new data directory as it was at one moment. It never touches the running server:
#   BACKUP_DIR=/backup ./restore.sh "2027-02-03 10:41:00+05:30" /var/lib/postgresql/restored
set -euo pipefail
moment=$1 target=$2
: "${BACKUP_DIR:?}"
[ ! -e "$target" ] || { echo "$target is there already" >&2; exit 1; }
wanted=$(date -u -d "$moment" +%Y%m%dT%H%M%SZ)
copy=''
for one in $(find "$BACKUP_DIR/base" -mindepth 1 -maxdepth 1 -type d -name '*Z' -printf '%f\n' | sort); do
  # A copy can only go forward. Its name is the time it was started, so leave a little room.
  [[ "$one" < "$wanted" ]] && copy=$one
done
[ -n "$copy" ] || { echo "No copy is older than $moment" >&2; exit 1; }
cp -a "$BACKUP_DIR/base/$copy" "$target"
chmod 700 "$target"
cat >> "$target/postgresql.auto.conf" <<CONF
restore_command = 'gzip -dc "$(realpath "$BACKUP_DIR")/wal/%f.gz" > "%p"'
recovery_target_time = '$moment'
recovery_target_action = 'promote'
archive_mode = off
CONF
touch "$target/recovery.signal"
echo "Made from the copy $copy. Start PostgreSQL on $target; it stops at $moment."
