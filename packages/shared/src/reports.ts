import { z } from 'zod';
import { ACCOUNT_CATEGORIES, dateSchema } from './accounting.ts';

const id = z.uuid();
const money = z.string();

// Profit and loss, and balance sheet ----------------------------------------------------------

const statementGroup = z.object({
  category: z.enum(ACCOUNT_CATEGORIES),
  rows: z.array(z.object({ accountId: id, account: z.string(), amount: money, previous: money })),
  total: money,
  previous: money,
});
const compared = z.object({ amount: money, previous: money });
export type StatementGroup = z.infer<typeof statementGroup>;

/** Income is positive in income groups, expenses are positive in expense groups. */
export const profitAndLossSchema = z.object({
  /** The same dates one year before. */
  previousFrom: dateSchema,
  previousTo: dateSchema,
  groups: z.array(statementGroup),
  grossProfit: compared,
  netProfit: compared,
});
export type ProfitAndLoss = z.infer<typeof profitAndLossSchema>;

export const balanceSheetQuerySchema = z.object({ asOf: dateSchema });
export const balanceSheetSchema = z.object({
  previousAsOf: dateSchema,
  assets: z.array(statementGroup),
  liabilities: z.array(statementGroup),
  /** Profit since April that the year close has not yet moved to retained earnings. */
  profit: compared,
  totalAssets: compared,
  totalLiabilities: compared,
});
export type BalanceSheet = z.infer<typeof balanceSheetSchema>;

// Report library --------------------------------------------------------------------------------

export const REPORTS = [
  'sales_register',
  'sales_by_customer',
  'sales_by_item',
  'sales_by_month',
  'sales_by_salesperson',
  'sales_by_route',
  'purchase_register',
  'purchases_by_supplier',
  'purchases_by_item',
  'money_register',
  'stock_value',
  'stock_summary',
  'slow_items',
  'late_from_suppliers',
  'late_to_customers',
] as const;
export type ReportKey = (typeof REPORTS)[number];

export const REPORT_COLUMNS = [
  'date', 'month', 'number', 'supplierNumber', 'party', 'gstin', 'item', 'unit', 'mode', 'reference', 'invoices',
  'quantity', 'taxable', 'gst', 'total', 'cost', 'profit', 'margin', 'rate', 'value', 'received', 'paid',
  'salesperson', 'route', 'customers', 'collected', 'commission', 'opening', 'in', 'out', 'closing', 'lastSold', 'days',
  'expected', 'daysLate',
] as const;
export type ReportColumn = (typeof REPORT_COLUMNS)[number];
export const COLUMN_KINDS = ['text', 'date', 'month', 'money', 'quantity', 'count', 'percent'] as const;

export const reportListSchema = z.array(
  z.object({
    key: z.enum(REPORTS),
    /** What to choose first: a range of dates, one day, or nothing. */
    dates: z.enum(['range', 'day', 'none']),
  }),
);
export type ReportList = z.infer<typeof reportListSchema>;

export const reportQuerySchema = z
  .object({ from: dateSchema.optional(), to: dateSchema.optional(), q: z.string().trim().max(100).default('') })
  .refine((q) => !q.from || !q.to || q.from <= q.to, { path: ['to'], message: 'The end is before the start' });

export const reportResultSchema = z.object({
  columns: z.array(z.object({ key: z.enum(REPORT_COLUMNS), kind: z.enum(COLUMN_KINDS) })),
  rows: z.array(
    z.object({
      cells: z.array(z.string().nullable()),
      /** The document behind the row. */
      open: z.object({ page: z.string(), id }).nullable(),
    }),
  ),
  /** One per column, over every row and not only the ones shown. */
  totals: z.array(z.string().nullable()),
  /** How many rows there are in all. */
  count: z.number().int(),
});
export type ReportResult = z.infer<typeof reportResultSchema>;

// Home and first steps ---------------------------------------------------------------------------

export const SETUP_STEPS = ['company', 'items', 'customers', 'opening', 'stock', 'rates', 'team', 'invoice'] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];
export const setupSchema = z.object({
  /** The person chose to stop seeing the steps. */
  hidden: z.boolean(),
  steps: z.array(z.object({ key: z.enum(SETUP_STEPS), done: z.boolean() })),
});
export type Setup = z.infer<typeof setupSchema>;
export const hideSetupSchema = z.strictObject({ hidden: z.boolean() });

/** Each part is null for people who may not see it. */
export const homeSchema = z.object({
  sales: z.object({ today: money, month: money, lastMonth: money }).nullable(),
  receivable: z.object({ total: money, overdue: money }).nullable(),
  payable: z.object({ total: money, dueSoon: money }).nullable(),
  money: z.object({ cash: money, bank: money }).nullable(),
  lowStock: z.number().int().nullable(),
  approvals: z.number().int(),
  failedEDocuments: z.number().int().nullable(),
  /** Received, and their date has come. */
  chequesToDeposit: z.number().int().nullable(),
  /** Ours that a supplier can present within a week. */
  chequesFalling: z.number().int().nullable(),
  /** Goods with job workers whose last day is near or over. */
  jobWorkFalling: z.number().int().nullable(),
  /** Purchases under reverse charge that still need our own invoice. */
  selfInvoicesDue: z.number().int().nullable(),
  selfInvoiceNumbers: z.number().int().nullable(),
  /** Bills of micro and small suppliers that are late, or due within a week. */
  smallSuppliersFalling: z.number().int().nullable(),
  setup: setupSchema.nullable(),
});
export type Home = z.infer<typeof homeSchema>;

// Exports ------------------------------------------------------------------------------------------

export const EXPORT_KINDS = ['tally', 'full'] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];
/** A finished file is deleted after this many days. */
export const EXPORT_DAYS = 7;
export const createExportSchema = z.discriminatedUnion('kind', [
  /** One financial year, named by the year it starts in. */
  z.strictObject({ kind: z.literal('tally'), year: z.number().int().min(2000).max(2100) }),
  z.strictObject({ kind: z.literal('full') }),
]);
export const exportJobSchema = z.object({
  id,
  kind: z.enum(EXPORT_KINDS),
  year: z.number().int().nullable(),
  status: z.enum(['working', 'ready', 'failed', 'expired']),
  size: z.number().int().nullable(),
  createdAt: z.iso.datetime(),
  createdBy: z.string(),
  expiresAt: z.iso.datetime().nullable(),
});
export type ExportJob = z.infer<typeof exportJobSchema>;
