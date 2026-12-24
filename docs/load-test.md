# Load test

**Target:** 95 of 100 requests within 500 ms, for normal screens, with 100 companies and 1 million ledger lines.
**Result: met.** 95 of 100 within 56 ms, at 50 requests a second. No request failed. Measured on 24 December 2026.

## What was measured

- 100 companies with 1,018,992 ledger lines and 2.9 million audit lines, 4.5 GB. One company is much busier than the
  others and got 1 in 10 of the requests.
- One company was made through the API. Its documents were copied inside it, and the company 99 times. The same
  check of the books that the app has found no difference afterwards.
- 50 requests a second for 60 seconds, started at a fixed rate. That is about 1,500 people who each open a screen every
  30 seconds. One API program; the database, Redis and the test itself ran on the same machine (4 CPUs, 15 GB).

## Results

| Screen | Requests | Half within, ms | 95 of 100 within, ms | 99 of 100 within, ms |
|---|---|---|---|---|
| **All** | 3000 | 10 | 56 | 77 |
| **The busiest company** | 269 | 9 | 95 | 132 |
| Company, on every page | 287 | 6 | 9 | 11 |
| Home | 160 | 24 | 84 | 109 |
| Search | 312 | 9 | 13 | 18 |
| Customers | 125 | 7 | 10 | 17 |
| Customers, searched | 152 | 8 | 11 | 14 |
| Items | 143 | 8 | 11 | 13 |
| Invoices | 218 | 55 | 76 | 98 |
| One invoice | 224 | 13 | 19 | 23 |
| Terms of a customer | 175 | 8 | 13 | 22 |
| Invoice preview | 300 | 15 | 21 | 27 |
| Save an invoice | 127 | 50 | 71 | 85 |
| Customer dues | 86 | 12 | 22 | 132 |
| Payments | 76 | 14 | 39 | 48 |
| Ledger of a customer | 125 | 8 | 10 | 12 |
| Ledger of an account | 50 | 8 | 15 | 56 |
| Journals | 58 | 14 | 22 | 29 |
| Stock | 112 | 9 | 13 | 17 |
| Movements of an item | 50 | 7 | 10 | 10 |
| Bills | 61 | 35 | 65 | 154 |
| Notifications | 159 | 6 | 10 | 14 |

| Report, busiest company | ms |
|---|---|
| trial-balance | 55 |
| profit-and-loss | 93 |
| balance-sheet | 112 |
| gst-month | 81 |
| reports/sales_register | 46 |
| reports/sales_by_customer | 118 |
| reports/sales_by_item | 102 |
| reports/sales_by_month | 116 |
| reports/purchase_register | 24 |
| reports/purchases_by_supplier | 10 |
| reports/purchases_by_item | 14 |
| reports/money_register | 37 |
| reports/stock_value | 114 |
| reports/stock_summary | 121 |
| reports/slow_items | 53 |

## What it changed

The purchase register took 916 ms. It looked up document numbers by document, but the only key began with the type,
so PostgreSQL read all numbers of the company for each row. A new index brought it to 24 ms and helped the lists.

## What it does not show

- The internet between the customer and the server, and the time the browser needs to draw.
- All companies are copies of one, so their data is more alike than in real life.
- One minute, on a machine that is not the production one. Do it again on staging, for an hour, before opening to
  everyone.
- Making PDFs and large exports. They run as background jobs and do not hold up a screen.

## Do it again

```bash
npm run test:load
```

To measure again with the same data, with more requests:

```bash
RATE=100 SECONDS=120 npx tsx apps/api/test/load/run.ts
```
