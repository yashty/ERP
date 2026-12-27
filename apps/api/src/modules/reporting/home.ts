import type { Home, Setup } from '@erp/shared';
import { todayInIndia } from '@erp/shared';
import { listApprovals } from '../../kernel/approvals.ts';
import { addDays, type Ctx } from '../../kernel/context.ts';
import { openCheques } from '../accounting/index.ts';
import { getCompanyDetails } from '../masters/index.ts';
import { billsWithoutSelfInvoice, reorderList, selfInvoiceNumbersDue, smallSuppliersFalling } from '../procurement/index.ts';
import { jobWorkFalling } from '../production/index.ts';

/** What needs attention today. Each person sees the parts their role allows. */
export async function home(ctx: Ctx): Promise<Home> {
  const { permissions, tx, tenantId } = ctx;
  const today = todayInIndia();
  const waiting = await listApprovals(ctx, { status: 'waiting' });
  return {
    sales: permissions.has('invoices.view') ? await salesTotals(ctx, today) : null,
    receivable: permissions.has('receipts.view') ? await receivable(ctx) : null,
    payable: permissions.has('payments.view') ? await payable(ctx, today) : null,
    money: permissions.has('accounts.view') ? await moneyInHand(ctx) : null,
    lowStock: permissions.has('purchase_orders.view') ? (await reorderList(ctx)).length : null,
    approvals: waiting.filter((approval) => approval.canDecide).length,
    failedEDocuments: permissions.has('gst.view') ? await tx.eDocument.count({ where: { tenantId, status: 'refused' } }) : null,
    chequesToDeposit: permissions.has('receipts.view') ? (await openCheques(ctx, 'received', { by: today })).dueCount : null,
    chequesFalling: permissions.has('payments.view') ? (await openCheques(ctx, 'issued', { by: addDays(today, 7) })).dueCount : null,
    jobWorkFalling: permissions.has('production.view') ? await jobWorkFalling(ctx) : null,
    selfInvoicesDue: permissions.has('bills.view') ? (await billsWithoutSelfInvoice(ctx)).length : null,
    selfInvoiceNumbers: permissions.has('bills.view') ? await selfInvoiceNumbersDue(ctx) : null,
    smallSuppliersFalling: permissions.has('payments.view') ? await smallSuppliersFalling(ctx) : null,
    setup: permissions.has('company.manage') ? await setup(ctx) : null,
  };
}

/** With GST, less credit notes. */
async function salesTotals({ tx, tenantId }: Ctx, today: string) {
  const month = `${today.slice(0, 8)}01`;
  const lastMonth = `${addDays(month, -1).slice(0, 8)}01`;
  const [row] = await tx.$queryRaw<NonNullable<Home['sales']>[]>`
    WITH d AS (
      SELECT invoice_date AS date, total FROM sales_invoice
      WHERE tenant_id = ${tenantId}::uuid AND NOT is_cancelled AND invoice_date BETWEEN ${lastMonth}::date AND ${today}::date
      UNION ALL SELECT note_date, CASE kind WHEN 'credit' THEN -total ELSE total END FROM sales_note
      WHERE tenant_id = ${tenantId}::uuid AND NOT is_cancelled AND note_date BETWEEN ${lastMonth}::date AND ${today}::date)
    SELECT coalesce(sum(total) FILTER (WHERE date = ${today}::date), 0)::numeric(18,2)::text AS today,
      coalesce(sum(total) FILTER (WHERE date >= ${month}::date), 0)::numeric(18,2)::text AS month,
      coalesce(sum(total) FILTER (WHERE date < ${month}::date), 0)::numeric(18,2)::text AS "lastMonth" FROM d`;
  return row ?? { today: '0.00', month: '0.00', lastMonth: '0.00' };
}

