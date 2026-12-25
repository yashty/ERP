# Pilot

Two or three friendly companies, for one month, **beside** the program they use now. The first day is the first of a month.

## Not before

Start only when every line is done. "Ready" means that our part is finished and tested.

| # | What | Who | Our part | Done |
|---|---|---|---|---|
| 1 | GST rules answered and signed, posting rules checked. We then make the rules file from the answers | CA | The list is [ready](tax-rules.md) | |
| 2 | Privacy notice, terms, and the contract with each company | Lawyer | [Questions ready](privacy.md#questions-for-a-lawyer) | |
| 3 | A server, a second machine, a domain, a mail service, an alarm service | You | Script ready: [pilot server](pilot-server.md) | |
| 4 | Restored from the second machine, and once onto a new server | You | Script ready | |
| 5 | A Hindi reader has read the screens, emails and the [guide](pilot/guide.hi.md) | You | Written | |
| 6 | The Tally files were read by a real TallyPrime | You, or the CA | Files ready, never tried | |
| 7 | Two or three companies said yes. See below whom to ask | You | [Guide ready](pilot/guide.md) | |
| 8 | A phone number and an email for help are in both guides, and someone answers | You | | |

**Not needed for the pilot:** Razorpay and prices (it is free, `BILLING_PROVIDER` stays empty), WhatsApp, photos of bills, a provider for e-invoices, salary rates.

## Whom to ask

- Turnover **below the e-invoice limit** (rule T25), because e-invoices and e-way bills are not real yet.
- Fewer than 2,000 items and 1,000 customers. The comparison file is made for that.
- One GSTIN, so that no goods go between two GSTINs of the same company.
- Someone who knows the accounts and can give an hour a day in the first week.
- A program from which they can export lists to Excel.
- Not all of one kind: for example one with batches and expiry, one with many small bills.

## The month

| When | What | Who |
|---|---|---|
| A week before | The company exports its lists. We bring them in **on staging with names and phone numbers taken out**, to find trouble early | Both |
| Day 1 | Move in, with the [guide](pilot/guide.md). Accounts, stock and dues in the [comparison file](pilot/compare.xlsx) must differ by 0 | We sit with them |
| Week 1 | One person enters everything in both programs. We call every evening | They |
| Weeks 2 to 4 | Everyone, still in both. We call twice a week | They |
| Each Saturday | Compare all lists again. Together, go through the sheet Problems | Both |
| Last day | Compare the GST month, dues, stock and profit | Their CA |
| The day after | Fill in the table below and decide | You |

**They give customers only the bill from the old program.** Two numbers for one sale make trouble with GST.

## The decision

| Question | Good enough | Company 1 | Company 2 | Company 3 |
|---|---|---|---|---|
| Time for an invoice with 5 lines, after a week (sheet Time) | Under 60 seconds | | | |
| Differences on the last day (sheet Start) | None that is not explained | | | |
| Calls for help in week 4 | Under 2 | | | |
| Minutes in which it did not work (alarm service) | Under 60 in the month | | | |
| Do they want to pay? | Yes | | | |

## Stop when

Books differ and nobody knows why, someone sees another company's data, or work is lost. Then they go on with their old
program, which is why both run side by side. At the end, or if they leave, they take a full copy under **Exports and Tally**.

## Rehearsed

`apps/api/test/integration/pilot-month.test.ts` plays this month on every push: a company moves in from Excel, sells, buys, gets
returns, cancels, pays, and is compared each week with a second, simple set of books. Accounts, stock and dues must agree to the paisa.
**It uses made-up rates and tidy lists.** Real lists will bring surprises, which is why the week before is in the plan.

## Check after each release

On staging: sign in with a second step, make an invoice with GST and print it, take a payment, open the GST month,
make a full export, open the trial balance, sign out.
