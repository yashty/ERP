# 30. Picking, packing, scanning and labels

Status: accepted

## Context

Orders of many lines are collected in the warehouse by people with a phone or a hand-held scanner. Two of
them must not be sent for the same last piece, a wrong item or batch must be noticed at the shelf, and
the invoice must say what really left. Small companies that sell without a pick list must not notice any of this.

## Decision

- **A pick list keeps goods; it does not move stock and posts nothing.** It is made from one or more open
  orders of one warehouse. Each line names an item, a batch and a shelf, with the batch that expires first
  and never an expired one. A trigger counts what all lists keep, under the same item lock as every stock
  document, so two lists cannot keep the same piece, and no other sale, transfer or shelf move can take it.
- **Picked goods leave their shelf at once** (`shelf_movement` with the source `pick`). Until they are sent
  they are "picked for orders": in the stock of the warehouse, on no shelf and not unsorted.
- **What was not picked needs a reason**, stays on the order, and the seller sees the reason there.
- **Invoice and delivery are filled from what was picked**, with its batches. There is no separate field: when
  a document for an order line is posted, the picked goods of that line are released to it. While a list is
  still open, the order cannot be invoiced (`being_picked`). A box that was picked in part is billed in
  pieces, at the box price divided by its size and rounded to 4 decimals.
- **Cancelling a list frees the goods.** Picked ones become unsorted, because only a person knows where they
  were put down. Closing or cancelling the order does the same.
- **Boxes are numbered within an order** and only hold what was picked. They are optional. They print a packing slip
  without prices, and one label per box.
- **One scan is one piece.** The code is matched on the phone against the lines of the list, so a wrong item is
  refused at once, without a request. The server checks every quantity again. A code of the item alone does
  not say which batch it is, so the app asks; labels printed here hold `item code/batch` and need no question.
- **`zxing-wasm` reads and writes the codes** (approved as a dependency). The reader is loaded only when the camera is
  switched on, from our own server: `apps/web/copy-scanner.mjs` copies it from the package at each build. The
  Content Security Policy allows `wasm-unsafe-eval` for it, which does not allow `eval` of scripts. Pictures
  stay on the phone and are never sent.
- **Labels are Code 128.** A code that is too long for the label, or has letters other than Latin, becomes a square
  QR code. They print on A4 sheets of 24, or on a roll of 50 × 25 mm.
- `picking.view` and `picking.manage` are new rights. Owner, Manager and Warehouse have both; Accountant, Sales
  and Auditor may look.

## Consequences

- Picking needs a connection. Without one, the printed list still works and is typed in later.
- Square codes need a camera or a 2D scanner; laser scanners read only the striped ones.
- The camera needs https, which browsers demand. Hand-held scanners do not.
- Labels are for handling goods inside the company. They are not the declarations that the law wants on packed goods.
- An item has one barcode, for its own unit. A code on a whole carton is not known yet, so a carton is entered with "All".
- Goods found on another shelf than the list says: move them in the app first, or finish with a reason.
