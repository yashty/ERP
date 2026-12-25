# 0021. Free goods and schemes

**Status:** Accepted, or revisit after the CA's answer on T35.

- **Free goods are their own line** at price zero, marked "Free" on screen and paper. The line carries no value and
  no GST, but leaves the stock at its cost, so profit shows what the gift cost. A line of 11 at the price of 10 would
  hide it.
- **CA:** the program does not decide how free goods are taxed. The rule file says it (`freeGoodsWithSale`). Without a
  yes, a company under GST cannot put a free line on an invoice.
- **Free goods never go alone.** An invoice needs at least one line that is paid for. Free samples are something else
  for GST and are not built.
- **A scheme** gives free goods for every full step ("buy 10, get 1"), or a discount on all of the item from a quantity
  on. The highest step reached counts, and it does not add to a lower one. A scheme with the customer's own price list
  comes before one for everyone. Quantities are in the item's own unit.
- **The server works schemes out**, and the page fills them in. A person can change the result. Someone who takes a free
  line out does not get it back until the quantities change.
- **Approval:** what a scheme gives is not a discount. Free goods beyond it count as a cut of 100%, so they need approval
  where a limit for discounts is set. For an invoice made from an order, the schemes of the order's date count. To end a
  scheme, give it a last day: switching it off ends it for old orders too.
- **Part of an order:** if the free goods are sent before all paid goods are invoiced, the invoice can need approval.
- **From a supplier,** free goods are a line at price zero on the receipt. They lower the average cost.
