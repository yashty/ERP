# Compared with the market

Checked on 24 December 2026. For deciding what to build next, not for advertising.

**How sure this is.** What **we** have was checked in the code and the running app. What **others** have comes from
search results that quote the makers' own pages, because those sites could not be opened from here. "?" means that the
search did not show it, **not** that it is missing. Try the products, or ask three distributors, before spending much.

## Side by side

| | We | TallyPrime | BUSY | Marg ERP | Zoho Books | Vyapar |
|---|---|---|---|---|---|---|
| Real GST rates and e-invoices today | **No** | Yes | Yes | Yes | Yes | Yes |
| File GST returns from the program | No, Excel for the month | Yes | Yes | Yes | Connected to the GST site | ? |
| Match purchases with GSTR-2B | By uploading the file | Fetched | Yes | ? | ? | ? |
| Free quantity and schemes (buy 10, get 1) | Yes, built after this review; a CA must confirm the GST | ? | Yes | Yes | ? | ? |
| App for salesmen, orders by retailers | Both in the phone's browser, built after this review; the salesman's page also without internet | ? | Mobile app; orders not clear | Yes | ? | ? |
| Sales by salesman, commission | Reports, built after this review | ? | Reports | Reports by salesman and route | ? | ? |
| Works without internet | Only taking orders. Built after this review | Yes | Yes | ? | ? | Yes |
| Phone app | Browser only | Reports in a browser | Yes | Yes | ? | Yes |
| Bank connection | Upload a statement | Yes | ? | Yes | ? | ? |
| WhatsApp | One at a time, by hand | Yes, paid add-on | Yes | Yes | ? | Yes |
| Payment reminders to customers | By email; by WhatsApp once we have an account at Meta. Built after this review | Yes | ? | Amounts owed by WhatsApp | Yes | Yes |
| Barcode: scan | Yes, since this review | ? | Yes | Yes | ? | Yes |
| Barcode: print labels | No | ? | Yes | ? | ? | Yes |
| Batch and expiry | Yes | ? | Yes | Yes | ? | ? |
| Shelves in a warehouse, minimum per warehouse | Yes, since this review | ? | ? | ? | ? | ? |
| Pick lists, packing by box, scanning with the phone, labels | Yes, since this review. Needs internet | ? | ? | ? | ? | ? |
| Making goods, recipes, tracing a batch | Yes, since this review | ? | ? | ? | ? | ? |
| Goods sent to a job worker | Yes, since this review. With GST it waits for a CA. ITC-04 as a list to copy | ? | ? | ? | ? | ? |
| TDS | Recorded only | Yes | Yes | ? | ? | ? |
| Payroll | Yes, since this review. It waits for rates a CA has signed. Returns are not filed | Yes | In higher editions | ? | ? | ? |
| Several GSTINs in one company | Yes, since this review. Taxed transfers between them wait for a CA | ? | ? | ? | ? | ? |

## Prices to compare with

As quoted, without GST where the source says so. Resellers disagree, so ask before using a number.

| Product | Price |
|---|---|
| TallyPrime | Rs 22,500 once for one user, Rs 67,500 for many users on one network; renewal Rs 4,500 and Rs 13,500 a year |
| BUSY | Smart plan Rs 8,000 a year |
| Marg ERP | Rs 10,300 (Basic) or Rs 13,900 (Silver) once; salesman app Rs 5,550 a year for 2 salesmen to Rs 25,000 for 25 |
| Zoho Books | Rs 749 to Rs 7,999 a month, paid yearly, with 3 to 25 users; Rs 150 a month for each more |

## What to do, in this order

### 1. Without these nobody can switch to us

1. **Real GST rules, signed by a CA.** The program is ready; the rule file is missing.
2. **A real e-invoice and e-way bill provider.** Only a test provider is connected.

### 2. Why a distributor would say no

3. **Free quantity and schemes.** Built since. A CA must still confirm how free goods affect GST (T35 in
   [tax rules](tax-rules.md)). Missing: discounts by value of the bill, schemes for a group of items.
