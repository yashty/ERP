# 29. Shelves in a warehouse, and a minimum for each warehouse

Status: accepted

## Context

A distributor with a godown needs to know on which shelf goods lie, to count one shelf at a time, and
to keep a second warehouse or shop filled. Many of our customers have one room and no shelves, and
nothing may become harder for them.

## Decision

- **A shelf holds a quantity, never a value.** Moving goods between shelves makes no journal entry and
  needs no document number. Costs stay per item, as in [ADR 6](0006-inventory-costing.md).
- **"Unsorted" is worked out, not stored:** the stock of the warehouse less what is on its shelves.
  Receipts, returns and cancellations need no knowledge of shelves; their goods arrive unsorted.
- **Goods that leave take unsorted ones first, then the shelves in order of their names.** A trigger on
  `stock_movement` does this for every document, in the same transaction. The app says so on the
  shelves page. Choosing the shelf while picking comes with pick lists.
- **`shelf_movement` is append-only; `shelf_position` is kept by a trigger**, which refuses a shelf below
  zero, and shelves that together hold more than the warehouse. The app has no right to write the totals.
- Moving goods takes the same lock as every stock document (`lock_item_costs`, items in order), so a sale
  and a move at the same time take turns and cannot deadlock.
- **Counts have a line per shelf**, and one for unsorted goods. Differences of one item are added up, and
  only that sum changes stock and accounts. Goods found on the wrong shelf change no stock. As before,
  the difference is applied and not the counted number, so goods may move while people count. If less is
  left than the difference, only what is left is taken off that shelf.
- A shelf is switched off only when it is empty. It is never deleted.
- **A minimum per warehouse** is separate from the company-wide reminder to order. Goods on the way in,
  from another warehouse or on an open order for this one, count. Another warehouse is suggested only for what it can spare above its own minimum, without
  expired batches, those under the same GSTIN first. The rest is suggested for buying.

## Consequences

- Shelves start when the first one is added. There is no setting, and a warehouse without them works as before.
- When goods are taken from a shelf other than the one the app chose, the shelf quantities drift until
  someone moves them in the app or counts. The stock of the warehouse stays right.
- A cancelled sale does not go back to its shelf by itself. It arrives unsorted.
- Not built yet: pick lists, packing, scanning of shelves, and printed shelf labels.
