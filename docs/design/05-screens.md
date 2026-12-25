# Screen list

**Phase** is when the screen ships. **Phone** marks screens designed for a phone
browser; the rest must stay usable there but are designed for a desktop.

| Screen | What the user does | Phase | Phone |
|---|---|---|---|
| **Access and setup** | | | |
| Sign up, sign in, forgot password | Start a trial or log in | 1 | ✓ |
| Company switcher | Move between companies (useful for CAs) | 1 | ✓ |
| Users and roles | Invite people, set roles | 1 | |
| Number series | Set prefix and format per document | 1 | |
| Audit log | See who changed what, with before and after | 1 | |
| Onboarding wizard | Company → GSTIN → financial year → import → first invoice | 6 | |
| Company and tax settings | Edit company, GST and limit settings | 2 | |
| Approval limits | Set who approves what | 3 | |
| **Everyday** | | | |
| Home | See today's sales, dues, low stock, approvals and failures | 6 | ✓ |
| Global search | Find any party, item or document (`/`) | 2, grows | ✓ |
| Approvals inbox | Approve or reject with a reason | 3 | ✓ |
| Notifications | See what needs attention | 3 | ✓ |
| **Masters** | | | |
| Customers and suppliers: list, form, statement | Manage parties and see dues | 2 | ✓ |
| Items: list, form, stock card | Manage items and see movements | 2, 4 | ✓ |
| Warehouses, units, price lists | Set up once | 2 | |
| Schemes | Set free goods and quantity discounts, filled in by themselves on sales | 8 | |
| Salespeople, routes | Say who sells to whom, and the commission | 8 | |
| Payment reminders | Switch them on, choose when and how, see what was delivered | 8 | |
| Link for ordering | Make, send and switch off the link a customer orders with | 8 | |
| Excel import | Upload, map columns, fix errors row by row, confirm | 2 | |
| **Accounts** | | | |
| Chart of accounts | View and add accounts | 3 | |
| Journal entry | Record a manual journal | 3 | |
| Receipt, payment, contra | Record money and set it against bills | 3 | ✓ |
| Bank reconciliation | Import a statement and match lines | 3 | |
| Period close | Work through a checklist, then close | 3 | |
| Trial balance, ledger, day book | Check the books | 3 | |
| P&L, balance sheet | Review results | 6 | |
| **Stock** | | | |
| Stock on hand | Search by item, warehouse or batch | 4 | ✓ |
| Shelves | See where goods lie; put them away and move them; print labels | later | ✓ |
| Pick and pack | Collect the goods of orders by scanning, pack them in boxes, print slips and labels | later | ✓ |
| Transfer, adjustment, stock count | Move or correct stock | 4 | ✓ |
| Reorder list, expiring stock | Act on shortages; create purchase orders | 4 | ✓ |
| **Purchase** | | | |
| Purchase order: list, form | Order goods | 4 | |
| Goods receipt | Receive in full or in part, with batch and expiry | 4 | ✓ |
| Supplier bill and match | Enter a bill, see differences side by side | 4 | |
| Purchase return | Send goods back | 4 | |
| Supplier dues and ageing | Decide what to pay | 4 | |
| **Sales** | | | |
| Quotation, sales order | Quote and take orders | 5 | ✓ |
| Dispatch | Deliver in full or in part | 5 | ✓ |
| Sales invoice | Create, print, share | 5 | ✓ |
| Credit note, debit note | Correct a sale | 5 | |
| Customer dues and ageing | Chase payments, share a statement | 5 | ✓ |
| **Production** (hidden until switched on) | | | |
| Make goods | Make, pack or take goods apart in one step from a recipe | later | |
| Production orders | Plan, use materials, take in goods, order what is missing, close | later | ✓ |
| Job work | Send goods with a challan, see what is out and until when, goods back unused, list for ITC-04 | later | ✓ |
| Recipes | Write recipes; look at earlier versions | later | |
| Trace a batch | See its materials, and every customer who got it | later | ✓ |
| **Staff and salaries** (hidden until switched on) | | | |
| Staff | People, their salaries, leave, advances, payslips, and what is owed when they leave | later | |
| Attendance | Mark a month by keyboard, or bring it in from Excel | later | |
| Pay runs | Check a month, have it approved, pay it, print payslips | later | ✓ |
| PF, ESI and tax dues | What is owed to each office, the files for them, and all payments | later | |
| **GST** | | | |
| E-invoice and e-way bill queue | See failures in plain words; fix or retry | 5 | |
| GSTR-1, GSTR-3B | Review, drill down, export | 5 | |
| GSTR-2B reconciliation | Upload, match, follow up with suppliers | 5 | |
| **Reports and account** | | | |
| Report library | Run, filter and export to Excel | 6 | |
| Exports | Download background exports; Tally export; full data export | 6 | |
| Plan and billing | Choose a plan, pay, see invoices | 7 | ✓ |
| Support access | Allow, limit or withdraw support access | 7 | |
| **Internal admin console** (separate app) | Tenants, plans, job health, support requests | 7 | |

## Sales invoice by keyboard

Target: under 60 seconds for a known customer and three items, tested in
Playwright with keys only.

1. `Alt+N` opens a new invoice from any screen. Date, series, warehouse and price
   list are already filled in. Focus is on Customer.
2. Type part of a name, phone or GSTIN; `Enter` picks. Dues and credit left appear
   beside the name.
3. Type part of an item name or SKU, `Enter`; quantity, `Enter`; `Enter` accepts
   the price; the next line opens. Stock on hand shows on the line.
4. `Enter` on an empty line jumps to the total.
5. `Ctrl+Enter` posts, then offers Print (`P`), WhatsApp (`W`) and New (`N`).

`Alt+C` adds a new customer or item without leaving the invoice. Browsers and
Windows reserve some shortcuts, so the final keys will be tested in Chrome, Edge
and Firefox.

## Rules for every screen

- **Empty state:** says what the screen is for and offers the first action.
- **Errors:** say what happened and what to do, next to the field. For example,
  "Only 12 in stock at Main Godown. You entered 20."
- **Words:** "Goods received", not "GRN posting"; "Dues", not "AR open items".
- **Drafts save themselves,** so a dropped connection never loses an invoice.
- **English and Hindi** from Phase 1; CI fails on a string missing in either.
- **Lists** all have search, filters, a remembered view and Excel export.
- **Accessibility:** WCAG 2.2 AA; status is never shown by colour alone.
