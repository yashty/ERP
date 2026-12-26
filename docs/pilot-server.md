# The server for the pilot

One server for the pilot companies, **with their real data**. It is made by the same script as [staging](staging.md), but it refuses
made-up rates, sends real emails, lets only chosen people start a company, and copies its backup to a second machine.

It is meant for two or three companies that still keep their old program. **It is not for customers who depend on it:** it is one server.
If it breaks, work stops until it is restored.

## What you need

| | |
|---|---|
| A server | Ubuntu 24.04, 2 processors, 8 GB of memory, 80 GB of **encrypted** disk, in India. Not the staging server |
| A second machine for the copies | Any that offers SFTP, with **another provider or account**, in India, 50 GB |
| A name | For example `app.example.com`, with an `A` record that points to the server |
| A mail service | One that gives an SMTP address, with your domain confirmed (SPF and DKIM), or invitations land in spam |
| An alarm service | One that calls you when an address has **not** been visited for 15 minutes |
| The rules | The GST file that the CA signed |
| On the server | [Docker](https://docs.docker.com/engine/install/ubuntu/) and Git. Open ports: 80 and 443 for everyone, 22 for you only |

## The first time

1. Make the settings:

   ```bash
   infra/staging/staging.sh pilot app.example.com
   ```

   It writes `infra/staging/.env` and stops, because some values are missing.
2. Fill in the empty lines of that file. Each has a note. Do not send the file to anyone.
3. Run this. The first time it prints a line that starts with `ssh-ed25519`. Put it into `.ssh/authorized_keys` on the second machine, and run it again:

   ```bash
   infra/staging/staging.sh update
   ```

   It ends with one thing that is WRONG: there are no GST rules yet.
4. Load the rules and look again. Everything must say `ok`:

   ```bash
   infra/staging/staging.sh rules /full/path/rules.json
   ```

   ```bash
   infra/staging/staging.sh check
   ```

5. Copy the whole file `infra/staging/.env` to a safe place that is **neither of the two machines**, such as a password manager. Without its `BACKUP_KEY`
   nobody can open the copies. Without its `DATA_KEY` the bank account numbers are lost.
6. Restore from the second machine, and write down how long it took in [backup](backup.md):

   ```bash
   infra/staging/staging.sh offsite-test
   ```

7. Try the alarm: stop one program, and wait until the service calls you. Then start it again:

   ```bash
   docker stop erp-staging-worker-1
   ```

   ```bash
   docker start erp-staging-worker-1
   ```

8. Sign up with the email of a pilot owner that you put in `SIGN_UP_EMAILS`, or with your own, to see that emails arrive.

## What happens by itself

- **Every 5 minutes** the newest pieces of the backup go to the second machine, locked with `BACKUP_KEY`. Then everything is checked, and only if
  all is well the alarm service is told so. `infra/staging/watch.log` says what was wrong.
- **Every night** a full copy is made.
- **Nothing is ever deleted on the second machine from here,** so that someone who breaks in cannot delete the copies by mistake or on purpose
  through this program. The key does allow it, so switch on snapshots there if the provider has them. Delete copies older than 40 days there, once a month.

## Later

| | |
|---|---|
| A new version | First on staging. Then `git pull` and `infra/staging/staging.sh update` in the evening. Work stops for about a minute |
| One more company | Add the owner's email to `SIGN_UP_EMAILS`, then `update`. Colleagues need only the owner's invitation |
| Is the copy good? | `infra/staging/staging.sh offsite-test`, when nobody works |

## If the server is lost

At most the last 10 minutes of work are missing. Make a new server with Docker and Git, and get the **same version** of this repository. Put the old
`.env` into `infra/staging`, from your safe place. Point the name to the new address. Then:

1. Bring the database back. The first time it prints a new line for `.ssh/authorized_keys` on the second machine. Put it there and run it again.
   It refuses if there is a database on the server already:

   ```bash
   infra/staging/staging.sh recover
   ```

2. Start everything:

   ```bash
   infra/staging/staging.sh update
   ```

3. Look at the last invoice numbers and a trial balance, and tell the companies from which minute on to enter their work again.

**Practise this once before the pilot,** on a server that you rent for an hour. Do not leave two servers running with the same settings.
