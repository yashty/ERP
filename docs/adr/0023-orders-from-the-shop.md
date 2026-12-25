# 0023. Orders from the shop

**Status:** Accepted

Two people order from a shop: our salesman standing in it, and the shopkeeper. Both use web pages made for a phone. There
is no app to install, because one more program in two app stores costs more than it gives at this size. The pages can be
put on the home screen.

## The salesman

- The right `field.order` opens one page. The login must also be linked to a salesperson who is active. Then it shows only
  the customers of that salesperson, their prices, and the salesperson's own orders. Other customers answer "not found".
- What they save is a **sales order** at once: it has a number and keeps stock.
- Prices, discounts and schemes come from the server. The page sends item, unit and quantity, nothing else.

## The customer

- Staff make a **link for each customer**. There is no password, because a shopkeeper will not keep one more. **Whoever has
  the link can order for that customer**, and sees their prices and last orders. So it shows no dues, no invoices and no
  stock figures (only whether there is stock), and staff can switch it off. A new link is then a different one.
- The key stands after the `#` in the address, so the browser never sends it as part of an address and it stays out of
  server logs. It is the id of the link with an HMAC made from a secret of the server. The database holds only the id: a
  copy of the database does not give working links.
- What a customer sends is a **request**: a row in `sales_order` of the kind `request`, without a number and without
  keeping stock. A stranger with a link can then waste a minute of ours, but not our stock or a number. Staff check it and
  save it as an order, or decline it. The customer sees which.
- The same order sent twice is one request, because the page chooses its id. A customer can have 20 waiting, and a link can
  ask 120 times a minute.
- When the company has not paid, its links refuse orders.

## Left out

- **Working without internet.** A chosen order stays in the browser and is sent when the person tries again. Prices and
  schemes are not kept on the phone.
- Pictures of goods, collecting money, visits and targets.
