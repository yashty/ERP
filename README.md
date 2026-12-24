# ERP

Multi-tenant cloud ERP for Indian distributors and wholesale traders: purchase,
sales, stock, accounts and GST in one system.

**Status: Phase 1 (foundation).** You can sign up, create a company, invite people
with roles, set up document numbering and read the audit log. There are no
business documents yet: masters come in Phase 2.

## Run it

You need Node.js 22.18 or later, and Docker.

```bash
npm ci
npm run generate
npm run services
npm run db:migrate
npm run dev
```

| Address | What it is |
|---|---|
| http://localhost:3000 | The app. Choose **Create an account** |
| http://localhost:8025 | Every email the system sends, including the confirmation link |
| http://localhost:8080 | Keycloak admin (`admin` / `dev-only-admin`) |
| http://localhost:4000/api/v1/openapi.json | API description |

No `.env` file is needed for development. [.env.example](.env.example) lists what
production needs. To start again from nothing: `docker compose down -v`.

## Test it

```bash
npm run typecheck
npm run lint
npm run test:unit
npm run test:integration
```

Integration tests need `npm run services`. They create and delete their own database,
`erp_test`.

Browser tests use the real Keycloak and receive its emails on Mailpit's port, so
start the services this way first:

```bash
docker compose stop mailpit
ERP_SMTP_HOST=host.docker.internal docker compose up -d --wait postgres redis keycloak
npx playwright install chromium
npm run build
npm run test:e2e
```

## Find your way around

| Path | What is there |
|---|---|
| `apps/api/src/kernel` | Tenant-scoped database access, sessions, numbering, idempotency, outbox, jobs |
| `apps/api/src/modules` | Business modules, each used only through its `index.ts` |
| `apps/api/prisma/migrations` | SQL: tables, row-level security, grants, audit triggers |
| `apps/web` | Next.js app; text in `messages/en.json` and `messages/hi.json` |
| `packages/shared` | Money, dates, permissions, API request and response shapes |
| `infra` | Database roles and the Keycloak realm |
| `e2e` | Browser tests |

## Rules the build enforces

- Every table has forced row-level security, and business tables are audited.
- Every company endpoint is tested with another company's ids.
- No floating-point columns.
- Modules import each other only as [allowed](docs/design/01-modules.md).
- English and Hindi have the same messages.

## Design

- [Module boundaries](docs/design/01-modules.md)
- [Data model](docs/design/02-data-model.md)
- [Posting rules](docs/design/03-posting-rules.md)
- [Permission matrix](docs/design/04-permissions.md)
- [Screens](docs/design/05-screens.md)
- [Open questions](docs/design/06-open-questions.md)
- [Tax rules and sources](docs/tax-rules.md)
- [Architecture decisions](docs/adr/README.md)
