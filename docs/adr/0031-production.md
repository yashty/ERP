# 31. Recipes, Make goods, production orders and tracing

Status: accepted. The posting rules M1 to M6 still need the review of a chartered accountant.

## Context

Many distributors pack loose goods, build sets or run a small workshop. They need the right cost of what they make, and
to know who got a bad batch. A trader who does none of this must not see any of it.

## Decision

- **A part that a company switches on.** Until then nobody sees its pages, and new work is refused. Switching on adds two
  number series (`MO`, `PE`) and three accounts. With billing on, it is the plan feature `production`. Without it, orders
  that were begun can still be finished or cancelled.
- **Recipes have versions that never change.** Another quantity or material makes the next version; another name does not.
  An order copies its version into its own lines, which can be changed while it is a draft.
- **One kind of entry does all postings** (`production_entry`), for Make goods, for goods taken apart and for orders. Each
  has its own number, so the stock card and the ledger name it. Make goods has no order and leaves nothing in work.
- **Orders go draft, released, started, closed.** The first entry starts an order. A started order can only be closed. A
  trigger keeps to these steps, and another checks that a closed order has nothing left in work.
- **Released orders promise their materials, softly.** What is planned and not used counts as promised in the stock list, on
  sales orders and in the shortages of other orders. It does not stop anyone from sending the goods. Goods picked for a
  customer do stay kept, as in [ADR 0030](0030-picking-and-packing.md).
- **Cost.** Materials go in at the weighted average. They come back at the cost they went in with. By-products are worth
  their rate in the recipe. Own work counts only when the recipe has a rate. A part delivery takes its share of
  the expected whole cost: what is in work and what is still planned, at today's cost. It never takes more than is in work. The
  last delivery takes all that is left. Spoiled goods take their share as a loss.
- **Costs that were posted never change.** So the entries of an order are cancelled from the last one back.
- **A loss on closing uses the approval limit for stock corrections.** Below it, or without one, no second person is asked.
- **Locks:** the order, then all items of the entry sorted by id, then the number series. The accounts and the series are made when the
  part is switched on, because making them during an entry would lock in another order.
- **Month closing compares** work in progress in the ledger with the started orders, and every entry with its lines.
- **Tracing reads production entries and stock movements.** There are no tables of its own. An order that used several batches counts as
  made from all of them. This names more customers than may be needed, and never too few. Returns by customers are taken off.

## Consequences

- Goods without batch tracking are named in a trace, but cannot be followed. Switch on batches for goods that may be recalled.
- An early part delivery can cost less than a later one, when goods are taken in before their materials were recorded.
- Recipes inside recipes are made one after the other. There is no planning by machine or shift, and no laboratory.
- Goods made by a job worker outside are not built yet. They need delivery challans with legal time limits.
