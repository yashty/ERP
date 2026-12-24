#!/usr/bin/env bash
# PostgreSQL calls this for each finished piece of its log:
#   archive_command = 'BACKUP_DIR=/backup /erp/archive-wal.sh %p %f'
# It must fail unless the piece is safely stored; PostgreSQL then keeps it and tries again.
set -euo pipefail
from=$1 to="${BACKUP_DIR:?}/wal/$2.gz"
mkdir -p "$BACKUP_DIR/wal"
if [ -e "$to" ]; then
  # The same piece may come again after a crash. Another one with this name must never replace it.
  gzip -dc "$to" | cmp -s - "$from" && exit 0
  echo "$to is there already and is different" >&2
  exit 1
fi
gzip -c "$from" > "$to.part"
sync "$to.part"
mv "$to.part" "$to"
