# 0022. Salespeople, routes and commission

**Status:** Accepted

- A **salesperson** is a name on a list, not a user. Many never log in. Those who do are linked to their login.
- A customer has one salesperson and one route. A new order or invoice takes the customer's salesperson, an invoice from
  an order takes the order's, and a person can choose another. The name is stored on the document, so moving a customer
  to someone else leaves old sales where they were.
- The **route** is not stored on documents. The report uses the route a customer is on now, because routes are drawn
  again often and people compare whole routes.
- **Commission** is one percentage for each salesperson, on sales before GST less returns. It is worked out in the
  report with today's percentage and never booked by itself: when to pay, on what, and TDS differ too much. It is paid
  like any other expense.
- **Money received** counts for whoever made the invoice it was set against, on the day it was set. Money on account
  counts for nobody until then, and a cancelled receipt is taken off again.
- Commission is seen only by people with `salespeople.manage` (Owner and Manager at first).
