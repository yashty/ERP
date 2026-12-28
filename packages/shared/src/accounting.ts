import { z } from 'zod';
import { isCalendarDate } from './dates.ts';
import { Money } from './money.ts';
import { PERMISSIONS, ROLE_CODES } from './permissions.ts';

/** Shapes for approvals, notifications and the general ledger. */

const id = z.uuid();
const rowVersion = z.number().int();
const timestamp = z.iso.datetime();
export const dateSchema = z.string().refine(isCalendarDate, 'Not a date');
export const optionalText = (max: number) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? null : v), z.string().trim().max(max).nullable());
/** Money as text, never negative, with at most 2 decimals. */
export const moneySchema = z
  .string()
  .trim()
  .regex(/^\d{1,13}(\.\d{1,2})?$/)
  .transform((v) => Money.of(v).toString());
export const positiveMoneySchema = moneySchema.refine((v) => /[1-9]/.test(v), 'Enter more than zero');
const balance = z.string();
const pageOf = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item), nextAfter: z.string().nullable() });
const after = z.string().regex(/^\d{1,9}$/).optional();

// Approvals ---------------------------------------------------------------------------

/** Every rule that can send a document to a second person. `null` means "always". */
export const APPROVAL_TRIGGERS = {
  payment_amount: '50000.00',
  journal_amount: '50000.00',
  supplier_bank: null,
  period_reopen: null,
  purchase_order: '100000.00',
  bill_variance: '500.00',
  stock_adjustment: '5000.00',
  credit_limit: null,
  /** In percent off the usual price. */
  discount: '10.00',
  credit_note: '10000.00',
  /** Nothing in the books shows that these goods were sold. */
  return_without_invoice: null,
} as const satisfies Record<string, string | null>;
export type ApprovalTrigger = keyof typeof APPROVAL_TRIGGERS;
export const approvalTriggerSchema = z.enum(
  Object.keys(APPROVAL_TRIGGERS) as [ApprovalTrigger, ...ApprovalTrigger[]],
);
export const APPROVAL_TYPES = [
  'receipt',
  'payment',
  'contra',
  'journal',
  'write_off',
  'supplier_bank',
  'period_reopen',
  'purchase_requisition',
  'purchase_order',
  'supplier_bill',
  'stock_adjustment',
  'stock_count',
  'sales_invoice',
  'delivery',
  'sales_note',
  'old_return',
  'set_off',
  'production_entry',
] as const;
export type ApprovalType = (typeof APPROVAL_TYPES)[number];
/** `no_right`: the person may prepare this document, but not post it. */
const reason = z.union([approvalTriggerSchema, z.literal('no_right')]);

export const approvalLimitSchema = z.object({
  trigger: approvalTriggerSchema,
  enabled: z.boolean(),
  threshold: z.string().nullable(),
  /** 0 until the company changes this rule for the first time. */
  rowVersion,
});
export type ApprovalLimit = z.infer<typeof approvalLimitSchema>;
export const updateApprovalLimitSchema = z.strictObject({
  trigger: approvalTriggerSchema,
  enabled: z.boolean(),
  threshold: moneySchema.nullable(),
  rowVersion,
});

export const roleSchema = z.strictObject({
  code: z.enum(ROLE_CODES),
  permissions: z.array(z.enum(PERMISSIONS)).max(PERMISSIONS.length),
  rowVersion,
});
export type Role = z.infer<typeof roleSchema>;

export const approvalSchema = z.object({
  id,
  type: z.enum(APPROVAL_TYPES),
  summary: z.object({
    amount: z.string().nullable(),
    date: z.string().nullable(),
    name: z.string().nullable(),
    text: z.string().nullable(),
  }),
  reasons: z.array(reason),
  status: z.enum(['waiting', 'approved', 'rejected', 'withdrawn']),
  requestedBy: z.string(),
  requestedAt: timestamp,
  decidedBy: z.string().nullable(),
  note: z.string().nullable(),
  /** What this person may do with it now. */
  canDecide: z.boolean(),
  canWithdraw: z.boolean(),
});
export type Approval = z.infer<typeof approvalSchema>;
export const approvalQuerySchema = z.object({ status: z.enum(['waiting', 'decided']).default('waiting') });
export const approvalDecisionSchema = z
  .strictObject({ decision: z.enum(['approve', 'reject', 'withdraw']), note: optionalText(500) })
  .refine((d) => d.decision !== 'reject' || d.note !== null, { path: ['note'], message: 'Say why' });

