# Pilot

Two or three friendly companies, for one month, **beside** the system they use now.

## Not before

- [ ] A CA has filled and signed the GST rules, and checked the posting rules
- [ ] Hosting, staging, mail service, domain
- [ ] A restore drill with the real copies ([backup](backup.md))
- [ ] Privacy notice, terms and the contract, from a lawyer
- [ ] Plans and prices loaded, and one payment made in Razorpay's test mode. Or `BILLING_PROVIDER=none`: free
- [ ] A Hindi reader has read the texts
- [ ] The Tally files were read by a real TallyPrime

**E-invoices and e-way bills only go to a test provider.** A company that must make e-invoices cannot use this for its
real invoices until a GST service provider is connected.

## With each company

1. Day 1: create the company, go through **Get started**, import customers, items, stock and dues.
2. Compare the trial balance and the stock value with their old system. They must be equal before anyone goes on.
3. Week 1: one person makes the day's invoices in both. Compare the totals each evening.
4. Weeks 2 to 4: everyone, still in both.
5. End of the month: compare the GST month, dues, stock and profit. Their CA looks at the GST month.

## What we want to know

| Question | Good enough |
|---|---|
| Time for an invoice with 5 lines, after a week | Under 60 seconds |
| Differences at the end of the month | None that is not explained |
| Calls for help from each company, in week 4 | Under 2 |
| Do they want to pay? | Yes |

## Check after each release

On staging: sign in with a second step, make an invoice with GST and print it, take a payment, open the GST month,
make a full export, open the trial balance, sign out.

## Stop when

Books differ and nobody knows why, someone sees another company's data, or work is lost. Then they go back to their old
system, which is why both run side by side.
