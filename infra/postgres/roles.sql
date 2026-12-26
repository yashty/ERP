-- Roles for local development and CI. Production creates the same roles with
-- its own passwords. Run as a superuser. Safe to run again.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'erp_owner') THEN
    -- Owns the tables and runs migrations. The app never connects as this role.
    CREATE ROLE erp_owner LOGIN PASSWORD 'dev-only-owner' NOSUPERUSER NOBYPASSRLS CREATEDB;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'erp_app') THEN
    CREATE ROLE erp_app LOGIN PASSWORD 'dev-only-app' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'erp_dispatcher') THEN
    -- Moves outbox rows to the job queue. Can reach no other table.
    CREATE ROLE erp_dispatcher LOGIN PASSWORD 'dev-only-dispatcher' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'erp_admin') THEN
    -- The staff console. Sees companies, plans and job health, and no business data.
    CREATE ROLE erp_admin LOGIN PASSWORD 'dev-only-admin' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
$$;
