# 38. Long agreements

Status: accepted.

## Context

Number 18 of [business cycles](../cycle-gaps.md): prices and quantities settled once with a customer or a supplier, and taken in parts.

## Decision

- An agreement has a party, a period, and one price, discount and quantity for each item. It posts nothing and keeps no stock: goods are
  promised only by the orders made from it.
- What has been drawn is counted from the orders each time, never stored: the ordered quantity of each order that is not cancelled, and
  for a closed order only what was delivered, invoiced or received. A cancelled or closed order gives the rest back by itself.
- An order made from an agreement keeps its price, discount and unit, is dated inside its period and cannot pass what is left. The
  agreement is locked while an order draws from it, so two people cannot take the same last pieces. Free goods are not drawn.
- One table serves both sides. The rights are those of the orders, so no role changes.
- An agreement is never edited. To change a price, close it and make a new one.
- **Not built:** orders that draw from an agreement and hold other items as well, a price that changes within the period, a warning when a
  period is ending, and drawing directly by an invoice without an order.
