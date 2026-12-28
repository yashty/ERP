# Tax rules and sources

For developers; the CA gets a shorter list in plain words. Checked on 24 December 2026, T3, T28 and T37 on
25 December, and T54 to T60 on 26 December. **No rule here may be coded until its
status is "Confirmed".** The only exceptions are T16, T33 and T34, used since Phase 2 to
check how codes are written. They decide no tax.

Official documents read on 25 December 2026: Circulars 92/11/2019 and 209/3/2024, the CGST Rules as on
1 January 2022, and the Council's press releases of September 2025 and October 2026. The current Act, the
current Rules and the notifications of 2026 could not be opened: `taxinformation.cbic.gov.in` sends an
incomplete certificate chain. Status shows what was seen:

- **Read**: the official document was read, but it may have changed since. The CA has not confirmed it.
- **Excerpt**: a search result quoted or summarised the official page. Open the page to confirm.
- **Secondary**: only articles or law-firm notes were seen.
- **Unchecked**: from general knowledge; no source seen.
- **Confirmed**: full official text read, and signed off by the CA. *None yet.*

## How a rule gets into the system

The program contains no rate and no GST decision. They come from a **rule file** that an operator
loads after the CA has signed it off:

```bash
npm run tax:load -- path/to/rules.json
```

Our staff can also add them in the staff console, under *Tax and payroll rules* ([ADR 43](adr/0043-rules-in-the-console.md)).

The [test file](../apps/api/test/fixtures/fictional-rules.json) shows the layout. Its values are made
up and production refuses it. **No real rule file exists yet.** For each entry the CA decides:

| Entry | What to decide | Rules below |
|---|---|---|
| `effectiveFrom` | First day these rules apply. A change of law is a new file | T2, T3, T6 |
| `confirmedBy`, `confirmedOn`, `sources` | Who read which official text, and when | all |
| `rates` | GST rates that items may have | T1, T2, T3 |
| `sameState`, `otherState` | How a rate splits into CGST, SGST and IGST | T7 |
| `alwaysOtherState` | Buyers who always get IGST | T11 |
| `placeOfSupply` | Billing or delivery address, by type of buyer, and when goods go to someone else | T8, T9, T10 |
| `buyerAddressFrom` | From which taxable value an invoice to an unregistered buyer needs their address and state (`null`: never). Without this entry every such invoice needs it | T38 |
| `chargesTaxedWithGoods` | Whether freight carries the tax of the goods. If not, freight is refused | T5 |
| `freeGoodsWithSale` | Whether goods given free beside paid goods carry no GST of their own. If not, free lines are refused | T35 |
| `transfersBetweenGstins` | Whether goods sent to a warehouse of another GSTIN of the company are taxed as the app does it. If not, such transfers are refused | T40 to T45 |
| `jobWork` | `inputMonths`: months within which goods must be back from a job worker (`null`: not decided, and a company with GST cannot send any) | T47 to T53 |
| `selfInvoice` | `withinDays`: days for our own invoice after goods or services came from someone without GSTIN. `eInvoiceFrom`: first day such an invoice needs an e-invoice number (`null`: not decided). Without this entry no self-invoice can be made | T54 to T58 |
| `creditBack` | `afterDays`: days after the date of a bill from which credit on the unpaid share goes back (`null`: not decided, and nothing is offered) | T19 |
| `creditNoteUntil` | Last day for a credit note with GST | T15 |
| `eInvoiceFor` | Buyers whose invoices go to the portal | T25 |
| `setOff` | The order in which credit pays tax | T20 |

**Fixed in the program, for the CA to confirm:** rounding (T4), the point where credit may be
taken (T18), and cancelling an invoice only within its month. See [ADR 0015](adr/0015-sales-and-tax.md).

**Not built:** retail-price valuation (T2), discounts after the sale that reduce our own GST (T14), interest on credit given back (T19), the
e-invoice time limit (T26), e-invoices for purchases (T28, T58), and e-way bill thresholds and expiry (T29 to T31).

## Rates and value

