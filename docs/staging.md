# Staging

One server that runs everything, for trying a version before customers get it. A script does the work. It fits any host
that rents Linux servers. The [pilot](pilot-server.md) has a server of its own.

**It is not production:** one server, backups on the same disk, made-up GST rates. Do not put real customers' data on it.

## What you need

| | |
|---|---|
| A server | Ubuntu 24.04, 2 processors, **4 GB** of memory, 60 GB of disk, in India |
| A name | For example `staging.example.com`. An `A` record that points to the server's address |
| Open ports | 80 and 443 for everyone, 22 for you only. Nothing else |
| On the server | [Docker](https://docs.docker.com/engine/install/ubuntu/) and Git |

## The first time

On the server, with this repository copied to it and the name already pointing there:

```bash
infra/staging/staging.sh setup staging.example.com
```

It makes the secrets, builds the programs, creates the database, loads **made-up** GST rates, gets the certificate and
checks everything. If it stops, mend what it says and run the same line again.

Then **copy `DATA_KEY` from `infra/staging/.env`** to a safe place.

## Emails

Staging catches every email in Mailpit, so nobody outside gets one by mistake. This also keeps strangers out, because they
cannot confirm a new account. To read the emails, run this on your own computer and open <http://localhost:8025>:

```bash
ssh -L 8025:localhost:8025 -L 4100:localhost:4100 you@staging.example.com
```

When testers need real emails, fill in `SMTP_URL` and `MAIL_FROM` in `infra/staging/.env` and run `update`. **From then
on anyone who finds the address can make an account.**

The same connection opens the staff console at <http://localhost:4100>. Add yourself first:

```bash
infra/staging/staging.sh staff add you@example.com "Your Name"
```

## Later

| | |
|---|---|
| A new version | `git pull`, then `infra/staging/staging.sh update` |
| Is all well? | `infra/staging/staging.sh check` |
| What happened? | `infra/staging/staging.sh logs`, or `logs api` |
| Is the backup good? | `infra/staging/staging.sh restore-test`. It restores beside the running one and compares |
| Rules signed by the CA | `infra/staging/staging.sh rules /full/path/rules.json` |
| Salary rates signed by the CA | `infra/staging/staging.sh payroll-rules /full/path/payroll-rules.json` |
| Razorpay, WhatsApp, Sentry | Fill in `infra/staging/.env`, then `update`. **Test keys only** |

After `update`, go through the [pilot check](pilot.md#check-after-each-release).

Invoices say "TEST ONLY" as long as the made-up rates apply.

## Before real customers

Production needs what this leaves out: a managed database with recovery to any second, backups on another machine, two
of each program, monitoring that wakes someone, real GST rules, its own secrets. See the [runbook](runbook.md) and
[backup](backup.md).