/** A document is either posted at once, or waits for a second person. */
export const postResultSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('posted'), id, number: z.string().nullable() }),
  z.object({ status: z.literal('waiting'), approvalId: id }),
]);
export type PostResult = z.infer<typeof postResultSchema>;

export const NOTIFICATION_TYPES = ['approval_requested', 'approval_approved', 'approval_rejected', 'export_ready', 'trial_ending', 'payment_late', 'account_read_only', 'order_request', 'pay_run_waiting', 'pay_run_approved', 'pay_run_rejected', 'supplier_quote', 'collection_waiting'] as const;
export const notificationSchema = z.object({
  id,
  type: z.enum(NOTIFICATION_TYPES),
  documentType: z.enum(APPROVAL_TYPES).nullable(),
  name: z.string().nullable(),
  amount: z.string().nullable(),
  createdAt: timestamp,
  read: z.boolean(),
});
export type Notification = z.infer<typeof notificationSchema>;
export const notificationListSchema = z.object({
  items: z.array(notificationSchema),
  unread: z.number().int(),
  /** Documents this person can approve now. */
  approvals: z.number().int(),
});

// Accounts ----------------------------------------------------------------------------

export const ACCOUNT_CATEGORIES = [
  'fixed_asset',
  'current_asset',
  'cash_bank',
  'current_liability',
  'loan',
  'capital',
  'sales',
  'other_income',
  'cost_of_sales',
  'direct_expense',
  'indirect_expense',
] as const;
export type AccountCategory = (typeof ACCOUNT_CATEGORIES)[number];
/** Categories that start again from zero each year. */
export const INCOME_CATEGORIES: readonly AccountCategory[] = ['sales', 'other_income'];
export const EXPENSE_CATEGORIES: readonly AccountCategory[] = ['cost_of_sales', 'direct_expense', 'indirect_expense'];

export const accountSchema = z.object({
  id,
  name: z.string(),
  category: z.enum(ACCOUNT_CATEGORIES),
  moneyKind: z.enum(['cash', 'bank']).nullable(),
  /** Kept by the system: nobody can post to it by hand. */
  isControl: z.boolean(),
  needsParty: z.boolean(),
  /** What the system uses it for, such as `receivables`. */
  role: z.string().nullable(),
  isActive: z.boolean(),
  /** Debit balance; negative when the account is in credit. */
  balance: balance.nullable(),
  rowVersion,
});
export type Account = z.infer<typeof accountSchema>;
const accountInput = {
  name: z.string().trim().min(2).max(100),
  category: z.enum(ACCOUNT_CATEGORIES),
  moneyKind: z.enum(['cash', 'bank']).nullable(),
};
const moneyKindFits = {
  check: (a: { category: string; moneyKind: string | null }) => (a.category === 'cash_bank') === (a.moneyKind !== null),
  options: { path: ['moneyKind'], message: 'Say whether this is cash or a bank account' },
};
export const createAccountSchema = z.strictObject(accountInput).refine(moneyKindFits.check, moneyKindFits.options);
export const updateAccountSchema = z
  .strictObject({ ...accountInput, isActive: z.boolean(), rowVersion })
  .refine(moneyKindFits.check, moneyKindFits.options);

// Journals ----------------------------------------------------------------------------

export const JOURNAL_SOURCES = [
  'journal',
  'opening',
  'receipt',
  'payment',
  'contra',
  'allocation',
  'write_off',
  'set_off',
  'gst_credit_back',
  'freight_charge',
  'year_close',
  'goods_receipt',
  'supplier_bill',
  'purchase_return',
  'supplier_credit',
  'stock_adjustment',
  'stock_transfer',
  'production',
  'delivery',
  'sales_invoice',
  'credit_note',
  'debit_note',
  'gst_2b',
  'gst_setoff',
  'tax_payment',
  'pay_run',
  'staff_payment',
] as const;
export type JournalSource = (typeof JOURNAL_SOURCES)[number];

