# Runbook

## What runs

| Program | Image and command | Port | Public? |
|---|---|---|---|
| Web | `web` | 3000 | Yes, behind TLS |
| API | `api` | 4000 | Only through the web app's `/api` |
| Worker | `api`, `node apps/api/dist/worker.js` | none | No |
| Staff console | `api`, `node apps/api/dist/admin.js` | 4100 | **No.** VPN or office network |
| Numbers | API and worker, `METRICS_PORT` | 9464 and up | **No** |

Run at least two of web, API and worker. Also needed: PostgreSQL 16, Redis 7, a mail service, and a load balancer
that ends TLS 1.2 or later and sends HTTP to HTTPS. Set `TRUST_PROXY_HOPS` to the number of proxies in front of the
API, or limits by address do not work.

All settings are in [.env.example](../.env.example). Keep secrets in the host's secret store. Each program refuses to
start when a needed one is missing.

## Set up staging or production

**For the pilot, one script does it too: [pilot server](pilot-server.md).** **For staging, one script does all of this on one server: [staging](staging.md).** It has its own secrets, made-up data and
Razorpay's test mode. By hand, and for production:

1. As the database superuser, run `infra/postgres/roles.sql`, then **give each role a new password**.
2. Create the database, owned by `erp_owner`.
3. Run the `migrate` image with `MIGRATION_DATABASE_URL`, as `erp_owner`.
4. Load the GST rules that the CA signed, and the plans: `node apps/api/dist/load-tax-rules.js rules.json` and
   `node apps/api/dist/load-plans.js plans.json`. Made-up files are refused in production.
   Later sets of rules can also be added in the staff console.
5. Start the programs. Add staff with `node apps/api/dist/operator.js add <email> "<name>"`.
6. In Razorpay, add the webhook `https://<app>/api/v1/webhooks/razorpay` for all subscription events.
7. Load `infra/monitoring/alerts.yml` into Prometheus, with the jobs named `erp-api` and `erp-worker`. Watch the web app's first page from outside.
8. Set up [backups](backup.md) and do the drill.

## Connect WhatsApp

Only needed for payment reminders by WhatsApp. Each message costs money, and the bill comes to us, not to the company.

1. At Meta: a business account that is verified, an app with WhatsApp, and a phone number that is used for nothing else.
2. Create the template `payment_reminder`, category **Utility**, in English (`en`) and Hindi (`hi`), and wait for approval:
   - `Dear {{1}}, this is a payment reminder from {{2}}. ₹{{3}} is past its due date, the oldest since {{4}}. If you have already paid, please ignore this message. Questions: {{5}}. Thank you.`
   - `प्रिय {{1}}, यह {{2}} की ओर से भुगतान का रिमाइंडर है। ₹{{3}} की देय तिथि निकल चुकी है, सबसे पुराना बिल {{4}} का है। अगर आप भुगतान कर चुके हैं, तो इस संदेश पर ध्यान न दें। संपर्क: {{5}}। धन्यवाद।`
3. Fill in the `WHATSAPP_...` settings of [.env.example](../.env.example), for the API and the worker, and restart both.
4. As the webhook, enter `https://<app>/api/v1/webhooks/whatsapp` with the word of `WHATSAPP_VERIFY_TOKEN`, and subscribe to `messages`.
5. **On staging, send one to your own phone and see "Delivered" in the program.** This was tested only against a stand-in.

## Connect the reading of bill photos

Only needed for supplier bills from a photo. Each photo costs money, and the bill comes to us, not to the company.

1. A lawyer has agreed, see question 11 in [privacy](privacy.md), and the contract with Anthropic is in place.
2. In Anthropic's console: an API key for this alone, and a spending limit.
3. Fill in the `BILL_READER_...` settings of [.env.example](../.env.example), for the API and the worker, and restart both. The
   worker must reach `api.anthropic.com`.
4. **On staging, send 20 real bills and compare every value.** This was tested only against a stand-in. Look at the tokens in
   `bill_photo` for what one costs, then set the monthly limit.

## Release

1. CI is green on the commit. Tag it: `git tag v1.2.0` and push the tag. The Release workflow stores the images.
2. **Staging:** run `migrate`, then start the new images. Go through the [pilot check](pilot.md#check-after-each-release).
3. **Production:** run `migrate`, then replace the programs one by one: worker, API, web.
4. Watch the errors and the time of requests for 30 minutes.

## Roll back

Start the images of the version before, in the order web, API, worker. **Leave the database as it is**: migrations
only add, so the version before works with it. A test in CI refuses migrations that remove, rename or tighten.
Restore a backup only when data was damaged, because that loses everybody's work since then.

## When an alert comes

| Alert | First look | Then |
|---|---|---|
| ErpDown | Is it one program or all? `/health/ready` checks PostgreSQL and Redis | Restart it. After a release: roll back |
| ErpErrors | The log, for `"unexpected error"` | After a release: roll back |
| ErpSlow | Which `route` in `erp_http_request_seconds` | Look for long queries in `pg_stat_activity`. Add an API program |
| ErpJobsWaiting | Is the worker running? Redis? | Restart the worker. Jobs are in the database and are not lost |
| ErpJobsFailed | The staff console shows the company and the kind | Mend the cause, then **Try them again** |
| ErpUnexpectedErrors | The log or Sentry; the request id connects them | |
| ErpBackupOld | The log of the backup | Make one by hand now |

## When something was stolen or seen by a stranger

1. Stop it: take the program or the account offline. Do not delete logs.
2. Change what may be known. See the table below. **`DATA_KEY` cannot
   yet be changed without a program to encrypt again; ask a developer.** To sign everyone out, empty Redis.
3. Write down what was seen, whose, and from when to when. Use the audit log and the access logs.
4. Whom to tell, and how fast: **a lawyer must fill this in** ([privacy](privacy.md), question 7).

## Change a secret

| Secret | How |
|---|---|
| Database passwords | `ALTER ROLE ... PASSWORD`, then restart the programs |
| Razorpay keys, webhook secret | New ones in Razorpay's dashboard, then restart |
| WhatsApp token, app secret | New ones at Meta, then restart API and worker |
| `APP_SECRET` | Restart. Links in old emails and shared invoices stop working |
| `DATA_KEY` | Not possible yet, see above |
