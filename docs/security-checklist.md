# Security checklist

A review of our own against the chapters of
[OWASP ASVS 5.0](https://owasp.org/www-project-application-security-verification-standard/), aiming at level 2.
**This is not a certificate.** It goes through the chapters, not one by one through all the requirements. Before the
service is open to everyone, someone from outside should verify it and try to break in.

| Chapter | How we meet it | Still open |
|---|---|---|
| V1 Encoding and sanitization | Prisma and bound SQL values. React escapes; no raw HTML. Excel cells that look like formulas are stored as text | |
| V2 Validation and business logic | Zod on every input, unknown fields refused. Limits, approvals and periods are checked on the server. Repeated requests act once | |
| V3 Web frontend | Content policy with a nonce, no framing, HSTS, `__Host-` cookie, Origin and token checks | |
| V4 API | One router; every route is in the OpenAPI file. Webhooks are signed over the exact bytes | |
| V5 Files | Only Excel, size and rows limited, never run or served back. Downloads need the permission each time | No virus scan |
| V6 Authentication | scrypt, 12 characters, leaked-password check, limits by person and address, second step, recovery codes. Email links work once, for an hour | A company cannot yet force the second step on everyone |
| V7 Sessions | Random id, only its hash is stored. 2 hours idle, 12 at most. A new password ends all | People cannot see a list of their sessions |
| V8 Authorization | Permissions on every route, then row-level security in the database. A test calls every route with another company's ids | |
| V9 Self-contained tokens | None for sign-in. Links to invoices are signed and expire | |
| V10 OAuth and OIDC | Not used | |
| V11 Cryptography | AES-256-GCM and HMAC-SHA-256 from Node. Bank numbers and second steps are encrypted per company or person | No program yet to change `DATA_KEY` |
| V12 Communication | TLS at the load balancer, HTTPS to all services | To PostgreSQL and Redis: set `sslmode=verify-full` and `rediss://` with the host |
| V13 Configuration | Programs refuse to start without secrets. Separate database roles without extra rights. Images do not run as root | Secret store: depends on the host |
| V14 Data protection | `no-store` on every answer, no secrets in addresses, retention in [privacy](privacy.md) | Lawyer |
| V15 Secure coding | Strict types, module rules, `npm audit` in CI, exact versions in the lock file | |
| V16 Logging and errors | Sign-ins, refusals and every change are logged; the audit log cannot be changed. Errors tell the user nothing about the inside | Where logs are kept, and who reads them |
| V17 WebRTC | Not used | |