const journalLineInput = z
  .strictObject({
    accountId: id,
    debit: moneySchema.default('0.00'),
    credit: moneySchema.default('0.00'),
    memo: optionalText(200).default(null),
  })
  .refine((l) => (l.debit === '0.00') !== (l.credit === '0.00'), { path: ['debit'], message: 'Fill one side' });
export const createJournalSchema = z
  .strictObject({
    date: dateSchema,
    narration: optionalText(500),
    lines: z.array(journalLineInput).min(2).max(200),
  })
  .refine((j) => sumOf(j.lines, 'debit').equals(sumOf(j.lines, 'credit')), {
    path: ['lines'],
    message: 'Both sides must be equal',
  });
export type JournalInput = z.infer<typeof createJournalSchema>;
export const sumOf = <K extends string>(rows: readonly Record<K, string>[], key: K): Money =>
  Money.sum(rows.map((row) => Money.of(row[key])));

export const journalSchema = z.object({
  id,
  number: z.string().nullable(),
  date: dateSchema,
  source: z.enum(JOURNAL_SOURCES),
  narration: z.string().nullable(),
  /** Set when this journal cancels another. */
  reverses: z.string().nullable(),
  reversedBy: z.string().nullable(),
  createdBy: z.string(),
  total: z.string(),
  lines: z.array(
    z.object({
      accountId: id,
      account: z.string(),
      partyId: id.nullable(),
      party: z.string().nullable(),
      debit: z.string(),
      credit: z.string(),
      memo: z.string().nullable(),
    }),
  ),
});
export type Journal = z.infer<typeof journalSchema>;
const range = { from: dateSchema, to: dateSchema };
const inOrder = {
  check: (q: { from: string; to: string }) => q.from <= q.to,
  options: { path: ['to'], message: 'The end is before the start' },
};
export const dateRangeSchema = z.object(range).refine(inOrder.check, inOrder.options);
export const journalQuerySchema = z.object({ ...range, after }).refine(inOrder.check, inOrder.options);
export const journalPageSchema = pageOf(journalSchema);
export const reverseSchema = z.strictObject({ date: dateSchema, reason: z.string().trim().min(3).max(300) });

export const ledgerQuerySchema = z
  .object({ ...range, accountId: id.optional(), partyId: id.optional(), after })
  .refine(inOrder.check, inOrder.options)
  .refine((q) => q.accountId ?? q.partyId, { path: ['accountId'], message: 'Choose an account' });
export const ledgerPageSchema = z.object({
  title: z.string(),
  opening: balance,
  closing: balance,
  items: z.array(
    z.object({
      journalId: id,
      date: dateSchema,
      number: z.string().nullable(),
      source: z.enum(JOURNAL_SOURCES),
      narration: z.string().nullable(),
      /** The accounts on the other side. */
      against: z.string(),
      debit: z.string(),
      credit: z.string(),
      balance,
    }),
  ),
  nextAfter: z.string().nullable(),
});
export type LedgerPage = z.infer<typeof ledgerPageSchema>;

export const trialBalanceSchema = z.object({
  rows: z.array(
    z.object({
      accountId: id,
      account: z.string(),
      category: z.enum(ACCOUNT_CATEGORIES),
      opening: balance,
      debit: z.string(),
      credit: z.string(),
      closing: balance,
    }),
  ),
  totalDebit: z.string(),
  totalCredit: z.string(),
});
export type TrialBalance = z.infer<typeof trialBalanceSchema>;

// Opening balances --------------------------------------------------------------------

const openingBill = z
  .strictObject({
    partyId: id,
    side: z.enum(['receivable', 'payable']),
    reference: z.string().trim().min(1).max(50),
    date: dateSchema,
    dueDate: dateSchema,
    amount: positiveMoneySchema,
  })
  .refine((b) => b.dueDate >= b.date, { path: ['dueDate'], message: 'Due before the bill date' });
export type OpeningBill = z.infer<typeof openingBill>;
export const openingBalancesSchema = z
  .strictObject({
    lines: z.array(journalLineInput).max(200),
    bills: z.array(openingBill).max(200),
    /** Whose GST the GST balances are. Empty: the main GSTIN. */
    gstRegistrationId: id.nullable().default(null),
  })
  .refine((o) => o.lines.length + o.bills.length > 0, { path: ['lines'], message: 'Nothing to save' });
