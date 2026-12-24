# Architecture decisions

All are **Proposed** until Phase 0 is approved.

| ADR | Decision |
|---|---|
| [0001](0001-modular-monolith.md) | One modular monolith with enforced boundaries |
| [0002](0002-tenant-isolation.md) | Tenant isolation with row-level security |
| [0003](0003-money-and-rounding.md) | Decimal money and one rounding function |
| [0004](0004-document-numbering.md) | Gapless numbers from a locked counter |
| [0005](0005-posting-and-immutability.md) | Atomic posting and correction by reversal |
| [0006](0006-inventory-costing.md) | Company-wide weighted average in posting order |
| [0007](0007-audit-log.md) | Audit log written by database triggers |
| [0008](0008-identity-and-sessions.md) | Keycloak for login, roles in our database |
| [0009](0009-e-invoice-submission.md) | E-invoice sent after posting |
