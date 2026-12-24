# 0019. Clean-up, monitoring and privacy

**Status:** Accepted with Phase 7, or revisit then.

## Once a day

- The worker starts one job for each company each day, whichever worker comes first. It reminds owners to pay
  (3 days before the trial ends, when payment is late, and when changes stop), deletes export files that have
  expired, and deletes old plumbing.
- Times are in `kernel/clean-up.ts` and `docs/privacy.md`. Business records and the audit log are never deleted.

## Watching

- Each program can serve numbers for Prometheus (OpenTelemetry) on `METRICS_PORT`: time of requests by route,
  jobs, waiting work, unexpected errors. No company or person is in them. Alert rules are in
  `infra/monitoring/alerts.yml`; a test checks that they use numbers that exist.
- Logs are JSON lines with the request, company and user id. The request id is also in every error answer.
- Unexpected errors go to Sentry when `SENTRY_DSN` is set, with the type and the stack only. The message is left
  out, because the database can quote what a customer typed. The request id leads to the log.
- Errors in the browser are sent to our own API, not to another company.

## Privacy

- Signing up needs a "yes" to the current privacy notice. The version and the time are kept. A new version
  asks everyone again.
- People can see and correct what we hold about them, and delete their account. Email, password and second step
  go; the name stays in the logs of the companies they worked in, which must keep saying who did what.
- The notice is a **draft**. `docs/privacy.md` lists what a lawyer must decide.

## Not built

- Closing a whole company and deleting its records. Tax and company law ask for records to be kept for years, so
  the rule must come from a lawyer first. Until then an operator does nothing by hand.