| # | Rule | How the system uses it | Source | Status |
|---|---|---|---|---|
| T1 | From 22 Sep 2025 most goods are at 5%, 18% or 40%, with special rates of 3%, 1.5% and 0.25% | Rate data with dates | Notification 9/2025-Central Tax (Rate); [Council press release](https://gstcouncil.gov.in/sites/default/files/2025-09/press_release_press_information_bureau_0.pdf) | Secondary |
| T2 | From 1 Feb 2026 the 28% schedule is removed; most tobacco goods and pan masala move to 40%, biris to 18%; retail-price valuation for these; compensation cess withdrawn on them | Rate data; `valuation_basis` | Notification 19/2025-Central Tax (Rate); [article](https://taxguru.in/goods-and-service-tax/gst-rates-restructured-tobacco-pan-masala-1st-february-2026.html) | Secondary |
| T3 | From 1 Nov 2026 rates changed for a few goods, among them retreaded tractor tyres (5%) and psyllium seeds (exempt) | Must be read before loading rates | Notifications 02/2026 and 03/2026-Central Tax (Rate), 27 Oct 2026, [Gazette](https://egazette.gov.in/); [article, seen only as a search result](https://taxguru.in/goods-and-service-tax/gst-1-november-2026-item-wise-guide-notifications.html) | [Council FAQ](https://gstcouncil.gov.in/sites/default/files/2026-10/faqs_on_recommendations_made_in_57th_gst_council_meeting.pdf) Read; rate and date Secondary |
| T4 | Tax amounts are rounded to the nearest rupee, 50 paise and above up | CA to confirm that this applies to tax payable and not to each invoice line | [CGST s.170](https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/acts/2017_CGST_act/active/chapter21/section170_v1.00.html) | Excerpt |
| T5 | Taxable value includes freight and packing charged by the supplier, and excludes discounts shown on the invoice | Tax calculation | [CGST s.15](https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/acts/2017_CGST_act/active/chapter4/section15_v1.00.html) | Unchecked |
| T35 | "Buy one, get one free" is two supplies for one price, not a free supply; the seller keeps the input credit. Free samples and gifts are different: no GST, but the credit must be given back | `freeGoodsWithSale`. A free line has no value and no tax. Ask also whether its quantity belongs in the HSN summary (today it does), and which rate counts when the free item has another rate. The circular points to s.8 on mixed supplies, so another rate could apply to the whole price | [CBIC Circular 92/11/2019-GST](https://gstcouncil.gov.in/sites/default/files/2024-06/circular-cgst-92.pdf); samples: CGST s.17(5)(h) | Read (circular) |
| T36 | The e-invoice has a separate field for free quantity (`FreeQty`) | Each line sent to the provider says whether it is free; the real provider must map it | [Schema, copy](https://sleekbill.in/images/articles/Json-format-e-invoice.pdf) | Secondary |
| T6 | Rate to use when the rate changes between supply, invoice and payment | Picks the rate date | CGST s.14 | Unchecked |

## Place of supply

| # | Rule | How the system uses it | Source | Status |
|---|---|---|---|---|
| T7 | Same state: CGST + SGST. Different state: IGST | Compares supplier state with place of supply | IGST s.7 and s.8 | Unchecked |
| T8 | Goods that move: the place where the movement ends | Default is the ship-to state | [IGST s.10(1)(a)](https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/acts/2017_IGST_Act/active/chapterv/section10_v1.00.html) | Excerpt |
| T9 | Delivered to someone else on the buyer's instruction: the buyer's principal place of business | Bill-to/ship-to sales use the bill-to state | IGST s.10(1)(b), same page | Excerpt |
| T10 | Unregistered buyer: the address on the invoice, else the supplier's location. If billing and delivery addresses differ, the delivery address | Address required on such invoices | IGST s.10(1)(ca); [Circular 209/3/2024](https://gstcouncil.gov.in/sites/default/files/2024-09/circular-no-209-03-2024.pdf) | Read (circular) |
| T11 | Supplies to SEZ are inter-state | Party treatment "SEZ" | IGST s.7(5) | Unchecked |

T9 and T10 can pull in different directions when an unregistered buyer has goods
sent to a third person: s.10(1)(ca) overrides clauses (a) and (c), but does not name (b). CA to decide.

## Invoices and credit notes

| # | Rule | How the system uses it | Source | Status |
|---|---|---|---|---|
| T12 | Invoice number: consecutive, one or more series, at most 16 characters, letters, digits, `-` and `/`, unique in a financial year | Series format is validated on setup | [CGST Rule 46(b)](https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/rules/cgst_rules/active/chapter6/rule46_v1.00.html) | Read (2022 text) |
| T13 | Invoice for goods is due at or before removal; a challan alone only in listed cases | Dispatch creates the invoice | CGST s.31, Rule 55 | Unchecked |
| T14 | From 1 Nov 2026 a discount after sale reduces GST if a credit note is issued and the buyer reverses the credit; a prior agreement is no longer needed | **Not built** for our sales: a credit note for a discount is always made without GST. For purchases see T59 | CGST s.15(3)(b) and s.34 as changed by Finance Act 2026 s.153-154; [article](https://taxguru.in/goods-and-service-tax/post-sale-discounts-credit-notes-section-15-3-november-2026-gst-amendments.html) | Date: Excerpt. Wording: Secondary |
| T15 | GST credit notes have a cut-off: 30 November after the financial year, or the annual return if earlier | Blocks or converts to a commercial credit note | CGST s.34(2) | Secondary |
| T38 | An invoice of ₹50,000 or more (taxable value) to an unregistered buyer shows name, address, delivery address and state with code | `buyerAddressFrom`. An invoice from that amount on is refused without an address with a state | Rule 46(e), [CGST Rules, 2022 text](https://cbic-gst.gov.in/pdf/amended-01012022-CGST-Rules-2017-Part-A.pdf) | Read (2022 text) |
| T39 | The invoice says whether tax is payable on reverse charge; copies are marked for recipient, transporter and supplier, except on e-invoices | Tax invoices print "No", as the program makes no sales under reverse charge. Self-invoices print "Yes". *Print* gives the original, *Print all copies* gives all three. The customer's link shows the original | Rules 46(p) and 48, [CGST Rules, 2022 text](https://cbic-gst.gov.in/pdf/amended-01012022-CGST-Rules-2017-Part-A.pdf) | Read (2022 text) |
| T16 | HSN: 4 digits up to ₹5 crore turnover, 6 above it; separate B2B and B2C tables in GSTR-1 | HSN length check; report layout | [GSTN advisory](https://www.mahagst.gov.in/public/uploads/gstnadvisory/1760596735_345%20Reporting%20of%20HSN%20codes%20in%20Table%2012%20and%20list%20of%20documents%20in%20table%2013%20of%20GSTR%201%201A.pdf) | Secondary |
| T17 | No GST on advances for goods (regular taxpayers) | Advance receipts post no tax | Notification 66/2017-Central Tax | Unchecked |
| T60 | A credit note gives the number and date of the invoice it belongs to. From 1 Nov 2026 the law on credit notes changed, also about this link | A return without one of our invoices changes GST only with the number and date of the old invoice, and within T15. Without them the credit note has no GST | Rule 53(1A), [CGST Rules, 2022 text](https://cbic-gst.gov.in/pdf/amended-01012022-CGST-Rules-2017-Part-A.pdf); s.34(1), [CGST Act, August 2021](https://cbic-gst.gov.in/pdf/CGST-Act-Updated-31082021.pdf); change of 2026: [article](https://taxguru.in/goods-and-service-tax/post-sale-discounts-credit-notes-section-15-3-november-2026-gst-amendments.html) | Read (2022 and 2021 text); change Secondary |

## Codes that masters check

| # | Rule | How the system uses it | Source | Status |
|---|---|---|---|---|
| T33 | A GSTIN has 15 characters: 2 for the state, 10 for the PAN or TAN, 2 for the registration, 1 check character | A GSTIN with another shape is refused. A check character that does not fit gives a **warning only**, because we found its formula in no official source | [CBIC flyer](https://cbic-gst.gov.in/pdf/e-version-gst-fliers/regn-GST-onlineversion-07june2017.pdf), [GST Council flyer](https://gstcouncil.gov.in/sites/default/files/e-version-gst-flyers/Registration_under_GST_Law_new.pdf) | Layout: Excerpt. Check character: Unchecked |
| T34 | Two-digit state codes 01 to 38 (25 merged into 26, 28 replaced by 37) and 97 for Other Territory. GSTINs that start with any other code are refused, including UN bodies and non-residents | State lists; state read from the GSTIN | [E-invoice master codes](https://einvoice1.gst.gov.in/Others/MasterCodes) for some; [ClearTax list](https://docs.cleartax.in/cleartax-docs/e-invoicing-api/e-invoicing-api-reference/resources-and-master/state-master) for the rest | Secondary |

HSN codes on items must have 4, 6 or 8 digits (T16). A company can set in its sales settings that a
GST invoice needs at least 4 or 6 digits for every item. It is off until someone chooses, and the system
does not work out the turnover itself. Branch transfer invoices follow the same setting.

The state of a party's billing address must be the state of its GSTIN. Other addresses may be anywhere.
Someone who looks a GSTIN up on the GST portal can write down its status, registered name and the date;
a status other than active is a warning on the party and on a new invoice, not a refusal.

## Input credit

| # | Rule | How the system uses it | Source | Status |
|---|---|---|---|---|
| T18 | Credit needs the invoice, receipt of goods and the supplier's reporting | "Awaiting 2B" account | CGST s.16(2) | Unchecked |
| T19 | Supplier not paid within 180 days of invoice: reverse the credit, claim again on payment | *GST credit*: offered for each bill past `creditBack.afterDays` with an unpaid share, never for reverse charge, and claimed again after payment. The month shows the net amount. **Not built:** interest, and the lines of the return. Counted from the date of the bill | [CGST Rule 37](https://cbic-gst.gov.in/pdf/amended-01012022-CGST-Rules-2017-Part-A.pdf) | Read (2022 text, probably rewritten since) |
| T59 | When a supplier lowers the value with a GST credit note, the buyer's credit goes down. Without GST on the note the credit stays | A supplier's credit takes the GST from their note and lowers the credit by it. If no credit was taken, the cost goes down instead | s.34(2), [CGST Act, August 2021](https://cbic-gst.gov.in/pdf/CGST-Act-Updated-31082021.pdf); s.15(3)(b) and s.34 as changed from 1 Nov 2026: [article](https://taxguru.in/goods-and-service-tax/post-sale-discounts-credit-notes-section-15-3-november-2026-gst-amendments.html) | Read (2021 text); change Secondary |
| T20 | IGST credit is used first, then CGST and SGST; CGST and SGST credit cannot pay each other | Monthly set-off. The Rule lets IGST credit pay CGST and SGST in any order; CGST first is our choice | CGST Rule 88A, same document | Read (2022 text) |
| T21 | No credit on certain purchases, or on goods lost, destroyed, written off or given free | Bill line flag; write-off journal | CGST s.17(5) | Unchecked |
| T22 | Buyers accept, reject or keep pending each supplier record in the Invoice Management System; silence counts as acceptance. Since Oct 2025 credit notes can be kept pending and the reversal amount stated | 2B reconciliation actions | [GSTN advisory](https://tutorial.gst.gov.in/downloads/news/revised_advisory_on_ims.pdf) | Secondary |
| T46 | Credit on materials in goods spoiled during production: must it be reversed, as for goods lost or destroyed (s.17(5)(h))? | **Not built.** A production loss posts no GST and gives no warning. A question for the CA | None read | Unchecked |

## Several GSTINs in one company

See [ADR 0028](adr/0028-several-gstins.md).

| # | Rule | How the system uses it | Source | Status |
|---|---|---|---|---|
| T40 | Registrations of one person in different states, or several in one state, count as distinct persons. Goods sent between them are a supply even without payment (Schedule I, para 2) | A transfer to a warehouse of another GSTIN makes a tax invoice, output GST for the sender and credit for the receiver | [CGST s.25(4)](https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/acts/2017_CGST_act/active/chapter6/section25_v1.00.html); Schedule I: [article](https://taxguru.in/goods-and-service-tax/stock-transfers-gst-rules-compliance.html) | s.25(4) Excerpt; Schedule I Secondary |
| T41 | Value between distinct persons is the open market value, or else that of like goods; if the receiver may take full credit, the value on the invoice is accepted | The person enters the value without GST. The app asks them to check it with their CA | [Rule 28](https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/rules/cgst_rules/active/chapter4/rule28_v1.00.html); [Circular 210/04/2024](https://gstcouncil.gov.in/sites/default/files/2024-09/circular-no-210-04-2024.pdf) | Excerpt |
| T42 | The composition scheme is for all registrations of a PAN or none (s.10(2) proviso) | Further GSTINs are possible only while the main one is regular | [GST Council flyer](https://www.gstcouncil.gov.in/sites/default/files/e-version-gst-flyers/composition-levy-scheme.pdf) | Excerpt |
| T43 | From 1 Apr 2025 credit on services shared by several GSTINs goes through an input service distributor registration | **Not built.** A bill belongs to one GSTIN | [EY alert](https://ey.com/en_in/alerts-hub/2024/08/government-notifies-effective-date-for-amendments-made-in-gst-law-vide-finance-act-2024) | Secondary |
| T44 | Credit and tax to pay are kept apart for each GSTIN | Month, set-off, dues and payments are for one GSTIN | None found | Unchecked |
| T45 | Each GSTIN may have its own number series, and transfers between GSTINs are reported in GSTR-1 as sales to a registered buyer | Own series for each further GSTIN; transfers stand in the table of registered buyers | None found | Unchecked |

## Job work

See [ADR 0032](adr/0032-job-work.md). The texts read are of 2021 and 2022, so the CA must check for later changes.

| # | Rule | How the system uses it | Source | Status |
|---|---|---|---|---|
| T47 | A registered business may send inputs to a job worker without tax. They must be back within one year of being sent out, or be supplied from there. Capital goods have three years; moulds, dies, jigs, fixtures and tools have no limit | `inputMonths` in the rule file. The last day is the day before the anniversary: is that right? Only inputs are built | s.143(1), [CGST Act, August 2021](https://cbic-gst.gov.in/pdf/CGST-Act-Updated-31082021.pdf) | Read (2021 text) |
| T48 | The goods travel with a delivery challan in three copies, with number, date, names, GSTINs, HSN, description, quantity, taxable value and signature. Place of supply when they go to another state | Printed so. No tax amount, because it is no supply. The value is the average cost unless someone enters another: may it be so? | Rules 45(1), 55(1) and 55(2), [CGST Rules, January 2022](https://cbic-gst.gov.in/pdf/amended-01012022-CGST-Rules-2017-Part-A.pdf); [Circular 38](https://cbic-gst.gov.in/pdf/circularno-38-cgst.pdf) | Read (2022 text) |
| T49 | Inputs not back in time count as supplied to the job worker on the day they were sent out. The Commissioner may extend the year by up to one more | **Only a warning.** No invoice and no interest. The extension is not built | s.143(1) proviso, 143(3), [CGST Act, August 2021](https://cbic-gst.gov.in/pdf/CGST-Act-Updated-31082021.pdf) | Read (2021 text) |
| T50 | Form ITC-04 lists goods sent and received back, by the 25th after each half-year, or after the year when turnover is up to ₹5 crore | An Excel list with the columns of tables 4 and 5(A). The app does not remind of the date. Losses are given for the finished goods, not for the materials: is that right? | Rule 45(3), [CGST Rules, January 2022](https://cbic-gst.gov.in/pdf/amended-01012022-CGST-Rules-2017-Part-A.pdf); [form](https://cbic-gst.gov.in/pdf/01062021-CGST-Rules-2017-Part-B-Forms.pdf); [article, October 2026](https://taxguru.in/goods-and-service-tax/gst-itc-04-due-25-october-2026-job-work-filing-guide.html) | Read (2021 form); dates Secondary |
| T51 | Goods sent to a job worker in another state need an e-way bill whatever their value | A note on the form. The e-way bill is made on the portal | Rule 138(1), third proviso, [CGST Rules, January 2022](https://cbic-gst.gov.in/pdf/amended-01012022-CGST-Rules-2017-Part-A.pdf) | Read (2022 text) |
| T52 | Waste and scrap of the work may be supplied by a registered job worker, or else by the business that sent the goods | **Not built** as such. By-products that come back are taken into stock | s.143(5), [CGST Act, August 2021](https://cbic-gst.gov.in/pdf/CGST-Act-Updated-31082021.pdf) | Read (2021 text) |
| T53 | The business that sends the goods keeps the accounts of them | Challans, returns and use are kept for each line, and compared when a month is closed | s.143(2), [CGST Act, August 2021](https://cbic-gst.gov.in/pdf/CGST-Act-Updated-31082021.pdf) | Read (2021 text) |

## Returns

| # | Rule | How the system uses it | Source | Status |
|---|---|---|---|---|
| T23 | Sales figures filled into GSTR-3B from GSTR-1 cannot be edited (from Jul 2025; Table 3.2 from Nov 2025, though one source says April). Corrections go through GSTR-1A | 3B is built from the same data as GSTR-1; a late change is flagged for GSTR-1A | [Article](https://a2ztaxcorp.net/gstns-important-advisory-on-reporting-values-in-table-3-2-of-gstr-3b-2/) | Secondary |
| T24 | Keep records for 72 months from the due date of the annual return | Retention setting | [CGST s.36](https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/acts/2017_CGST_act/active/chapter8/section36_v1.00.html) | Excerpt |

## Purchases under reverse charge from someone without a GSTIN

| # | Rule | How the system uses it | Source | Status |
|---|---|---|---|---|
| T54 | The buyer makes the invoice for goods or services received | *Self-invoices*. Offered for each bill under reverse charge whose supplier has no GSTIN | s.31(3)(f), [CGST Act, August 2021](https://cbic-gst.gov.in/pdf/CGST-Act-Updated-31082021.pdf) | Read (2021 text) |
| T55 | It is made within 30 days from receiving the goods or services, since 1 Nov 2024 | `selfInvoice.withinDays`. Counted from the first receipt or the date of the bill, whichever is earlier. Late ones are shown, and can still be made | Rule 47A, [Notification 20/2024-Central Tax](https://gstcouncil.gov.in/sites/default/files/2024-10/ct-20-2024.pdf) | Read |
| T56 | When paying such a supplier, the buyer makes a payment voucher | The slip for the payment takes this name and shows the value, rate, GST and state. This also holds for registered suppliers under reverse charge. **Limit:** an advance before the bill gets a plain slip | s.31(3)(g), [CGST Act, August 2021](https://cbic-gst.gov.in/pdf/CGST-Act-Updated-31082021.pdf); Rule 52, [CGST Rules, 2022 text](https://cbic-gst.gov.in/pdf/amended-01012022-CGST-Rules-2017-Part-A.pdf) | Read (2021 and 2022 text) |
| T57 | What stands on the invoice | As on our sales, with the supplier's name and address, our GSTIN, "Yes" for reverse charge, and the section. One invoice for each bill. The rule also allows one a month in some cases, and that is not built | Rule 46, [CGST Rules, 2022 text](https://cbic-gst.gov.in/pdf/amended-01012022-CGST-Rules-2017-Part-A.pdf) | Read (2022 text) |
| T58 | From 1 Jan 2027 businesses above ₹5 crore need an e-invoice number for it (T28). An invoice without one does not count | The number and date from the portal are typed in on the self-invoice. From `selfInvoice.eInvoiceFrom` the screen asks for it. **Not built:** sending it to the portal | Notification 04/2026-Central Tax; [article](https://taxguru.in/goods-and-service-tax/gst-invoicing-rcm-invoices-1-january-2027.html), [Tally](https://tallysolutions.com/gst/e-invoicing-to-cover-reverse-charge-purchases-from-unregistered-suppliers/) | Secondary |

Ask the CA as well: does the state of supply on a self-invoice follow our address, as the program prints it? Does the time for the credit run from
the year of the self-invoice (Circular 211/5/2024, seen only in articles)? The program does not limit that credit by date.

## E-invoice and e-way bill

| # | Rule | How the system uses it | Source | Status |
|---|---|---|---|---|
| T25 | E-invoice applies at turnover above ₹5 crore (sources vary between "above" and "at or above") | Per-tenant setting | Notification 10/2023-Central Tax; [GST portal notice, Oct 2026](https://www.gst.gov.in/newsandupdates/read/678) | Excerpt |
| T26 | Turnover of ₹10 crore or more: report within 30 days of the invoice date (from 1 Apr 2025) | Per-tenant setting; early warnings | [IRP notice](https://einvoice6.gst.gov.in/content/revised-time-limit-for-e-invoice-reporting-for-businesses-with-aato-of-%E2%82%B910-crores-above/) | Excerpt |
| T27 | An IRN can be cancelled only within 24 hours, not while its e-way bill is active, and the number cannot be reused | Cancel button, then credit note | [IRP FAQ](https://einvoice1.gst.gov.in/Others/Faqs) | Excerpt |
| T28 | From 1 Jan 2027 e-invoices are also needed for reverse-charge purchases from unregistered suppliers and for imported services, for sellers under T25 | **Not built.** E-invoices are prepared for sales only | Notification 04/2026-Central Tax, 26 Oct 2026; [article, seen only as a search result](https://itrngst.com/guides/gst/rcm-e-invoicing-notification-04-2026-january-2027-guide/) | [Council, Oct 2026, item 18](https://gstcouncil.gov.in/sites/default/files/2026-10/press_release_0.pdf) Read; notification and date Secondary |
| T29 | E-way bill needed above ₹50,000 consignment value; states may set other limits within the state | Per-tenant setting | [CGST Rule 138](https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/rules/cgst_rules/active/chapter16/rule138_v1.00.html) | ₹50,000 Read (2022 text); state limits Secondary |
| T30 | Validity: one day per 200 km or part of it | Expiry reminder | Rule 138(10), same page | Read (2022 text) |
| T31 | Document must be at most 180 days old; extensions up to 360 days | Setting | [Article](https://cleartax.in/s/time-limit-for-e-way-bill-generation) | Secondary |
| T32 | Compulsory ship-to GSTIN and e-way bill closure were **put on hold** on 29 Jul 2026 | Field stored but optional | [Article on advisory 668](https://www.lookuptax.com/tax-changes/india/gstn-advisory-668-eway-einvoice-on-hold) | Secondary |
| T37 | From 1 Jan 2027 the e-way bill number has 14 digits instead of 12 | Stored as text of any length | [Article, seen only as a search result](https://gstsafar.com/revision-in-e-way-bill-numbering-format/) | Secondary |

## Other law that shapes the design

| # | Rule | How the system uses it | Source | Status |
|---|---|---|---|---|
| L1 | Companies must use accounting software with an audit trail that cannot be switched off (from 1 Apr 2023) | Audit has no off switch | Companies (Accounts) Rules, r.3(1); [Deloitte note](https://www2.deloitte.com/content/dam/Deloitte/in/Documents/risk/in-ra-mandatory-accounting-audit-trail-feature.pdf) | Secondary |
| L2 | Daily backup of company books on a server in India | Hosting region and backups | Same rules, r.3(5); [article](https://taxguru.in/company-law/audit-trail-compliance-rule-3-1-rule-11-practitioners-guide.html) | Secondary |
| L3 | TDS of 0.1% on goods bought from one seller above ₹50 lakh a year; now in s.393 of the Income-tax Act 2025. Whether the ₹10 crore buyer turnover test continues is unclear | Setting; posting rule P15 | [Income Tax Department](https://www.incometaxindia.gov.in/w/section-393-6) | Secondary |
| L4 | TCS on sale of goods ended on 1 Apr 2025 | Not built | [Comparison](https://taxguru.in/income-tax/comparative-analysis-old-vs-new-tds-tcs-framework-1961-vs-2025-act.html) | Secondary |
| L5 | Main DPDP duties (notice, consent, security, breach notice within 72 hours, retention) start around 13 May 2027 | Built before then; lawyer to confirm | [Khaitan note](https://www.khaitanco.com/sites/default/files/2025-11/ERGO%20-%20Digital%20Personal%20%20Data%20Protection%20Rules%20-%2015%20November%202025.pdf) | Secondary |
| L6 | A micro or small supplier is paid within 15 days of the goods, or the days agreed in writing, at most 45; else the expense counts for income tax only when paid | *Small suppliers*: people mark them; the last day for each unpaid bill. **A CA must confirm**, also what counts as the day the goods are accepted | MSMED Act s.15; Income-tax Act 1961 s.43B(h), and its section in the 2025 Act; [article](https://busy.in/accounting/section-43bh-msme-payment-rule-and-45-day-limit-explained/) | Secondary |
