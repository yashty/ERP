#!/bin/sh
# Runs once, when the local PostgreSQL volume is first created.
set -eu
psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -f /erp/roles.sql
psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" <<'SQL'
CREATE DATABASE erp OWNER erp_owner;
CREATE ROLE keycloak LOGIN PASSWORD 'dev-only-keycloak';
CREATE DATABASE keycloak OWNER keycloak;
SQL
