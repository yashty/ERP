# 32. Job work: goods made by someone outside

Status: accepted. The posting rules M2 and M7 and the GST rules T47 to T53 still need a chartered accountant. Until a rule
file has `jobWork`, a company registered for GST cannot send anything.

## Context

Some goods are stitched, dyed or packed by another business. The goods stay ours, travel with a delivery challan, and
must be back within a legal limit. The work costs money, and its bill often comes later than the goods.

## Decision

- **Each job worker has a place in the stock.** It is a hidden warehouse with `job_worker_id`, made when first needed.
  Nobody can choose it in a sale, transfer, count or correction. The goods keep counting as ours, at the same average cost.
- **Sending is a numbered challan** (`JW`). It moves the goods and posts nothing. It keeps names, addresses, HSN codes and
  GST rates as they were that day, prints in three copies, and stores the last day.
- **The last day is the day before the anniversary.** The law says "within one year of their being sent out". This is the
  careful reading; a CA is asked. The number of months comes from the rule file. The app warns 60 days before.
  A company without GST has no limit.
- **Goods made outside are a production order with a job worker.** Its materials are taken from the job worker's place, and
  the finished goods arrive in our own warehouse. The rate and the kind of work belong to the order. The recipe's rate for own work is left out.
- **Every piece at a job worker belongs to a challan line.** Used materials take the oldest line of the same item, batch and GSTIN.
  `job_work_use` keeps which. The database refuses more than was sent. So the last day of what is left is always known.
- **Unused goods** come back with a return (`JR`) that names the challan lines.
- **The agreed charge is posted when the goods come, and not with the bill.** The design said M2 waits for the bill. But then the goods
  would have a wrong cost until it came, and could be sold at that cost. Now the charge goes to "goods received, not billed", and
  the bill clears it as it does for bought goods. A difference changes the value of the stock, or the cost of what was sold.
- **A challan with later entries, and a delivery that is billed, cannot be cancelled.** Cancel the later one first.
- **Month closing compares** the stock at each job worker with the open challan lines, and the account of goods not billed with
  receipts, job work and bills together.
- **ITC-04 is an Excel list** with the columns of tables 4 and 5(A), to copy from. It is not a file for the portal.
- **Locks** as in [ADR 0031](0031-production.md): order, items sorted by id, number series. A bill also holds the delivery it is for.

## Consequences

- A company that switched production on earlier gets the two new number series with its first challan or return.
- The job worker must be a supplier, with a GSTIN or a state.
- **Not built:** moulds, tools and machines sent out (three-year limit), goods a supplier sends straight to the job worker, goods
  passed on to another job worker (table 5(B)), sales from the job worker's place (5(C)), goods lost there outside an
  order, extensions of the limit, e-way bills for challans, and the invoice for goods that are not back in time.
- Work done for others as a job worker is not covered.
