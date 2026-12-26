#!/usr/bin/env bash
# Builds a new data directory as it was at one moment. It never touches the running server:
#   BACKUP_DIR=/backup ./restore.sh "2027-02-03 10:41:00+05:30" /var/lib/postgresql/restored
# With `newest` in place of a time it goes as far as the log goes.
set -euo pipefail
moment=$1 target=$2
: "${BACKUP_DIR:?}"
[ ! -e "$target" ] || { echo "$target is there already" >&2; exit 1; }
if [ "$moment" = newest ]; then wanted=Z; else wanted=$(date -u -d "$moment" +%Y%m%dT%H%M%SZ); fi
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
archive_mode = off
CONF
[ "$moment" = newest ] || cat >> "$target/postgresql.auto.conf" <<CONF
recovery_target_time = '$moment'
recovery_target_action = 'promote'
CONF
touch "$target/recovery.signal"
if [ "$moment" = newest ]; then until="the end of the log"; else until=$moment; fi
echo "Made from the copy $copy. Start PostgreSQL on $target; it goes as far as $until."
