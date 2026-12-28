# 0043. Tax and payroll rules in the staff console

**Status:** Accepted

GST and payroll rules are data with a first day ([0015](0015-sales-and-tax.md), [0033](0033-payroll.md)). They could be
loaded only from a file on the command line. Now our staff can also add them under *Tax and payroll rules* in the console.

- Start from an earlier set, or an empty form. Name, date and confirmation are never copied.
- *Check* uses the same rules as the command line and shows what differs from the set before. *Add* needs a tick.
- **A set is never changed or removed**, because documents point to it by its code. A mistake is put right by a set with a
  later first day. A mistake in a set whose day has not come cannot be taken back either.
- The addition is written to *What staff did*. Made-up sets are refused in production.
- The console's database role may now read and add these two tables, nothing more. It still sees nothing of a company's
  business.
- Lists, such as tax slabs and the order of set-off, are typed as JSON. Boxes for them are not built.
- A new **kind** of rule still needs code. Plans stay a file.

## Risk

Whoever gets into the console can change what every company is taxed from a later day on. Keep it off the public
internet ([0018](0018-staff-and-support.md)). **One person can add a set alone**; approval by a second person is not built.
