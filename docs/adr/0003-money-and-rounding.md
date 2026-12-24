# 0003. Decimal money and one rounding function

**Status:** Proposed

**Decision.** Money is `NUMERIC(18,2)` in the database and a `Money` type wrapping
`decimal.js` in code. The API sends money as strings. Rounding is half away from
zero, in one shared function; the rules are in
[posting rules](../design/03-posting-rules.md#rounding-one-shared-function).

**Alternative.** Integer paise is just as exact, but unit prices and average costs
need more than two decimals, so two number systems would be in use. Accountants and
report queries also read decimals more easily.

**Consequences.** Lint and CI ban `number` for money and `float` columns. Property
tests check that split amounts add up to the original.
