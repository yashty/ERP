# 35. A supplier's link for sending a quote

Status: accepted.

## Context

Typing in suppliers' answers is work. A portal with logins would mean passwords and support for people outside the company.

## Decision

- **A link for one supplier and one request**, made like the customer's ordering link (see [0023](0023-orders-from-the-shop.md)):
  an id with an HMAC, after the `#` in the address. The database holds only the id. There is no sign-in.
- **It is in the email**, and can be copied or sent on WhatsApp. Staff can switch it off; a new link is then a different one.
- **It shows only that request**: the buyer's name and contact, the delivery address, the note and the goods, and what was sent
  through the link before. No other supplier, no price of the company's, and nothing staff typed for this supplier.
- **It stops working** after the reply-by date (30 days after the request when there is none), when the request is cancelled or
  ordered, when the supplier is switched off, and while the company has not paid. All give the same answer.
- **An answer replaces the supplier's earlier one**, also one typed by staff. It is marked as sent by the supplier, and those who
  run requests are told. At most 20 answers for one request, and 60 calls a minute for one link.
- Nothing is ordered by itself. An order that waits for approval fails if the supplier has answered again since.

## Risk

Whoever has the link can answer for the supplier. The buyer still chooses the quote and makes the order.
