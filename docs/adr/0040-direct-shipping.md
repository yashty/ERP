# 40. Goods sent straight from the supplier to the customer

Status: accepted. The GST treatment needs a chartered accountant before a company relies on it.

## Context

Number 18 of [business cycles](../cycle-gaps.md): the customer orders, the supplier delivers to the customer, and we bill the customer.

## Decision

- From a customer's order a person makes a purchase order for the supplier. It remembers the order and each of its lines, is for the
  same warehouse (and so the same GSTIN), and prints with the customer's address under *Deliver to*.
- When the supplier has sent the goods, one step saves a goods receipt and a delivery on the customer's order, in one transaction. Both
  are ordinary documents: the supplier's bill is matched to the receipt and the invoice is made from the delivery as always. Stock in the
  warehouse ends as it began, and the same accounts are used as for goods that pass through.
- The cost of the sale is the weighted average, as for every sale. With older stock of the item at another price, it differs a little
  from this supplier's price.
- These goods are not held for a quality check, because we never have them.
- The delivery is checked against the customer's credit limit. When it needs approval and the person cannot approve it, nothing is saved.
- To undo it, cancel the delivery and then the receipt.
- **For the CA:** the supplier's tax invoice to us is "bill to us, ship to the customer" and ours names the customer's place as the
  place of supply (IGST Act section 10(1)(b)). The system takes the supplier's tax as typed from their bill. An e-way bill made from our
  invoice names our warehouse as the place of dispatch, which is wrong for these goods: make it on the portal.
