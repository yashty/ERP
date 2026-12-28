# 39. Quality check on arrival

Status: accepted.

## Context

Number 17 of [business cycles](../cycle-gaps.md): food, medicine and makers of goods must look at what arrives before it is used. A
second warehouse could stand in, but nothing stopped a sale from it.

## Decision

- An item can be marked *Check quality when it arrives*. Each arrival of it, by a goods receipt or a supplier's bill, starts a check.
- The goods are in stock and in the books at once, because they are ours: only their use is held. The database holds them, in the same
  way it keeps goods picked for an order, so no screen or endpoint can sell, move, use or correct them away. Older stock of the same
  item and batch stays free.
- A person records how many passed and how many were turned down, with a reason. Turned-down goods stay held until a purchase return
  sends them back or a stock adjustment writes them off. A return may also take goods nobody has looked at yet; an adjustment may not.
- Cancelling the receipt, the return or the adjustment puts the check back as it was.
- Turning the mark on or off changes only goods that arrive afterwards. Stock found, transferred in or made is not checked.
- **Not built:** lists of what to test with measured values, a check of goods made in production, a certificate on the check, and
  posting the turned-down goods to a separate account.