4. **Salesmen:** who sold it, route, sales, collection and commission are built since. Missing: targets, visits and
   commission by item. **Orders from the shop** are built since: a salesman's page for the phone, and a link with which
   a customer orders. Missing there: pictures of the goods, collecting money, and dues.
5. **Payment reminders** are built since. Email works. WhatsApp needs a paid account at Meta and an approved text (see
   the [runbook](runbook.md)). Missing: SMS, and a reminder before the due date.
6. **When the internet fails,** orders can be taken since, on the page "Take orders", and are sent later. Invoices still
   need internet, because numbers without gaps cannot be given offline. The desktop products can make them.

### 3. Expected, and smaller

7. On the invoice: your logo. (A UPI code to pay with is there since [ADR 0026](adr/0026-upi-and-bill-photos.md).)
8. Barcode labels to print, and scanning with the phone's camera.
9. Fetching GSTR-2B and sending returns through the provider of number 2.
10. Bank connection. Until then, more kinds of statement files.
11. Several GSTINs in one company, and a register of post-dated cheques, are built since. Missing: sharing costs between
    branches (input service distributor), profit for each GSTIN, and deposit slips for cheques.

### Leave out for now

Fixed assets, budgets, cost centres, many currencies. Few distributors of this size choose a product for them, and
"Export to Tally" covers their accountant.

## Where we are strong

We have these. The search did not compare them, so do not claim that others lack them.

- Two people, limits, and approval for large payments, discounts and supplier bank details.
- Books that cannot be changed quietly: a posted document is corrected by a new one, and every change is logged.
- Order, goods and bill are compared before a supplier is paid.
- Nothing to install, no fee for a server, plain words, all of it in Hindi, and an invoice without touching the mouse.
- All data can be taken out at any time, also when the customer stops paying.

## What testing the whole product showed

| Tried | Result |
|---|---|
| Every company screen, on a desktop in English and on a phone in Hindi, with a million ledger lines | 114 of 114 open without an error |
| Barcode scanner | **Failed.** Scans were ignored, and codes ran together. With Enter twice, a stock correction could be saved too early. **Mended**, with a test |
| No internet while saving an invoice | A clear message, nothing lost, saved at the second try |
| Double click on "Post invoice" | One invoice |
| Invoice with 40 lines | Saved in 0.3 seconds |
| Printed invoice | Right, but plain: see number 7 |

Small things, not mended:

- Names of the first accounts are stored in English, so they stay English in Hindi.
- On a phone, the top of the page takes a quarter of the screen.
- When the cursor is in a quantity and a barcode is scanned, the code lands in the quantity.

## Sources

- TallyPrime: [product](https://tallysolutions.com/tally-prime/), [features by release](https://help.tallysolutions.com/tallyprime-features-release-wise/), [prices, from a reseller](https://tallysupport.in/guides/tallyprime-price-list-2026.php)
- BUSY: [prices](https://busy.in/pricing/), [consumer goods](https://busy.in/accounting-software/fmcg/), [Standard](https://busy.in/standard/), [shops](https://busy.in/accounting-software/pos-billing-software/), [GST](https://busy.in/accounting-software/gst-accounting/)
- Marg ERP: [product](https://margcompusoft.com/), [order app](https://margcompusoft.com/eorder_salesman_order_app.html), [consumer goods](https://margcompusoft.com/distribution/fmcg_software_india.html), [prices, from another company](https://scalesaathi.in/guides/marg-erp-price-india/)
- Zoho Books: [prices](https://www.zoho.com/in/books/pricing/), [e-invoices](https://www.zoho.com/in/books/e-invoicing/), [GST](https://www.zoho.com/in/books/gst-accounting-software/)
- Vyapar: [features](https://vyaparapp.in/blog/vyapar-app-features/), [barcode](https://vyaparapp.in/free/inventory-management-software/barcode)
