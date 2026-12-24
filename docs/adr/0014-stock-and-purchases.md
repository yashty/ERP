# 0014. Stock and purchases

**Status:** Accepted with Phase 4, or revisit then. The CA should review the points marked CA.

## Documents

- **A posted document is never edited.** Cancel it, and copy it to a new one. Cancelling needs a
  date and a reason, and fails while a later document depends on it.
- **Lines may be in packs.** Both the pack quantity and the quantity in the item's own unit are kept.
- An item with stock movements cannot change its unit, type or batch settings.

## Stock value

- The app works out values under a row lock per item. A database trigger keeps the totals, refuses
  stock below zero, also on past dates, and refuses closed months.
- **A price change after receipt** goes to stock for the goods still there, and to Purchase price
  difference for the rest. Goods "still there" are counted per item, because the average is per item.
- **Cancelling** uses the original values. When the goods left would then have an impossible value,
  the correction goes to Purchase price difference in the same entry.
- **Batches:** goods out without a chosen batch use the batch that expires first, never an expired one.

## Transfers, counts and adjustments

- Goods on the way sit in a hidden system warehouse. A transfer has no ledger entry.
- A count posts counted minus expected, so goods may move meanwhile.
- **CA:** giving back GST credit on lost, damaged or free goods is typed by hand. The app warns, and
  works out nothing.

## Supplier bills

- GST is typed as printed. **CA:** nothing is calculated or checked against a rate, because no tax
  rule is confirmed yet. The total must match the lines within ₹1.
- A bill cannot cover more than was received. A difference above ₹500 or 1% needs approval.
- Charges go to the goods by value, or to Freight expense. GST without credit becomes cost.
- **CA:** TDS is typed by hand and lowers what is owed to the supplier.
- A return lowers its bill first. Whatever was already paid becomes an advance with the supplier.

## Left out

- PAN is not stored, because it is part of the GSTIN. Suppliers without a GSTIN have no PAN field yet.
- Transfers between two GST registrations, because they are taxable supplies.
- Reorder levels are per company, not per warehouse.
- Goods found on the shelf that were not on the count sheet need their own adjustment.
