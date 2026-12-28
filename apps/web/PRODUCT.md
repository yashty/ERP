# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Owners and staff of Indian distributors and wholesale traders, who bill, buy, keep stock and do accounts and GST through the working day. Accountants and CAs are also central users. Both desktop and phone matter: most screens are designed for a desktop, phones carry a real share of the work, and every screen must stay usable on one. English or Hindi.

## Product Purpose

One system for purchase, sales, stock, accounts and GST, so a trading company can run its daily work and its books in one place.

## Operating Context

- Many companies on one installation; a person can move between companies.
- Keyboard entry for frequent work. Target: a sales invoice for a known customer and three items in under 60 seconds, keys only.
- Lists export to Excel; data can also be exported to Tally.
- Connections can drop, so drafts save themselves.

## Capabilities and Constraints

- Not yet ready for real invoices: GST rates and rules need a CA's confirmation, and e-invoices go to a test provider only (see the root README).
- English and Hindi on every string; CI fails when one is missing.
- Plain business words: "Goods received", not "GRN posting"; "Dues", not "AR open items".

## Evidence on Hand

- Screen list and rules for every screen: `docs/design/05-screens.md`.
- Pilot plan: `docs/pilot.md`. No pilot has run, so there are no testimonials or usage figures to quote.

## Product Principles

When these pull against each other, none is dropped: all three were confirmed as mattering most.

1. Daily entry is fast, above all by keyboard.
2. New staff can use it without training.
3. Costly mistakes in GST, stock and accounts are prevented before posting.

## Accessibility & Inclusion

WCAG 2.2 AA. Status is never shown by colour alone.
