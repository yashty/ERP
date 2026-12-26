# 0028. Several GSTINs in one company

**Status:** Accepted

A business with branches in two states has one GSTIN in each. The law treats them as different persons for GST
(T40 in [tax rules](../tax-rules.md)), but they share one set of books, one stock value and one list of customers.

- **The warehouse decides.** Each warehouse belongs to one GSTIN. An invoice, note, bill or return takes the GSTIN, state,
  address and number series of its warehouse, so nobody has to choose. Only a bill without goods, opening balances and the
  uploaded GSTR-2B file ask for it. With one GSTIN no screen shows the question.
- **Fixed once used.** What a warehouse posted is in the returns of its GSTIN, so a trigger refuses to move it to another. A new
  warehouse is the way out.
- **Empty means the main GSTIN** in every table that says whose GST something is (`journal_line`, `tax_entry`, `input_document`
  and others). Rows from before stay right without being touched, and code that knows nothing of this still works.
- **One account for each kind of GST,** with the GSTIN on the journal line, instead of a set of accounts for each GSTIN. The month,
  set-off, amounts due and tax payments are worked out for one GSTIN at a time; credit never moves between them.
- **Numbers:** each further GSTIN gets its own series for invoices, notes and transfers, such as `I07/26-27/00001`.
- **Goods sent to a warehouse of another GSTIN** are a taxed supply. The app makes a tax invoice (`TI/...`), posts the GST one
  side owes against credit the other side is waiting for, and puts it in both returns. It is no sale: nobody owes money and the goods
  keep their cost. The person enters the value; the app does not work it out. It can be cancelled while the goods are on the way and
  only in the same month.
- **Off until a CA confirms it.** Such transfers are refused unless the rule file says `transfersBetweenGstins`.
- Only regular GST taxpayers can add GSTINs, all with one PAN. Another PAN is another legal entity, so another company here.

## Limits

- Costs shared by branches are not divided. The law has a separate registration for that (input service distributor, T43),
  which the app does not support.
- Profit and loss, stock cost and TDS are for the whole company, not for each GSTIN.
- No e-way bill from the app for goods sent between branches. Make it on the portal.
- Goods that arrived are sent back with a new transfer, which has its own tax invoice.
- Going back to the release before this one is safe only until a company adds a second GSTIN. That release reads just one of them.
