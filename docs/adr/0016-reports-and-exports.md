# 0016. Reports, exports and Tally

**Status:** Accepted with Phase 6, or revisit then. The CA should review the points marked CA.

## Financial statements

- Profit and loss and the balance sheet are added up from the ledger each time. Nothing is stored, so
  they always agree with the trial balance.
- Both show the same dates a year before.
- **CA:** the profit of an earlier year that was never closed is shown in retained earnings, so the
  balance sheet balances whether or not a year has been closed.

## Reports

- One table in `library.ts` describes all eleven reports: the query, columns, dates and permission. The
  screen, the Excel file and the tests all use it.
- The screen shows 500 rows and Excel holds 50,000. Totals always count every row.
- Costs and profit are left out for people without permission to see them.

## Exports

- The worker makes them, one at a time for each company. It reads everything as of one moment, so a
  document posted meanwhile is either wholly in or wholly out.
- Files stay in our database for 7 days, under the same row-level security as other data. We chose this
  over file storage to avoid a second place that needs its own protection. Revisit if files get large.
- A full copy has one CSV file per table. The list comes from the database itself, so a new table is
  included without anyone remembering it. Only the owner may take one.
- A cell that starts like a formula gets an apostrophe in front, so opening the file runs nothing.

## Tally

- One financial year: ledgers with opening balances, then vouchers, in Tally's XML format.
- **CA:** accounts only. Tally does not accept vouchers on a stock-in-hand ledger, so stock goes to an
  ordinary ledger under Current Assets. Stock items, and which receipt paid which bill, are left out.
- A cancelled document appears as the original and a journal that reverses it.
- **Not yet imported into a real Tally.** The tests check that the file is sound, that every voucher
  balances, and that the ledgers end at our balances. Try it in a test company first.

## Statements by link

- A customer's statement opens from a link for 30 days, like an invoice. It is in English.
