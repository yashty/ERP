# 34. Requisitions, requests for quotation and supplier quotes

Status: accepted.

## Context

Larger customers ask for goods inside the company before anyone buys, and compare several suppliers before ordering.
Smaller ones order straight away, and must not be slowed down.

## Decision

- **All of it is optional.** A purchase order can still be made directly. Nothing here moves stock or money.
- **A requisition uses the approval engine.** Someone who may not approve sends it, and it waits under Approvals. It exists as a
  document only once approved.
- **A request for quotation** comes from one requisition or from nothing, and asks up to 10 suppliers for the same lines.
  The PDF and email carry no price of ours. There is at most one email to a supplier a day, and 100 a day for a company.
- **The buyer types in each answer**, or the supplier sends it through a link ([0035](0035-supplier-quote-link.md)). A newer answer cancels the older one, which stays in the audit log.
- **"Lowest" means cost.** Goods plus freight, and GST only when the company cannot claim it back. Only quotes for every line that
  are still valid compete for the lowest total.
- **The order is made from the quote**, through the usual purchase order command and its approval. It is checked again when
  posted: same supplier, lines and prices, still the supplier's latest and valid answer, and no other order for the request.
  A reason is required if a complete, valid quote costs less, or if the chosen one covers only part.
- **One request, one order.** Cancelling the order opens the request again.
- Prices in quotes are shown only to people who may see costs.

## Not built

- A portal where suppliers sign in.
- Splitting one request between several suppliers.
- Freight as an amount on the purchase order. It is written in the order's notes, and recorded on the bill when it arrives.
