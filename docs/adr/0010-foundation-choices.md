# 0010. Choices made while building Phase 1

**Status:** Accepted with Phase 1, or revisit then.

- **Versions.** TypeScript stays at 6.0 because the linter does not support 7 yet.
  Prisma stays at 7.10 because the matching client for 8 is not released as stable.
  Two indirect packages of the Prisma command-line tool (`mysql2`, `effect`) are forced
  to patched versions; remove the overrides when Prisma updates.
- **One declaration per endpoint.** `companyRoute` and `userRoute` define the checks, the
  OpenAPI entry and the generated isolation and permission tests together. An endpoint
  added without a test case makes the suite fail.
- **Company ids.** A new company's id is derived from the user and idempotency key. A
  repeated "create" request therefore finds the first company, even though no company
  existed when it was sent.
- **Invitation links are not stored.** The secret is an HMAC of the invitation id. Changing
  `APP_SECRET` cancels every open invitation.
- **Outbox events have one consumer each**, tracked by `completed_at`. An event unfinished
  after an hour is queued again, so losing Redis delays work but does not lose it. Email is
  sent at least once: a crash at the wrong moment can send it twice.
- **Audit rows are written by a function that runs as the table owner.** The app has no right
  to insert into the audit log, so it cannot forge an entry.
- **Audit partitions exist to March 2029.** Later rows go to a default partition, so nothing
  breaks, but a yearly migration should add more.
- **Sessions** end after 2 idle hours or 12 hours in total. Removing someone from a company
  works on their next request. Disabling an account in Keycloak stops new sign-ins, but an open
  session lasts until it expires; back-channel logout is planned for Phase 7.
