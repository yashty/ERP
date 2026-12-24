# 0013. Ledger, money and approvals

**Status:** Accepted with Phase 3, or revisit then. The CA should review the ledger rules.

## Accounts and entries

- **Flat list of accounts, each in a Tally-like category** (sales, direct expense, cash and bank and
  so on). The data model's parent accounts are left out: reports group by category.
- **Control accounts** (receivables, payables, stock, GST and similar) accept no manual entry.
- **Open items** are positive amounts with a side: receivable, payable, customer advance or supplier
  advance. Money above the bills it pays becomes an advance.
- **Year close** posts on 31 March when March is closed. Reopening March reverses it. Until a past
  year is closed, the trial balance shows its profit inside retained earnings.
- **Months close in order and reopen from the latest.** Closing is refused if an earlier month is
  open or if records differ from the ledger. It only warns about waiting approvals, unmatched bank
  lines and an opening difference.
- **Opening stock value** cannot be typed as an opening balance. It comes with the opening stock of
  Phase 4, so that stock and ledger agree.

## Approvals

- Every command first runs in a savepoint, so a request that could never post is refused at once. It
  is stored with its exact contents and runs again, with all checks, when it is approved.
- The person who asked cannot approve. If nobody else in the company may approve, it posts at once,
  and the audit log shows it.
- Reopening a closed month and changing a supplier's bank details always need approval.

## Bank matching

A statement line is matched automatically only when exactly one entry has the same amount within five
days. Uploading the same statement twice adds nothing.

## Roles

Role permissions can be changed per company, except the Owner's. Managing users cannot be given to
another role. New roles cannot be created yet.

## Encryption

Supplier account numbers are encrypted with AES-256-GCM. The key comes from `DATA_KEY`. Losing it
makes those numbers unreadable, so it must be backed up apart from the database.