export type OpeningBalances = z.infer<typeof openingBalancesSchema>;
export const openingStatusSchema = z.object({
  booksFrom: dateSchema,
  /** True until the first entry, after which the start date is fixed. */
  canMoveStart: z.boolean(),
  difference: balance,
  rowVersion,
});
export type OpeningStatus = z.infer<typeof openingStatusSchema>;
export const booksFromSchema = z.strictObject({
  booksFrom: dateSchema.refine((d) => d.endsWith('-01'), 'Use the first day of a month'),
  rowVersion,
});

// Money in and out --------------------------------------------------------------------

export const VOUCHER_KINDS = ['receipt', 'payment', 'contra'] as const;
export type VoucherKind = (typeof VOUCHER_KINDS)[number];
export const PAYMENT_MODES = ['cash', 'bank_transfer', 'upi', 'cheque', 'card'] as const;
export const settlementsSchema = z
  .array(z.strictObject({ openItemId: id, amount: positiveMoneySchema }))
  .max(200)
  .refine((s) => new Set(s.map((x) => x.openItemId)).size === s.length, 'Each bill can appear once');
export const createVoucherSchema = z
  .strictObject({
    kind: z.enum(VOUCHER_KINDS),
    date: dateSchema,
    /** The cash or bank account the money goes into (receipt) or leaves. */
    moneyAccountId: id,
    /** One of these: who paid or was paid, or which account it was for. */
    partyId: id.nullable(),
    accountId: id.nullable(),
    mode: z.enum(PAYMENT_MODES),
    reference: optionalText(100),
    amount: positiveMoneySchema,
    discount: moneySchema.default('0.00'),
    /** Income tax the customer held back. Receipts only. */
    tds: moneySchema.default('0.00'),
    settlements: settlementsSchema.default([]),
    narration: optionalText(500),
    /** Match this bank statement line at the same time. */
    statementLineId: id.nullable().default(null),
    /** The post-dated cheque that this is. */
    chequeId: id.nullable().default(null),
  })
  .refine((v) => (v.partyId === null) !== (v.accountId === null), { path: ['partyId'], message: 'Choose one' })
  .refine((v) => v.kind !== 'contra' || v.accountId !== null, { path: ['accountId'], message: 'Choose an account' })
  .refine((v) => v.accountId !== v.moneyAccountId, { path: ['accountId'], message: 'Choose another account' })
  .refine((v) => v.partyId !== null || (v.settlements.length === 0 && v.discount === '0.00' && v.tds === '0.00'), {
    path: ['settlements'],
    message: 'Only for a customer or supplier',
  })
  .refine((v) => v.tds === '0.00' || v.kind === 'receipt', { path: ['tds'], message: 'Only on receipts' });
export type VoucherInput = z.infer<typeof createVoucherSchema>;
export const voucherSchema = z.object({
  id,
  journalId: id,
  kind: z.enum(VOUCHER_KINDS),
  number: z.string().nullable(),
  date: dateSchema,
  moneyAccount: z.string(),
  /** The party or account on the other side. */
  name: z.string(),
  partyId: id.nullable(),
  phone: z.string().nullable(),
  mode: z.enum(PAYMENT_MODES),
  reference: z.string().nullable(),
  amount: z.string(),
  discount: z.string(),
  tds: z.string(),
  narration: z.string().nullable(),
  cancelled: z.boolean(),
  settled: z.array(z.object({ reference: z.string().nullable(), amount: z.string() })),
});
export type Voucher = z.infer<typeof voucherSchema>;
export const voucherQuerySchema = z.object({ kind: z.enum(VOUCHER_KINDS), q: z.string().trim().max(100).default(''), after });
export const voucherPageSchema = pageOf(voucherSchema);

export const OPEN_ITEM_SIDES = ['receivable', 'payable', 'customer_advance', 'supplier_advance'] as const;
export type OpenItemSide = (typeof OPEN_ITEM_SIDES)[number];
export const openItemSchema = z.object({
  id,
  side: z.enum(OPEN_ITEM_SIDES),
  reference: z.string().nullable(),
  date: dateSchema,
  dueDate: dateSchema,
  amount: z.string(),
  outstanding: z.string(),
});
export type OpenItem = z.infer<typeof openItemSchema>;
export const allocateAdvanceSchema = z.strictObject({
  date: dateSchema,
  advanceId: id,
  settlements: settlementsSchema.refine((s) => s.length > 0, 'Choose a bill'),
});
export const writeOffSchema = z.strictObject({
  date: dateSchema,
  partyId: id,
  settlements: settlementsSchema.refine((s) => s.length > 0, 'Choose a bill'),
  reason: z.string().trim().min(3).max(300),
});

