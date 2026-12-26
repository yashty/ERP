# 37. What lies beside the main path

Status: accepted. Rules T19, T58 and L6 in the [tax rules](../tax-rules.md) and posting rules P21 and A9 still need a chartered
accountant.

## Context

Numbers 7 to 15 and 25 of [business cycles](../cycle-gaps.md): things that do not stop a sale or a purchase, but that cost money when
nobody follows them.

## Decision

- **Freight billed later** moves an amount from an expense line of a supplier's bill onto the goods of a receipt or a bill, in
  proportion to their value. As everywhere, the share of goods still in stock changes their value, and the rest goes to Purchase price
  difference. A bill or receipt with freight on it cannot be cancelled. **Not built:** freight paid by voucher without a bill.
- **Below cost** is a warning on the invoice preview, for people who may see costs. It blocks nothing. A salesperson who may not see
  costs gets no warning, because the warning would tell them the cost.
- **Late orders** are two reports, from suppliers and to customers.
- **Small suppliers** are marked by hand. The last day is 15 days after the goods came, or the agreed days, at most 45. The first
  receipt counts, else the date of the bill. *Home* reminds a week before.
- **Changing an order** saves a new one and takes the old one away in the same step: cancelled if nothing moved for it, else closed.
  Documents stay unchangeable ([ADR 5](0005-posting-and-immutability.md)). The new one has a new number, and a supplier or customer who
  holds the old paper needs the new one.
- **GST credit after 180 days** is one posting per bill, pressed by a person. What should be held back today is compared with what has
  been, so a payment, or a payment taken back, shows up by itself. It needs `creditBack` in a confirmed rule file. The amount goes to
  *GST credit given back*, an asset. **Not built:** interest, and filling this into a return: the month shows the figure.
- **Files** (PDF, JPEG, PNG; 5 MB; 10 for a record) are kept in the database, so they are in the same backup and behind the same
  row-level security. The bytes are apart from the row, so the audit history does not hold a second copy. Removing erases the bytes.
  Whoever may see the record may see its files. The full copy of a company's data holds them.
- **Claims** record what was claimed, what the other side agreed to and what came. They post nothing: the money arrives as a supplier
  credit or a receipt, which does.
- **Trips** record who carries which invoices, and what became of each. They move no stock and no money. Money brought back is a normal
  receipt with the trip's number as its reference, and the trip adds those up. A signed challan is kept as a file.
- **E-invoice number for a self-invoice** is typed in from the portal. There is no automatic sending until a real provider is connected
  ([ADR 9](0009-e-invoice-submission.md)).

## Consequences

- The database grows with files. At 10 files of 5 MB a record this is the first thing to watch on a server's disk, and the full copy of
  a company's data is limited in size by its zip format.
- A receipt typed without the trip's number is not counted for the trip.
