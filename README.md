# ERP

Multi-tenant cloud ERP for Indian distributors and wholesale traders: purchase,
sales, stock, accounts and GST in one system.

**Status: Phase 7 (billing, security and operations).** A new company is guided through setting up. You can
buy, sell with GST, keep stock and accounts, see profit and loss, a balance sheet and eleven other
reports, take everything out to Excel or Tally, and pay for a plan. What has to happen before real
companies use it is in the [pilot guide](docs/pilot.md).

**Not ready for real invoices.** GST rates and rules come from a file that a CA must confirm, and
none exists yet: see [tax rules](docs/tax-rules.md). E-invoices go to a test provider only. The Tally
files have not been tried in a real Tally, and payment not with the real Razorpay. Salaries wait for rates that
a CA has signed too: see [payroll rules](docs/payroll-rules.md).

## Run it

You need Node.js 22.18 or later, and Docker.

```bash
npm ci
npm run generate
npm run services
npm run db:migrate
npm run tax:load -- apps/api/test/fixtures/fictional-rules.json
npm run payroll:load -- apps/api/test/fixtures/fictional-payroll-rules.json
npm run plans:load -- apps/api/test/fixtures/fictional-plans.json
npx playwright install chromium
npm run dev
```

`tax:load`, `payroll:load` and `plans:load` load made-up GST rules, salary rates and plans, so you can try them. Chromium prints the PDFs.

| Address | What it is |
|---|---|
| http://localhost:3000 | The app. Choose **Create an account** |
| http://localhost:8025 | Every email the system sends, including the confirmation link |
| http://localhost:4000/api/v1/openapi.json | API description |

No `.env` file is needed for development. [.env.example](.env.example) lists what
production needs. To start again from nothing: `docker compose down -v`. A database from before Phase 7
needs that too, or `infra/postgres/roles.sql` once more, because there is a new role.

**Staff console.** `npm run operator -- add you@example.com "Your name"` prints a password and a key for
an authenticator app, once. The console is for us, not for customers, and runs on its own port, 4100.

## Test it

```bash
npm run typecheck
npm run lint
npm run test:unit
npm run test:integration
```

Integration tests need `npm run services`. They create and delete their own database,
`erp_test`.

Browser tests receive the real emails on Mailpit's port, so stop Mailpit first:

```bash
docker compose stop mailpit
npm run build
npm run test:e2e
```

## Prove it

```bash
npm run test:load
```

Builds a database `erp_load` with 100 companies and a million ledger lines, and measures the screens. It needs about
10 minutes and 6 GB. [Results](docs/load-test.md).

```bash
infra/backup/drill.sh
```

Destroys a database server and restores it to the second before. Needs PostgreSQL's own programs, and does not run
as root. [Backup](docs/backup.md).

## Find your way around

| Path | What is there |
|---|---|
| `apps/api/src/kernel` | Tenant-scoped database access, sessions, numbering, idempotency, outbox, jobs |
| `apps/api/src/modules` | Business modules, each used only through its `index.ts` |
| `apps/api/prisma/migrations` | SQL: tables, row-level security, grants, audit triggers |
| `apps/web` | Next.js app; text in `messages/en.json` and `messages/hi.json` |
| `packages/shared` | Money, dates, permissions, API request and response shapes |
| `infra` | Database roles, alert rules, backup |
| `e2e` | Browser tests |

## Rules the build enforces

- Every table has forced row-level security, and business tables are audited.
- Every company endpoint is tested with another company's ids.
- No floating-point columns.
- New migrations keep the release before them working.
- GST rules and salary rates marked as made up are refused in production.
- Modules import each other only as [allowed](docs/design/01-modules.md).
- English and Hindi have the same messages.

## Design

- [Module boundaries](docs/design/01-modules.md)
- [Data model](docs/design/02-data-model.md)
- [Posting rules](docs/design/03-posting-rules.md)
- [Permission matrix](docs/design/04-permissions.md)
- [Screens](docs/design/05-screens.md)
- [Open questions](docs/design/06-open-questions.md)
- [Salesman Pro add-on: plan](docs/design/07-salesman-pro.md)
- [Tax rules and sources](docs/tax-rules.md)
- [Payroll rules and sources](docs/payroll-rules.md)
- [Runbook: set up, release, roll back, alerts](docs/runbook.md)
- [Staging on one server](docs/staging.md)
- [The pilot's server](docs/pilot-server.md)
- [Backup and restore](docs/backup.md)
- [Security checklist](docs/security-checklist.md)
- [Privacy and retention](docs/privacy.md)
- [Pilot plan](docs/pilot.md), [guide for the companies](docs/pilot/guide.md), [comparison file](docs/pilot/compare.xlsx)
- [Compared with the market](docs/market-gaps.md)
- [Business cycles: what is missing](docs/cycle-gaps.md)
- [Audit against comparable software](docs/audit.md)
- [Architecture decisions](docs/adr/README.md)
