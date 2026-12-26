# Privacy and retention

For a lawyer and for whoever runs the service. The law meant here is the Digital Personal Data Protection Act,
2023 (DPDP) and its rules. **Nothing here has been checked by a lawyer.**

## Two roles

- For **people who sign in**, we decide what is kept and why, so the duties are ours.
- For the **customers and suppliers a company writes down**, that company decides, and we work for it. This
  needs a contract with each company.

## What is kept, and for how long

| What | Where | How long |
|---|---|---|
| Name, email, language, consent | `app_user` | Until the person deletes the account; then only the name |
| Password (scrypt hash), second step (encrypted) | `user_credential`, `user_second_step` | Until the account is deleted |
| Sessions | Redis | 2 hours without use, 12 hours at most |
| Business records of a company | PostgreSQL | Not deleted. See question 2 |
| Audit log | PostgreSQL | Not deleted. See question 2 |
| Reminders to customers, with their email or number | `payment_reminder` | Not deleted. See question 2 |
| Customers' names, towns, phone numbers and prices, for orders without internet | On the phone of who takes orders | Until sign-out; not used after three days without the server |
| Employees: name, phone, pay, attendance, leave, UAN and ESI number; bank account and PAN encrypted. Aadhaar is never asked for | `employee`, `payslip` and others | Not deleted. See question 13 |
| Photos of supplier bills, and what was read from them | `bill_photo` | Until the bill is saved, 30 days at most |
| Files a person keeps with a document: bills, challans, photos of goods, with whatever is on them | `document_file`, `document_file_content` | Until a person removes them. The record that there was a file stays. See question 2 |
| Uploaded Excel lines | `import_row` | 90 days |
| Export files | `export_file` | 7 days |
| Notifications | `notification` | 180 days |
| Finished jobs, stored answers of repeated requests | `outbox_event`, `idempotency_key` | 30 days |
| Invitations, with the invited email | `invitation` | Not deleted. See question 5 |
| Logs with internet addresses | The log service | Set this in the log service. See question 3 |
| Backups | The backup store | 35 days, see [backup](backup.md) |

## What people can do

| Right | How |
|---|---|
| Know what is kept | `/privacy`, and their own account page |
| Correct | Account page |
| Delete, or withdraw consent | Account page |
| Complain | The address in `PRIVACY_CONTACT`, shown on `/privacy` |

## Who else gets data

| Who | What |
|---|---|
| Provider of the second machine, for the pilot | Copies of everything, locked with a key that it does not have |
| Hosting provider | Everything, encrypted at rest by the provider |
| Mail provider | Email address, name, company name. For payment reminders also the customer's name, bills and amounts |
| Meta (WhatsApp), if switched on | The customer's number, name and amount overdue, and the company's name |
| Anthropic (outside India), if the server has it and the company's owner agreed | Photos of supplier bills, with names, prices, GSTIN and whatever else is on the paper |
| Razorpay | What the customer types on its page. From us: the company's id, plan and number of users |
| Have I Been Pwned | The first 5 characters of a password's hash |
| Sentry, if switched on | Type and place of an error, with ids |
| GST service provider, later | The e-invoice |

## Questions for a lawyer

1. The text of the notice and of the consent, in English and Hindi. Do other languages have to be offered?
2. How long must a company's books and audit log be kept after it leaves, and when must they be deleted? What
   may be deleted on request?
3. How long must access logs be kept, and for how long at most?
4. Is keeping the name in a company's audit log after someone deletes their account allowed? We assume yes,
   because the law asks companies for an edit log.
5. May invited people's emails be kept in the company's log?
6. The contract with companies about their customers' data, and the list of companies we use.
7. Whom to tell about a data breach, how fast, and with what text. The [runbook](runbook.md) has a place for it.
8. Must the data stay in India? We assume a region in India.
9. Terms of service, and the refund and cancellation rules that Razorpay asks for.
10. Must customers of a company agree before they are reminded by email or WhatsApp, and how is that shown? The
    program only tells the company to ask them.
11. May photos of supplier bills go to an AI company outside India, on the owner's agreement alone? What must the
    contract with it say about keeping them and about training?
12. Do we need a data protection officer, and what do we do about users under 18?
13. Employees' data: which notice must the company give, how long must wage records be kept, and when must bank account and PAN be deleted
    after someone leaves?
