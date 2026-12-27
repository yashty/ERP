# Audit: code and features against comparable software

27 December 2026, on commit `88d569d`. It adds to [market gaps](market-gaps.md) and [cycle gaps](cycle-gaps.md) and does not repeat them in full.

## Verdict

The engineering is well above what is usual for a product at this stage. The product is **not yet sellable as GST
software**: it has no confirmed tax rules, no live e-invoice provider, and it stops at an Excel sheet where competitors
prepare or file returns. Put compliance before any new module.

## What was run

| Check | Result |
|---|---|
| Type check, lint, module boundaries (406 modules) | Pass |
| Unit tests | 75 of 75 |
| Integration tests (real PostgreSQL and Redis) | 979 of 979 |
| Browser tests | 26 of 26 |
| `npm audit` | No known vulnerabilities |

Not run: load test, restore drill, staging and pilot jobs (CI defines the last three). The code review was targeted
(sign-in, sessions, tenant isolation, public links, uploads, invoicing, stock, ledger, GST month, deployment), not every
line. No penetration test. No competitor was tried: their features come from web search results, many from third parties.

## Engineering against industry practice

| Area | State | Note |
|---|---|---|
| Tenant separation | Strong | Forced row-level security, separate database roles, every company route tested with another company's ids |
| Books | Strong | One path into the ledger and stock. The database refuses unbalanced entries, closed months and stock below zero, also back-dated |
| Money, repeats, numbering | Strong | Decimals only, idempotency keys in the same transaction, gapless numbers |
| Audit trail | Strong | Database triggers the app role cannot switch off, which is what the Companies (Accounts) Rules ask of accounting software |
| Sign-in and web | Good | scrypt, leaked-password check, second step, CSRF checks, content security policy. Gaps below |
| Delivery and operations | Good for a pilot | CI rehearses restore and a new server. One server, no failover |
| Maintainability | Good | Strict types, enforced module rules, 37 decision records |

## Findings in the code

None is critical.

| # | Severity | Finding | Fix |
|---|---|---|---|
| 1 | Medium | **A shared link to an invoice, statement or other paper cannot be switched off.** It works for 30 days for anyone who has it (`apps/api/src/kernel/share-links.ts`). Order and quote links can be switched off | Add `revoked_at`, check it on opening, and a button |
| 2 | Medium, not tried with a real file | **GSTR-2B upload reads the first sheet that has data** (`apps/api/src/modules/masters/excel.ts`, `readSheet`). The portal's workbook, as we understand it, starts with a notes sheet and has two heading rows, so people would have to copy the data into a new sheet | Read the portal's file (or its JSON) directly. Test with a real download |
| 3 | Medium | **The GSTR-1 figures do not list large inter-state sales to unregistered buyers one by one.** All unregistered sales are summed by state and rate (`apps/api/src/modules/tax/returns.ts`). Table 5 wants invoices above Rs 1 lakh each, and credit notes against them separately | Split them out. Ask the CA about table 8 (nil and exempt) too |
| 4 | Low | PDFs are made inside the web request, three at a time per process. [Load test](load-test.md) says PDFs run as background jobs; they do not, and were not measured. Public links can trigger them | Measure, correct the document, cache or queue if slow |
| 5 | Low | [Security checklist](security-checklist.md) V5 says only Excel files are taken and nothing is served back. PDFs and photos are now stored and downloaded. They are checked by their first bytes only, with no virus scan | Update the checklist, decide on scanning |
| 6 | Low | Integration tests print 30 warnings that `client.query()` is called while a query is running. `pg` 9 will remove this | Find the parallel queries inside one transaction before upgrading |
| 7 | Low | 100 wrong passwords an hour from many addresses lock the owner of an address out of signing in | Accept, or let a password reset lift it |
| 8 | Low | No automatic dependency update, code scanning or secret scanning is set up in `.github` | Add Dependabot and code scanning |
| 9 | Low | Client addresses are trustworthy only behind the proxy: the web app passes `X-Forwarded-For` on unchanged (tried). A setup without Caddy or a load balancer in front lets a caller choose their address and slip the per-address limits | Say so in the runbook |
| 10 | Low | [Market gaps](market-gaps.md) says barcode labels cannot be printed. Item, shelf and box labels can | Correct the document |

Already known and still open: a company cannot require the second step of all users, people cannot see their sessions,
and there is no program to change `DATA_KEY`.

## Features against comparable software

Compared with TallyPrime, BUSY, Marg and Zoho Books (small distributors), and ERPNext (open-source ERP).

### Blocks selling it

| Gap | Others | Here |
|---|---|---|
| Real GST rates and rules | All | Rule file waits for a CA |
| Live e-invoice and e-way bill | All | Test provider only |
| GST returns | Zoho and Marg say they file from inside; ERPNext prepares GSTR-1 and 3B | Excel in our own layout, to retype. No portal file |
| Invoice Management System (accept, reject, keep pending) | TallyPrime 7.1 has updates for it; ERPNext is said to support it | Noted as rule T22, not built. Only "accept into the books" |
| Fetch GSTR-2B | TallyPrime, Marg and Zoho say they reconcile from the portal | Upload only, see finding 2 |

### Expected by buyers

| Gap | Note |
|---|---|
| Annual return (GSTR-9) data | TallyPrime 7.2 exports it |
| TDS returns | TallyPrime does them; here TDS is only recorded |
| Bank feeds and payments | TallyPrime connects to some banks; here a statement is uploaded |
| Own logo and invoice layouts | Not found in the data model |
| API keys and outgoing webhooks | There is an OpenAPI description, but only a browser session can call it |
| Cash-flow report, fixed assets, serial numbers | See [cycle gaps](cycle-gaps.md) and [market gaps](market-gaps.md) |
| Exports, SEZ paperwork, other currencies | Left out on purpose |

Accessibility has no automated check. Add one before selling to larger buyers.

### Where this product is ahead or distinctive

Maker-checker approvals, an audit trail by design, three-way match of order, receipt and bill, full Hindi, offline order
taking, and data export that keeps working when unpaid. Competitors may have some of these; this was not checked.

## What to do, in order

1. CA-signed rules, and an e-invoice provider (GSP). Both depend on outside people: start now.
2. A GSTR-1 file the portal accepts, with finding 3 fixed. Then GSTR-2B from the real file, then IMS actions.
3. Findings 1, 4 and 5 (small).
4. An outside security test before opening sign-up.
5. Logo on invoices, then what pilot companies ask for. Hold new modules until then.

## Sources

- TallyPrime [7.2 release notes](https://help.tallysolutions.com/release-notes-tallyprime-7-2/), [7.1 summary (third party)](https://www.tallyprime.org/tally-prime-7-1-whats-new/)
- Zoho Books [GST guide (third party)](https://www.patronaccounting.com/blog/zoho-books-guide-indian-businesses-2026)
- Marg [product site](https://margcompusoft.com/)
- ERPNext [GST guide (third party)](https://www.esoftech.com/blog/erpnext-gst-compliance-in-india-setup-returns-e-invoicing-and-e-way-bills/)
- GSTN [advisory on the Invoice Management System](https://tutorial.gst.gov.in/downloads/news/revised_advisory_on_ims.pdf)
- [Table 5 limit of Rs 1 lakh (Tally help)](https://help.tallysolutions.com/tally-prime/gstr-1/b2c-large-invoices-5a-5b/); confirm the notification with the CA
- [Audit trail rule, practitioners' guide](https://taxguru.in/company-law/audit-trail-compliance-rule-3-1-rule-11-practitioners-guide.html)
