# 0042. Dues and money on the salesperson's phone

**Status:** Accepted

The first part of the add-on *Salesman Pro* ([plan](../design/07-salesman-pro.md)).

- What a salesperson takes is a **collection**, not a receipt. **Nothing is posted** until someone with `receipts.post`
  accepts it, as with post-dated cheques ([0027](0027-post-dated-cheques.md)). The receipt number is given then.
- **Accept** makes the usual receipt. A cheque with a later date goes into the cheque register instead. A wrong one is
  refused with a reason and entered again. What was entered cannot be changed.
- Not the existing approval of a prepared receipt: it fixes the bills at entry, has no handover total, and does not fit a
  cheque with a later date.
- The table belongs to **accounting**, because reminders must take waiting money off what they ask for. **Who** may see
  dues and collect is decided in sales: the right `field.collect`, and the same customers as for orders.
- **Plan.** `salesman_pro` is needed to see dues and to enter money. The office can always accept or refuse what waits,
  also when the plan no longer has it.
- **Without internet** money is kept on the phone like an order ([0025](0025-orders-without-internet.md)). Dues are not
  kept there. The phone makes the id, so the same money sent twice is there once.
- The customer's slip says that it is not a receipt.

## Limits

- Nothing checks that money taken was entered at all. The customer's next statement and reminders are the check.
- A UPI code is a plain link, so nobody tells the program that the money came ([0026](0026-upi-and-bill-photos.md)). No real
  payment was tried, and the page was not tried on a real phone.
- No block or warning for large cash receipts. A CA must say what is needed.
- The office does not see waiting money on *Customer dues*, only on *Collections*.
- After a cheque with a later date is accepted, reminders ask for the money again until it is deposited, as for every
  cheque in the register.
