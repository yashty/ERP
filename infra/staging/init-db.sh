#!/bin/bash
# Runs once, when the database is first made: the same roles as everywhere, with passwords of this server.
set -euo pipefail
psql -v ON_ERROR_STOP=1 -U postgres -f /erp/roles.sql
psql -v ON_ERROR_STOP=1 -U postgres -v owner="$DB_OWNER_PASSWORD" -v app="$DB_APP_PASSWORD" \
  -v dispatcher="$DB_DISPATCHER_PASSWORD" -v admin="$DB_ADMIN_PASSWORD" <<'SQL'
ALTER ROLE erp_owner PASSWORD :'owner';
ALTER ROLE erp_app PASSWORD :'app';
ALTER ROLE erp_dispatcher PASSWORD :'dispatcher';
ALTER ROLE erp_admin PASSWORD :'admin';
CREATE DATABASE erp OWNER erp_owner;
SQL