/** What a party owes us against what we owe them. No money moves. */
export const setOffSchema = z
  .strictObject({
    date: dateSchema,
    partyId: id,
    theyOwe: settlementsSchema.refine((s) => s.length > 0, 'Choose a bill'),
    weOwe: settlementsSchema.refine((s) => s.length > 0, 'Choose a bill'),
    reason: optionalText(300),
  })
  .refine((s) => sumOf(s.theyOwe, 'amount').equals(sumOf(s.weOwe, 'amount')), { path: ['weOwe'], message: 'Both sides must be equal' });

export const duesQuerySchema = z.object({ side: z.enum(['receivable', 'payable']) });
export const duesSchema = z.object({
  rows: z.array(
    z.object({
      partyId: id,
      name: z.string(),
      phone: z.string().nullable(),
      notDue: z.string(),
      days30: z.string(),
      days60: z.string(),
      days90: z.string(),
      older: z.string(),
      total: z.string(),
      advance: z.string(),
    }),
  ),
});
export type Dues = z.infer<typeof duesSchema>;

export const supplierBankInputSchema = z.strictObject({
  holderName: z.string().trim().min(2).max(100),
  ifsc: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/),
  accountNumber: z.string().trim().regex(/^\d{6,18}$/),
});
export const supplierBankSchema = z
  .object({
    holderName: z.string(),
    ifsc: z.string(),
    last4: z.string(),
    /** Only for people who make payments. */
    accountNumber: z.string().nullable(),
  })
  .nullable();
export type SupplierBank = z.infer<typeof supplierBankSchema>;

// Bank reconciliation -----------------------------------------------------------------

export const statementUploadSchema = z.object({ accountId: id, fileName: z.string().trim().min(1).max(200) });
export const statementResultSchema = z.object({
  added: z.number().int(),
  alreadyThere: z.number().int(),
  matched: z.number().int(),
});
const bankEntry = z.object({ id, date: dateSchema, text: z.string(), reference: z.string().nullable(), amount: z.string() });
export const reconciliationSchema = z.object({
  bookBalance: balance,
  /** What the bank should show: the book balance without entries the bank has not seen. */
  expectedBankBalance: balance,
  lastStatementDate: dateSchema.nullable(),
  statementLines: z.array(bankEntry),
  bookLines: z.array(bankEntry),
  matched: z.array(z.object({ statement: bankEntry, bookIds: z.array(id) })),
});
export type Reconciliation = z.infer<typeof reconciliationSchema>;
export const bankMatchSchema = z.strictObject({
  statementLineId: id,
  journalLineIds: z.array(id).min(1).max(50),
});

// Periods -----------------------------------------------------------------------------

export const PERIOD_STATUSES = ['open', 'soft_closed', 'closed'] as const;
export const PERIOD_CHECKS = [
  'earlier_open',
  'opening_difference',
  'approvals_waiting',
  'bank_unmatched',
  'records_differ',
] as const;
export const periodSchema = z.object({
  id,
  startsOn: dateSchema,
  endsOn: dateSchema,
  status: z.enum(PERIOD_STATUSES),
  rowVersion,
});
export type Period = z.infer<typeof periodSchema>;
export const financialYearSchema = z.object({
  year: z.number().int(),
  label: z.string(),
  /** Income and expenses have been moved to retained earnings. */
  closed: z.boolean(),
  periods: z.array(periodSchema),
});
export type FinancialYear = z.infer<typeof financialYearSchema>;
export const changePeriodSchema = z.strictObject({
  status: z.enum(PERIOD_STATUSES),
  reason: optionalText(300),
  rowVersion,
});
export const periodChecklistSchema = z.array(
  z.object({ check: z.enum(PERIOD_CHECKS), ok: z.boolean(), blocking: z.boolean(), count: z.number().int() }),
);
export type PeriodChecklist = z.infer<typeof periodChecklistSchema>;
