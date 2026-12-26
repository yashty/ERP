# Open questions

**All 17 recommendations were accepted on 24 December 2026.** Items for the CA and the
lawyer are still open, as are the choices only you can make: hosting provider (3),
e-invoice provider (12) and prices (17).

## Needed before Phase 1

1. **Is one tenant one legal entity?** *Recommend yes.* Someone with two companies
   gets two tenants and switches between them, so books can never mix.
2. **How many GSTINs per company?** *Recommend one in v1, with the data model
   ready for more.* Several GSTINs bring taxable transfers between states and
   separate returns. *Changed since:* several are possible, see
   [ADR 0028](../adr/0028-several-gstins.md).
3. **Where will it be hosted?** *Recommend one cloud provider's Mumbai region,
   with managed PostgreSQL.* You need to pick the provider and own the account. Can
   wait until staging is set up at the end of Phase 1.
4. **May I add these dependencies?**

   | Need | Recommend | Phase |
   |---|---|---|
   | File storage | S3-compatible storage (MinIO for local use) | 2 |
   | Excel read and write | `exceljs` | 2 |
   | Exact decimals | `decimal.js` (already inside Prisma) | 1 |
   | PDF, including Hindi text | Headless Chromium in the worker | 5 |
   | Logs, metrics | `pino`, OpenTelemetry | 1 |
   | Error tracking | Sentry or a self-hosted equivalent | 1 |
   | Email | The hosting provider's mail service | 1 |

## Needed before the phase shown

5. **Can goods leave without an invoice?** (Phase 5) Your flow has delivery, then
   invoice. GST law generally wants the invoice at or before dispatch. *Recommend
   that dispatch creates the invoice in the same step, and that delivery alone needs
   a stated reason.* Confirm with the CA.
6. **Do back-dated entries change past costs?** (Phase 4) *Recommend no.* Costs
   follow posting order and posted cost of sales never changes. The catch: when
   purchases are entered late, a past-date stock value can differ slightly from
   Tally's, which recalculates.
7. **Is average cost per company or per warehouse?** (Phase 4) *Recommend per
   company.* Transfers then never change cost.
8. **When does purchase GST count as usable credit?** (Phase 3) *Recommend holding
   it as "awaiting 2B" until it matches GSTR-2B,* so the books agree with the
   return.
9. **What about approvals in a one-person company?** (Phase 3) *Recommend that
   approvals stay off until there is a second user with an approver role.*
10. **What counts towards a credit limit?** (Phase 5) *Recommend unpaid invoices,
    plus deliveries not invoiced, plus this sale, less unallocated receipts.* Open
    orders and post-dated cheques only show as a warning (cheques: [ADR 0027](../adr/0027-post-dated-cheques.md)).
11. **How does 2B data arrive?** (Phase 5) *Recommend uploading the file from the
    GST portal in v1.* Fetching it automatically needs a GSP contract and the
    customer's OTP consent.
12. **Which e-invoice provider?** (Phase 5) A GSP contract is a commercial
    decision with onboarding outside our control. *Recommend starting talks during
    Phase 2.* Until it is signed, only the fake provider and any sandbox can be
    tested, and I will report it that way.
13. **How does WhatsApp sharing work?** (Phase 5) *Recommend the phone's share
    sheet, or a WhatsApp link to a PDF that expires.* Automatic sending needs the
    paid WhatsApp Business API.
14. **Is income-tax TDS on purchases in v1?** (Phase 4) *Recommend recording it on
    bills and payments, with no TDS return filing.*
15. **Are composition dealers, exports and SEZ sales in v1?** (Phase 5) *Recommend
    selling only to regular GST taxpayers in v1. Customers and suppliers of any type
    are still supported, except exports.*
16. **What does read-only mean for an unpaid account?** (Phase 7) *Recommend a
    7-day grace period, then no new documents. Viewing, printing, export, payment of
    the subscription and cancelling an existing e-invoice still work.*
17. **Plans, prices and seat limits?** (Phase 7) Yours to set. Your own
    subscription invoices to customers also need GST treatment.

## For the CA

- Review [posting rules](03-posting-rules.md) and [tax rules](../tax-rules.md).
- Questions 5, 6, 8 and 14 above.
- Discounts agreed on sales made before 1 November 2026 but credited after it:
  old or new rule?
- Goods sent between two GSTINs of one company: which value to use, and T40 to T45.
- Rounding the invoice total to a whole rupee, with tax kept in paise per line.
- Reversing GST credit on lost, expired and free-sample goods.
- The [payroll rules](../payroll-rules.md), and a sheet of twelve months for 50 people to compare with.

## For a lawyer

- **DPDP roles:** for tenants' customer data we appear to be a processor and the
  tenant the fiduciary; for our own sign-up data we are the fiduciary. Contracts and
  notices depend on this.
- **Deletion against retention:** tax and company law require books to be kept for
  years. The design blanks out personal details that are no longer needed but keeps
  the financial record. Is that enough?
- **Staff data:** employees' pay, bank accounts, PAN and attendance are kept for a company. What notice must it give them, may it keep
  the data after they leave, and for how long?
- **After cancellation:** how long do we keep a tenant's data, and who is
  responsible for statutory retention?
- Terms of service, liability for wrong tax figures, support-access consent wording,
  and breach-notice duties.

## Known risks

| Risk | What the design does |
|---|---|
| Tax rules change often: two GST changes took effect in 2026 alone | Dated rate and rule data; each document records the version it used |
| GST portal or GSP outage | Queue, retries, visible failures, and a warning before the reporting limit |
| Gapless numbers make posting in one series one-at-a-time | Counter locked last and briefly; tenants can use several series; load-tested in Phase 7 |
| Prisma cannot express RLS, triggers or row locks | Hand-written SQL migrations, and typed raw SQL in a few reviewed places |
| Scope is large for v1 | Phases ship working slices; first cuts would be price lists, bank statement import and stock counts |
