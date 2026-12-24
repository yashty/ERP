# 0002. Tenant isolation with row-level security

**Status:** Proposed

**Decision.** All tenants share tables. Isolation is enforced by PostgreSQL:

- The app logs in as `app_user`, which owns no tables and has `NOBYPASSRLS`.
  Migrations use a different role. Tables also use `FORCE ROW LEVEL SECURITY`.
- Each transaction starts with `set_config('app.tenant_id', …, true)`, which ends
  with the transaction, so a pooled connection cannot carry it over.
- Policies compare with `nullif(current_setting('app.tenant_id', true), '')::uuid`.
  With no tenant set, queries return nothing and inserts fail.
- The database client is reachable only through `withTenant(...)`.
- Foreign keys include `tenant_id`, because foreign-key checks ignore RLS.
- Views use `security_invoker`, or they would run with their owner's rights.
- Jobs carry a tenant id, and the worker sets it the same way. The outbox
  dispatcher uses its own role, which can reach the outbox table only.
- Cache keys, file paths and search queries include the tenant.

**Tests.** A CI check lists every table and fails if one with `tenant_id` lacks a
policy, or a table without it is not on an approved list. A generated test calls
every OpenAPI endpoint as tenant A with tenant B's ids. Jobs and exports have their
own tests.

**Alternatives.** A schema or database per tenant isolates more strongly but makes
migrations and pooling harder with many small tenants. A large customer could still
be moved to its own database later.

**Consequences.** Every query runs in a transaction. Indexes start with
`tenant_id`.
