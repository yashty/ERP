# 33. Payroll

Status: accepted. The rates, the posting rules Y1 to Y4 and the [payroll rules](../payroll-rules.md) still need a chartered accountant.
Without a rate file no salary can be worked out.

## Context

Distributors pay 5 to 50 people a month, often in a spreadsheet. The amounts follow from attendance, and PF, ESI, professional
tax and income tax have to be taken off and paid to offices. Pay is private, and paying is where money can go astray.

## Decision

- **Rates are data.** `payroll_rule_set` holds dated sets for all companies, loaded with `npm run payroll:load`. A set starts on the first
  of a month, because one payslip has one set. Each pay run stores the code of its set. A change never touches old payslips.
- **One pure function** (`workOutPay` in `packages/shared`) works out one person's month, so it is tested without a database.
- **A draft is worked out again each time it is opened.** Sending it writes the payslips, with name, bank account and
  every line as they are then. From there on attendance and salary of that month are closed. This is done by triggers, not only in the program.
- **A second person approves, always.** There is no setting for it. The database checks that sender and approver differ. A company
  with one owner needs to give someone else the right. The screen says so before anything is sent.
- **One journal, totals only.** The accounts, the ledger, exports to Tally and the audit log never show what one person earns.
- **The audit log names what changed, not the value.** `write_private_audit_event` keeps a short list of plain columns, and lists the names of the
  others that changed. So a changed bank account is visible, but not its number.
- **Pay leaves only with the right to see it.** The full copy of a company leaves the payroll tables out unless the person who asks has
  `payroll.view`. The file remembers this, and downloading it needs the same right. Search does not look at employees. Support staff see none of it.
- **Bank account and PAN are encrypted**, and shown with their last digits. Aadhaar has no field.
- **A leaver has a pay run of their own.** The page shows gratuity, leave left and advances. What of that is paid is decided by a person, who
  adds it as extra pay.
- **An advance is taken back by instalment**, never above the share of the wages that the law allows. What does not fit waits for the next month.
- **Payslips are paid once.** A payment holds a list of payslips, and the database compares its amount with them.
- **After payment nothing is reopened.** A mistake becomes a line in the next month (`back_pay` or a deduction).
- **Locks:** pay run, employees sorted by id, number series.

## Consequences

- Salaries are spread over calendar days. Other ways, such as 26 days, are not built.
- A salary starts on the first of a month. For a raise in the middle, add the difference as extra pay.
- **Not built:** filing returns, working out income tax, minimum wages, bonus and overtime rates, half-yearly professional tax (type it),
  Form 16, labour welfare fund, attendance machines, staff on contract, and an app for staff.
- Commission below zero, after returns, is left out. A person has to decide about it.
- The account is called "Salaries from pay runs", because the standard chart already has "Salaries" for salaries entered by hand.
