# 0017. Plans, payment and unpaid accounts

**Status:** Accepted with Phase 7, or revisit then.

## Rules

- A new company has a 14-day trial with everything in it. Nothing is asked for before that.
- After the trial, or a paid month, come 7 days of grace. Then the account is **read-only**.
- Read-only refuses every change except a short list, which a test holds fixed: paying, exports, sharing
  and printing documents, removing people, and cancelling an e-invoice. Files can always be taken out.
- The state follows from two dates, so no nightly job has to switch anybody off or on.
- `BILLING_PROVIDER=none` (the default) means the service is free and nobody becomes read-only.

## Plans

- An operator loads plans from a file (`npm run plans:load`). **No price is in the program**: prices are the
  owner's decision. A loaded price never changes; a new price is a new plan.
- A price is for one user, for one month, and is the full amount charged, taxes included.
- A plan limits users, and may leave out approval rules, bank matching or GSTR-2B matching. During the trial
  nothing is left out. A plan can never leave out exports.
- Invitations count as users, so two people cannot take the last place at once.

## Razorpay

- We use Razorpay Subscriptions, with the number of users as the quantity. People pay on Razorpay's page; we
  never see a card.
- A message (webhook) is checked against its signature over the exact bytes received, then written down once by
  its event id. A job then **asks Razorpay how the subscription stands now**. So late, repeated or swapped
  messages do no harm, and a message alone can never open an account.
- The company's id is in the subscription's notes. What Razorpay returns must carry the same id.
- A plan chosen during the trial starts when the trial ends.
- More users start now. Fewer start with the next month. Cancelling keeps the days already paid.

Sources, read through search results because the site is closed to our build machine:
[webhooks](https://razorpay.com/docs/webhooks/best-practices),
[subscription events](https://razorpay.com/docs/webhooks/subscriptions),
[updating](https://razorpay.com/docs/api/payments/subscriptions/update-subscription),
[cancelling](https://razorpay.com/docs/us/api/payments/subscriptions/cancel-subscription). Field names and the
signature come from Razorpay's own `razorpay` package, version 2.9.9.

## Not done, or not known

- **Never run against Razorpay itself.** The tests use a stand-in with the same addresses and fields. Before
  charging anyone, go through the whole flow in Razorpay's test mode.
- Razorpay does not allow every kind of mandate to be changed. The app then says so, and the customer cancels
  and chooses again.
- Our own GST invoices to subscribers. This needs the owner's GSTIN and a decision by the CA.
- Yearly payment, coupons and refunds. Refunds are made in Razorpay's dashboard.
