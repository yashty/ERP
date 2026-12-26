# 0025. Orders without internet

**Status:** Accepted

The page "Take orders" goes on when the internet fails. Invoices, receipts and stock do not: numbers without gaps, stock
that never goes below zero and a ledger in balance need the one database. An order needs none of these until it arrives.

- **Who.** A salesperson for their own customers. Now also everyone who may write any order (`sales_orders.post`), for all
  customers, so that the counter can go on too.
- **What the phone keeps** (IndexedDB): customers with town, phone number and route, items with price, the price lists of
  these customers, running schemes, and whether there is stock. No costs, no stock figures, no dues. At most 3,000 customers
  and 5,000 items; the page says so when there are more. It is fetched each time the page opens.
- **The page itself** is kept by a service worker of 70 lines (`apps/web/public/sw.js`), without a library. It keeps only
  this page and its files. Everything else goes to the server as before.
- **Every order goes to the phone first, then to the server,** also with good internet. The number of the order on the phone
  is its idempotency key. So if the answer is lost, sending again gives the same order and not a second one. The server
  remembers keys for 30 days; the phone stops sending by itself after 25.
- Orders are sent when the internet is back, every 30 seconds while the program is open, and by a button.
- **The server has the last word.** Price and schemes are those of the moment it arrives, worked out again. The same code
  (`priceGoods`) runs on both sides, so they differ only when something changed. Then the page shows both totals. The date
  is the day it was taken, at most 30 days back.
- An order that is refused stays on the phone with the reason, to be corrected or deleted. An order that may have arrived
  already cannot be changed there.
- **Privacy.** The copy is not used after three days without the server. It is deleted at sign-out, when the server says the
  person is signed out, and when someone else signs in. Sign-out asks first if orders would be lost.

## Limits

- The page must have been opened once with internet on that phone.
- **An iPhone may delete what a site stored after seven days without use**, unsent orders included. Putting the page on the
  home screen helps. Not tried on a real iPhone; the tests use Chromium.
- Stock is not kept for an order until it arrives, so two people can promise the same goods.
- Someone who takes the phone can read the copy with some skill, as with any app that works offline. Phones need a lock.
- Background sending with the program closed is not done: iPhones do not offer it.
- The customer's own ordering link needs internet.