async function receivable({ tx, tenantId }: Ctx) {
  const { total, late } = await openTotals({ tx, tenantId }, 'receivable', todayInIndia());
  return { total, overdue: late };
}
/** Due within a week, or late already. */
async function payable({ tx, tenantId }: Ctx, today: string) {
  const { total, late } = await openTotals({ tx, tenantId }, 'payable', addDays(today, 8));
  return { total, dueSoon: late };
}
async function openTotals({ tx, tenantId }: Pick<Ctx, 'tx' | 'tenantId'>, side: 'receivable' | 'payable', before: string) {
  const [row] = await tx.$queryRaw<{ total: string; late: string }[]>`
    SELECT coalesce(sum(due), 0)::numeric(18,2)::text AS total,
      coalesce(sum(due) FILTER (WHERE due_date < ${before}::date), 0)::numeric(18,2)::text AS late
    FROM (SELECT o.due_date, o.amount - coalesce((SELECT sum(s.amount) FROM settlement s
        WHERE s.tenant_id = o.tenant_id AND s.open_item_id = o.id), 0) AS due
      FROM open_item o WHERE o.tenant_id = ${tenantId}::uuid AND o.side = ${side}) d`;
  return row ?? { total: '0.00', late: '0.00' };
}

async function moneyInHand({ tx, tenantId }: Ctx) {
  const [row] = await tx.$queryRaw<{ cash: string; bank: string }[]>`
    SELECT coalesce(sum(l.debit - l.credit) FILTER (WHERE a.money_kind = 'cash'), 0)::numeric(18,2)::text AS cash,
      coalesce(sum(l.debit - l.credit) FILTER (WHERE a.money_kind = 'bank'), 0)::numeric(18,2)::text AS bank
    FROM account a JOIN journal_line l ON l.tenant_id = a.tenant_id AND l.account_id = a.id
    WHERE a.tenant_id = ${tenantId}::uuid AND a.money_kind IS NOT NULL`;
  return row ?? { cash: '0.00', bank: '0.00' };
}

/** The first steps of a new company. Each is done when the data is there, however it got there. */
export async function setup(ctx: Ctx): Promise<Setup> {
  const { tx, tenantId } = ctx;
  const company = await getCompanyDetails(tx, tenantId);
  const profile = await tx.companyProfile.findFirstOrThrow({ where: { tenantId } });
  const [has] = await tx.$queryRaw<Record<'items' | 'customers' | 'opening' | 'stock' | 'rates' | 'team' | 'invoice', boolean>[]>`
    SELECT EXISTS (SELECT 1 FROM item WHERE tenant_id = ${tenantId}::uuid) AS items,
      EXISTS (SELECT 1 FROM party WHERE tenant_id = ${tenantId}::uuid AND is_customer) AS customers,
      EXISTS (SELECT 1 FROM journal WHERE tenant_id = ${tenantId}::uuid AND kind = 'opening') AS opening,
      EXISTS (SELECT 1 FROM stock_movement WHERE tenant_id = ${tenantId}::uuid) AS stock,
      EXISTS (SELECT 1 FROM item_tax_rate WHERE tenant_id = ${tenantId}::uuid) AS rates,
      EXISTS (SELECT 1 FROM invitation WHERE tenant_id = ${tenantId}::uuid) AS team,
      EXISTS (SELECT 1 FROM sales_invoice WHERE tenant_id = ${tenantId}::uuid) AS invoice`;
  if (!has) throw new Error('No answer about the first steps');
  const steps: Setup['steps'] = [
    { key: 'company', done: company.stateCode !== null && company.gstScheme !== null },
    { key: 'items', done: has.items },
    { key: 'customers', done: has.customers },
    { key: 'opening', done: has.opening },
    { key: 'stock', done: has.stock },
    // Only a company under regular GST charges it.
    ...(company.gstScheme === 'regular' ? [{ key: 'rates' as const, done: has.rates }] : []),
    { key: 'team', done: has.team },
    { key: 'invoice', done: has.invoice },
  ];
  return { hidden: profile.setupHidden, steps };
}

export async function hideSetup(ctx: Ctx, hidden: boolean): Promise<Setup> {
  await ctx.tx.companyProfile.updateMany({ where: { tenantId: ctx.tenantId }, data: { setupHidden: hidden } });
  return setup(ctx);
}
