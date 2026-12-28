# Salesman Pro: plan

**Status:** steps 1 to 3 are built, see [ADR 42](../adr/0042-field-collections.md). Not built: suggested bills, targets,
visits and product pictures. It starts with dues and collecting money on the route. Targets, visits and product
pictures come later and are not planned here.

## What it is for

A salesperson in a shop can see what the customer owes, take cash, a cheque or a UPI payment, and record it on the phone.
The office then checks the money and books it. It extends the page *Take orders* ([ADR 23](../adr/0023-orders-from-the-shop.md)).

## The main decision: a collection is not yet a receipt

What the salesperson records is a **collection**: a claim that money was taken. **Nothing is posted** until someone with
`receipts.post` accepts it, as with post-dated cheques ([ADR 27](../adr/0027-post-dated-cheques.md)).

- The books change only when the office has the money, or has seen it in the bank.
- A receipt number stays gapless and is given by the server when the receipt is made.
- The office can see how much cash each salesperson still has to hand over.

Not chosen: the existing way of preparing a receipt for approval (`receipts.create`). It fixes the bills at the time of
entry, fails if one is paid meanwhile, has no handover total, and does not fit a cheque with a later date.

## Screens

| Who | Where | What |
|---|---|---|
| Salesperson | *Take orders*, customer list | Amount overdue beside each customer |
| Salesperson | A customer | *Dues*: each open bill with date, due date, days late and amount. Money on account, cheques held, and collections not yet accepted |
| Salesperson | A customer | *Collect*: amount, how, reference or cheque details, note. The office chooses the bills when accepting |
| Salesperson | After saving | A slip to send by WhatsApp: amount, date, who took it. It says that it is **not a receipt** |
| Salesperson | *Take orders* | *My collections*: waiting, accepted or refused with the reason |
| Office | New page *Collections* | Waiting ones by salesperson with totals. *Accept* or *Refuse* |

## Accepting

| Collected as | What *Accept* does |
|---|---|
| Cash | The usual receipt, into the cash account chosen |
| UPI or bank transfer | The usual receipt, after the reference is found in the bank |
| Cheque dated today or earlier | The usual receipt, by cheque |
| Cheque with a later date | An entry in the cheque register. The receipt is made from there |

The office can change which bills are settled. Discount and TDS are entered only by the office. A wrong collection is
refused and recorded again, never edited. A bounced cheque is handled as today, by cancelling the receipt.

## Rules

- A salesperson sees and collects only for their own customers. Others answer "not found", as for orders.
- A new right, `field.collect`, for owner, manager, sales and field. A migration adds it to existing companies.
- Dues shown to the salesperson are the same figures as on *Customer dues*. No costs or profit.
- A collection waiting does **not** reduce dues or free credit. It is shown beside them.
- Payment reminders take waiting collections off what they ask for, so a customer who paid is not chased.
- If a customer moves to another salesperson, a waiting collection stays with whoever took the money.
- Money brought back by a delivery trip stays as it is today.
- The same collection sent twice is one, because the phone chooses its id.

## Data and code

- One table, `collection`: customer, salesperson, day, how, amount, reference, cheque bank, number and date, note, state (waiting, accepted, refused), reason, and the receipt or cheque it became. Forced row-level security
  and audit, as for every table.
- The table and accepting live in `accounting`, so that reminders can read it. `sales` decides whose customers these are
  and calls it through its `index.ts`. No new module, and no arrow that [module boundaries](01-modules.md) forbid.
- A new plan feature, `salesman_pro`, in `FEATURES`. Order taking stays as it is, without the add-on.
- English and Hindi text, and ADR 42 for the decision above.

## Steps

Each can be released on its own.

| Step | Builds | Tested by |
|---|---|---|
| 1. Dues on the phone | Right, plan feature, dues on the customer and in the list | Own customers only, another company's ids, figures equal *Customer dues*, plan without the feature |
| 2. Collecting | Table, *Collect*, *Collections* page, accept and refuse, slip, reminders | Each row of *Accepting*, two people accepting at once, sent twice, refused, closed month, one browser test from shop to receipt |
| 3. Away from internet | Collections kept on the phone and sent later, as orders are ([ADR 25](../adr/0025-orders-without-internet.md)). A UPI code on the phone for the amount | Lost answer, sign-out with unsent money, another person signing in |

Dues are **not** kept on the phone. [ADR 25](../adr/0025-orders-without-internet.md) keeps money owed off it, and a lost
phone would otherwise carry every customer's debts.

## Decided

Built with the plan's answers to these:

1. Must the office accept before the books change? The plan says yes.
2. Must dues be visible without internet? The plan says no.
3. Is it a paid extra, or in every plan? The plan builds the switch either way.

## Ask a CA

- What the program must block or warn about for large cash receipts (the income tax limit of Rs 2 lakh).
- Which date the receipt takes when cash is handed over days after it was collected. The plan uses the day of collection,
  unless that month is closed.
