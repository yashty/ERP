# 0018. Two-step login, support access and the staff console

**Status:** Accepted with Phase 7, or revisit then.

## Two-step login

- Anyone can add a second step under their own account: a six-digit code from an authenticator app (RFC 6238).
- A code works once. The secret is encrypted with `DATA_KEY`. Eight recovery codes cover a lost phone; only
  their hashes are kept.
- Setting a new password by email does **not** skip the second step.
- It is a choice for each person. Making it a duty for a whole company is not built.

## Leaked passwords

New passwords are compared with the Have I Been Pwned list, by the first 5 characters of a hash
([how it works](https://haveibeenpwned.com/API/v3)). If the service does not answer, the password is accepted.
`LEAKED_PASSWORD_CHECK=off` turns it off.

## Support access

- Our staff cannot see a company's data until one of its owners allows it, for 4, 24 or 72 hours. The owner can
  withdraw it, and that works on the next click.
- Support can only look: every change and every file download is refused, by one check in the request layer. A
  test calls every endpoint to prove it. Suppliers' bank details stay hidden.
- Each visit is in the company's audit log with the employee's name.
- The console gives a pass that works once, for one minute.

## The staff console

- A program of its own (`apps/api/dist/admin.js`), on its own port, so it can stay off the public internet.
  **Put it behind a VPN or the office network.**
- It connects as `erp_admin`. The database lets this role read company names, plans, payments and the health of
  jobs, and **nothing of a company's business**, not even what a job is about. A test holds the list fixed.
- Accounts are made by an operator with `npm run operator`, which also makes the password. Everyone needs a code
  from their phone. Sessions end after 30 minutes without use.
- Staff can give a longer trial and start failed jobs again. Both are in the company's log and in ours.
- Prices, plan changes and refunds are not in the console: customers change their own plan, and refunds are made
  at Razorpay.
