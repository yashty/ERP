#!/usr/bin/env bash
# Staging on one server. See docs/staging.md.
#   infra/staging/staging.sh setup staging.example.com   the first time
#   infra/staging/staging.sh update                      after git pull
#   infra/staging/staging.sh check | restore-test | logs [program]
#   infra/staging/staging.sh staff add <email> "<name>"  who may use the staff console
#   infra/staging/staging.sh rules <file>                GST rules that a CA signed
#   infra/staging/staging.sh payroll-rules <file>        salary rates that a CA signed
set -euo pipefail
cd "$(dirname "$0")"
umask 077
dc() { docker compose --env-file .env -f compose.yml "$@"; }
say() { printf '\n== %s\n' "$*"; }
stop() { echo "$*" >&2; exit 1; }
random() { openssl rand -hex 24; }
need_settings() { [ -f .env ] || stop "Run this first: $0 setup <domain>"; }
domain() { sed -n 's/^DOMAIN=//p' .env; }

settings() {
  # Hex, so that a password needs no escaping inside an address.
  cat > .env <<ENV
# Made by staging.sh. Secret: do not commit it, and never use these values in production.
DOMAIN=$1
DB_SUPERUSER_PASSWORD=$(random)
DB_OWNER_PASSWORD=$(random)
DB_APP_PASSWORD=$(random)
DB_DISPATCHER_PASSWORD=$(random)
DB_ADMIN_PASSWORD=$(random)
APP_SECRET=$(random)
# Unlocks bank account numbers. Keep a copy somewhere else.
DATA_KEY=$(openssl rand -base64 32)

# Shown on the privacy page.
PRIVACY_CONTACT=

# Empty: emails are caught in Mailpit and reach nobody. Fill in both when testers need real emails.
#SMTP_URL=smtps://user:password@smtp.example.com
#MAIL_FROM=ERP staging <no-reply@example.com>

# Only Razorpay's test keys belong here.
#BILLING_PROVIDER=razorpay
#RAZORPAY_KEY_ID=rzp_test_...
#RAZORPAY_KEY_SECRET=
#RAZORPAY_WEBHOOK_SECRET=

# See "Connect WhatsApp" in docs/runbook.md.
#WHATSAPP_PROVIDER=cloud
#WHATSAPP_PHONE_ID=
#WHATSAPP_TOKEN=
#WHATSAPP_APP_SECRET=
#WHATSAPP_VERIFY_TOKEN=
#BILL_READER=anthropic
#BILL_READER_KEY=
#BILL_READER_MODEL=
ENV
}

update() {
  # BUILD=no: the images are here already, for example made on a larger machine.
  if [ "${BUILD:-yes}" = yes ]; then
    say 'Building the programs. The first time takes several minutes'
    dc --profile tools build
  fi
  say 'Database'
  dc up -d --wait postgres redis
  dc run --rm migrate
  # Made-up GST rates are refused in production. Here they are wanted, and every invoice then says "TEST ONLY".
  if [ "$(dc exec -T postgres psql -U postgres -At erp -c 'SELECT count(*) FROM tax_rule_set')" = 0 ]; then
    dc run --rm -e NODE_ENV=development tools node apps/api/dist/load-tax-rules.js /rules/made-up.json
  fi
  if [ "$(dc exec -T postgres psql -U postgres -At erp -c 'SELECT count(*) FROM payroll_rule_set')" = 0 ]; then
    dc run --rm -e NODE_ENV=development tools node apps/api/dist/load-payroll-rules.js /rules/made-up-payroll.json
  fi
  say 'Programs'
  dc up -d --wait --remove-orphans
  docker image prune -f > /dev/null
  check
}

check() {
  say 'Check'
  local site bad=0 insecure=()
  site="https://$(domain)"
  # A certificate of our own on localhost, which no browser knows.
  [ "$(domain)" = localhost ] && insecure=(-k)
  ok() { if eval "$2"; then echo "  ok     $1"; else echo "  WRONG  $1"; bad=1; fi; }
  for one in caddy web api worker admin postgres backup redis mailpit; do
    ok "$one runs" '[ "$(dc ps --status running --format "{{.Service}}" '"$one"')" = '"$one"' ]'
  done
  ok "$site opens, with a valid certificate" 'curl "${insecure[@]}" --retry 12 --retry-all-errors --retry-delay 5 -fsS "$site/" 2>/dev/null | grep -q "Create an account"'
  ok 'The API answers through it' 'curl "${insecure[@]}" -fsS "$site/api/v1/openapi.json" 2>/dev/null | grep -q "\"openapi\""'
  ok 'http goes to https' 'curl -s -o /dev/null -w "%{redirect_url}" "http://$(domain)/" | grep -q "^https://"'
  ok 'The app cannot read around the walls between companies' '[ "$(dc exec -T postgres psql -U postgres -At -c "SELECT count(*) FROM pg_roles WHERE rolname LIKE '"'erp\\_%'"' AND (rolsuper OR rolbypassrls)")" = 0 ]'
  ok 'A backup from the last 26 hours' 'for _ in $(seq 20); do [ -n "$(dc exec -T backup find /backup/erp_backup.prom -mmin -1560 2>/dev/null)" ] && break; sleep 2; done; [ -n "$(dc exec -T backup find /backup/erp_backup.prom -mmin -1560 2>/dev/null)" ]'
  ok 'More than 5 GB of disk is free' '[ "$(df -Pk . | awk "NR==2 {print \$4}")" -gt 5000000 ]'
  [ "$bad" = 0 ] || stop 'Something is wrong. Look at it with: staging.sh logs <program>'
  echo "  Staging is up: $site"
}

command -v docker > /dev/null && docker compose version > /dev/null 2>&1 || stop 'Install Docker first: https://docs.docker.com/engine/install/'
case "${1:-}" in
  setup)
    [[ "${2:-}" =~ ^[a-zA-Z0-9.-]+$ ]] || stop "Usage: $0 setup <domain>, for example staging.example.com"
    # Again after a failure: the passwords stay, or the database would not know them.
    [ -f .env ] || settings "$2"
    [ "$(domain)" = "$2" ] || stop ".env is for $(domain). Change DOMAIN there to move, then run: $0 update"
    update
    ;;
  update) need_settings; update ;;
  check) need_settings; check ;;
  restore-test) need_settings; dc exec -T backup bash /erp/staging/restore-test.sh ;;
  logs) need_settings; shift; dc logs --tail 200 "$@" ;;
  staff) need_settings; shift; dc run --rm tools node apps/api/dist/operator.js "$@" ;;
  rules)
    need_settings
    [ -f "${2:-}" ] || stop "Usage: $0 rules <file, with its full path>"
    dc run --rm -T tools sh -c 'cat > /tmp/rules.json && node apps/api/dist/load-tax-rules.js /tmp/rules.json' < "$2"
    ;;
  payroll-rules)
    need_settings
    [ -f "${2:-}" ] || stop "Usage: $0 payroll-rules <file, with its full path>"
    dc run --rm -T tools sh -c 'cat > /tmp/rules.json && node apps/api/dist/load-payroll-rules.js /tmp/rules.json' < "$2"
    ;;
  *) sed -n '2,9p' "$(basename "$0")" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
