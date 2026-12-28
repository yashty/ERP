# Payroll rules and sources

For the CA and for developers. Checked on 24 and 25 December 2026. **None of this is confirmed yet.** The program contains no rate: without a
rate file that a CA has signed, it refuses to work out a salary. The status words are those of [tax rules](tax-rules.md):

- **Read**: the official document was read.
- **Secondary**: only articles were seen.
- **Unchecked**: no source found, or from general knowledge.

## How the rates get in

```bash
npm run payroll:load -- path/to/payroll-rules.json
```

Our staff can also add them in the staff console, under *Tax and payroll rules* ([ADR 43](adr/0043-rules-in-the-console.md)).

The [test file](../apps/api/test/fixtures/fictional-payroll-rules.json) shows the layout. Its values are made up, and production refuses
it. **No real file exists yet.** A change of law is a new file with a new code and the first day of the month it starts.
If a rate changes inside a month, as the PF limit did on 17 September 2026, the CA decides which month it starts in.

| Entry | What to decide | Rules below |
|---|---|---|
| `otherPayLimit` | Share of all pay that may be allowances before the rest counts as wages | P1 |
| `deductionLimit` | Share of the wages that may be taken off | P4 |
| `pf` | Shares, pension part, wage limit, insurance, administration charge and its minimum | P5 to P9 |
| `esi` | Shares, wage limit, first months of the contribution periods | P10 to P12 |
| `professionalTax` | For each state: none, a table by month and gender, or typed by hand | P14 |
| `gratuity` | Days for each year, divisor, years needed, highest amount | P15 |

## Rules

| # | What the program does | Status | Source |
|---|---|---|---|
| P1 | Wages are basic pay and dearness allowance. If everything else is above 50% of all pay, the part above it is added to the wages. Tested each month, for PF, ESI and gratuity alike | Read | [Labour Ministry FAQ][faq], 2, 6, 9, 18, 19, 24 |
| P2 | Commission, overtime and bonus count among "everything else". Gratuity, pay for leave left and expenses paid back count nowhere | Read | [FAQ][faq], 7, 8, 14 to 16, 19 |
| P3 | The employer's own PF and ESI shares are left out of the 50% test | Unchecked: the FAQ is not clear | – |
| P4 | At most 50% of the wages may be taken off in a month, PF, ESI, tax and advances included. The program shrinks the advance; for the rest it warns | Read | [FAQ][faq], 33 to 37. The text of Rule 13 was not found |
| P5 | PF is 12% from the person and 12% from the company | Read | [Press release of 16 September 2026][pib] |
| P6 | PF wage limit ₹25,000 from 17 September 2026. Paying on all wages is a choice for each person | Read | [Press release][pib] |
| P7 | 8.33% of wages up to the limit goes to the pension fund, out of the company's share | Secondary | [TaxGuru][eps]; [two notifications][two] |
| P8 | Insurance 0.50% up to the limit, administration 0.50%, paid by the company | Secondary | [TaxGuru][eps] |
| P9 | At least ₹500 a month for administration (₹75 without a contributing member: not built) | Secondary, not official | [incorpx][incorpx] |
| P10 | ESI is 0.75% from the person and 3.25% from the company, each rounded up to a whole rupee | Secondary | [TaxGuru][esi] |
| P11 | ESI covers wages up to ₹21,000. This is decided on joining, on 1 April and on 1 October, and then stays for the period | Read for the limit and the period, secondary for the dates | [FAQ][faq]; [TaxGuru][esi] |
| P12 | Limit of ₹25,000 for people with a disability: choose "Always covered" by hand | Secondary | [TaxGuru][esi] |
| P13 | Pay of an earlier month added now carries ESI. The article says arrears carry none | **Open** | [TaxGuru][esi] |
| P14 | Professional tax follows the state of the person's warehouse. States with a half-yearly tax are typed by hand | Secondary | [West Bengal from October 2026][wb]; [older tables][pt] |
| P15 | Gratuity: 15 days of the last wages for each year, a part above six months counts as a year, after five years, at most ₹20 lakh. Shown only; a person adds it | Read | [FAQ][faq], 70 to 73, 98, 99, 108, 129 |
| P16 | A month has 26 days for gratuity | Unchecked: not in the FAQ | – |
| P17 | PF amounts are rounded to the nearest rupee, wages first | Unchecked | – |
| P18 | Salary for part of a month: calendar days | Unchecked: a choice of the program | – |

## Files and papers

| What | Based on | Status |
|---|---|---|
| PF text file: a line for each member, eleven values, `#~#` between them | [TaxGuru][eps] | Secondary. Never uploaded to the real portal. Half days without pay are not counted |
| ESI sheet: six columns | [payrolltool][ptool], [laabam][laabam] | Secondary. The codes for "no working days" were not confirmed, so the column stays empty |
| Bank file: name, account, IFSC, amount, remark | none | Banks differ |
| Payslip | Rule 52 asks for Form V on or before payment ([FAQ][faq]) | **The text of Form V was not found.** The CA should compare our payslip with it |

## What the person paying has to know

The program does not remind anyone of these dates yet.

- Wages are due before the end of the 7th of the next month; for someone who leaves, within two working days ([FAQ][faq], 68).
- PF by the 15th, ESI within 15 days after the month (secondary).
- PF is compulsory from 20 people, ESI from 10. The company switches them on itself.
- Wage registers are kept five years ([FAQ][faq]).

## Not covered

Working out income tax, bonus, overtime rates, minimum wages, labour welfare fund, maternity benefit, staff on contract, and filing any return.

## Questions for the CA

1. The rate file: please check every value and sign it.
2. P3, P9, P13, P16, P17 and P18 above.
3. Is the pension part taken on ₹25,000, or still on ₹15,000 for some members?
4. Does overtime carry ESI?
5. Is it right that a deduction the company keeps for itself makes the salary expense smaller?
6. A sheet for twelve months and 50 people, worked out by hand, to compare with to the paisa.

[faq]: https://www.labour.gov.in/static/uploads/2026/11/da640b1558a315e81e22ce5ac12f463f.pdf
[pib]: https://www.labour.gov.in/static/uploads/2026/09/4f607a88c5342aeb980c6b999997caab.pdf
[eps]: https://taxguru.in/corporate-law/eps-contribution-splits-pf-wage-ceiling-rose-rs-25-000.html
[two]: https://taxguru.in/company-law/epf-wage-ceiling-rs-25-000-eps-rs-15-000-understanding-notifications.html
[esi]: https://taxguru.in/corporate-law/esi-contribution-salary-exceeds-rs-21-000-social-security-code.html
[wb]: https://taxguru.in/goods-and-service-tax/west-bengal-professional-tax-salary-slabs-rs-2-500-annual-levy.html
[pt]: https://taxguru.in/goods-and-service-tax/professional-tax.html
[incorpx]: https://www.incorpx.io/blog/epf-contribution-rates
[ptool]: https://www.payrolltool.in/blog/esic-mc-file-upload-template-reason-codes
[laabam]: https://www.laabam.one/in/en/resources/compliance/india-payroll-compliance/esi-return-filing-guide
