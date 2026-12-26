#!/usr/bin/env bash
# Takes the backup of this server to another machine, locked with BACKUP_KEY. staging.sh calls it.
#   offsite.sh hello           is the other machine there, and does it let us in?
#   offsite.sh send            what is not there yet. It never deletes anything there
#   offsite.sh fetch <folder>  brings the newest copy and the log back, unlocked. With a name after it: that copy
#   offsite.sh test            restores from there, beside the running database, and compares
#   offsite.sh recover         on a new server, without a database: brings everything back
set -euo pipefail
cd "$(dirname "$0")"
umask 077
setting() { sed -n "s/^$1=//p" .env | tail -n 1; }
stop() { echo "$*" >&2; exit 1; }
dc() { docker compose --env-file .env -f compose.yml "$@"; }
to=$(setting OFFSITE_TO)
[[ "$to" =~ ^([^:@]+@[^:]+)(:([0-9]+))?:(/.*)$ ]] || stop 'OFFSITE_TO must look like user@host:/folder'
host=${BASH_REMATCH[1]} port=${BASH_REMATCH[3]:-22} folder=${BASH_REMATCH[4]%/}
[ -n "$(setting BACKUP_KEY)" ] || stop 'BACKUP_KEY is missing in .env'
work=$(mktemp -d "$PWD/.offsite.XXXXXX")
trap 'rm -rf "$work"' EXIT

far() {
  sftp -q -b - -P "$port" -i offsite_key -o BatchMode=yes -o IdentitiesOnly=yes -o ConnectTimeout=20 \
    -o UserKnownHostsFile=offsite_known_hosts -o StrictHostKeyChecking=accept-new "$host"
}
lock() { gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-fd 3 --symmetric --cipher-algo AES256 -o "$1" 3< <(setting BACKUP_KEY); }
unlock() { gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 --decrypt 3< <(setting BACKUP_KEY); }
names_there() { far <<< "ls -1 $folder/$1" | sed -n 's#^.*/##; s/\.gpg$//p' | sort; }

hello() {
  [ -f offsite_key ] || ssh-keygen -q -t ed25519 -N '' -C erp-backup -f offsite_key
  # The minus: it is no mistake when they are there already.
  printf '%s\n' "-mkdir $folder" "-mkdir $folder/base" "-mkdir $folder/wal" | far > "$work/hello" 2>&1 || true
  far <<< "ls $folder/wal" > /dev/null 2> "$work/hello" || {
    cat "$work/hello" >&2
    stop "The other machine does not let us in. Put this line into .ssh/authorized_keys of $host, then try again:
$(cat offsite_key.pub)"
  }
}

# Uses the variables of send. Many files in one connection.
deliver() {
  far < "$work/orders" > /dev/null
  rm -f "$work/orders" "$work"/base/* "$work"/wal/*
  waiting=0
}

send() {
  local kind name sent=0 waiting=0
  mkdir -p "$work/base" "$work/wal"
  for kind in base wal; do
    names_there "$kind" > "$work/$kind.there"
    # Finished ones only: a copy or a piece that is still being written ends with .part.
    dc exec -T backup sh -c "ls -1 /backup/$kind" | grep -E '(Z|\.gz)$' | sort > "$work/$kind.here" || true
    while read -r name; do
      if [ "$kind" = base ]; then dc exec -T backup tar -C /backup/base -cz "$name" < /dev/null | lock "$work/base/$name.gpg"
      else dc exec -T backup cat "/backup/wal/$name" < /dev/null | lock "$work/wal/$name.gpg"; fi
      # It gets its name only when all of it is there.
      printf '%s\n' "put $work/$kind/$name.gpg $folder/$kind/$name.part" "rename $folder/$kind/$name.part $folder/$kind/$name.gpg" >> "$work/orders"
      sent=$((sent + 1)) waiting=$((waiting + 1))
      [ "$waiting" -lt 100 ] || deliver
    done < <(comm -13 "$work/$kind.there" "$work/$kind.here")
    [ "$waiting" = 0 ] || deliver
  done
  touch .offsite-sent
  echo "Sent $sent to the other machine"
}

fetch() {
  local into=$1 copy=${2:-} one
  [ ! -e "$into" ] || stop "$into is there already"
  mkdir -p "$into/base" "$into/wal" "$work/got"
  [ -n "$copy" ] || copy=$(names_there base | tail -n 1)
  [ -n "$copy" ] || stop 'There is no copy on the other machine'
  printf '%s\n' "get $folder/base/$copy.gpg $work/got/base" "get $folder/wal/*.gpg $work/got/" | far > /dev/null
  unlock < "$work/got/base" | tar -C "$into/base" -xz
  for one in "$work"/got/*.gpg; do unlock < "$one" > "$into/wal/$(basename "$one" .gpg)"; done
  echo "Fetched $copy and $(find "$into/wal" -type f | wc -l) pieces of the log"
}

test_it() {
  local marks
  marks=$(dc exec -T backup bash /erp/staging/restore-test.sh mark)
  send
  fetch "$work/back"
  # Into the program that has PostgreSQL's tools. There it lives in a folder of its own, which goes away again.
  dc exec -T backup sh -c 'rm -rf /tmp/offsite && mkdir /tmp/offsite && tar -x -C /tmp/offsite' < <(tar -C "$work/back" -c .)
  local result=0
  dc exec -T -e BACKUP_DIR=/tmp/offsite backup bash /erp/staging/restore-test.sh compare "$(sed -n 1p <<< "$marks")" "$(sed -n 2p <<< "$marks")" || result=1
  dc exec -T backup rm -rf /tmp/offsite
  return "$result"
}

# Only into nothing: a database that is there is never replaced.
recover() {
  local project
  project=$(dc config --format json | sed -n 's/^  "name": "\(.*\)",$/\1/p')
  [ -z "$(docker volume ls -q --filter "name=^${project}_postgres$")" ] || stop "There is a database on this server already (${project}_postgres)"
  fetch "$work/back"
  # Copies made by postgres, so that they belong to it. It works in the two volumes of the real database.
  dc run --rm --no-deps -T -v "$PWD/../backup:/erp/backup:ro" -v "${project}_postgres:/new" -v "${project}_backup:/backup" --user root --entrypoint bash postgres -c '
    set -euo pipefail
    tar -x -C /backup
    chown -R postgres:postgres /backup /new
    export BACKUP_DIR=/backup
    exec setpriv --reuid postgres --regid postgres --clear-groups bash -c "bash /erp/backup/restore.sh newest /new/data && find /new/data -mindepth 1 -maxdepth 1 -exec mv -t /new {} + && rmdir /new/data"
  ' < <(tar -C "$work/back" -c .) || stop "It did not work. Look at the lines above. Before another try: docker volume rm ${project}_postgres ${project}_backup"
  echo 'The database is back. Start everything with: staging.sh update'
}

case "${1:-}" in
  hello) hello ;;
  send) hello; send ;;
  fetch) [ -n "${2:-}" ] || stop "Usage: $0 fetch <new folder> [copy]"; fetch "$2" "${3:-}" ;;
  test) test_it ;;
  recover) recover ;;
  *) sed -n '2,7p' "$(basename "$0")" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
