import {
  type createDispatchSchema,
  type Dispatch,
  type DispatchList,
  type dispatchOutcomeSchema,
  type DispatchWaiting,
  Money,
  todayInIndia,
  type updateDispatchSchema,
} from '@erp/shared';
import { v7 as uuidv7 } from 'uuid';
import type { z } from 'zod';
import { type Ctx, invalid, toDate } from '../../kernel/context.ts';
import { sql } from '../../kernel/documents.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { ensureSeries, issueNumber } from '../../kernel/numbering.ts';

/**
 * Sending goods out. A trip says who carries which invoices and what became of each. It moves no stock and no
 * money: the invoice did that, and money brought back is recorded as a receipt with the trip's number on it.
 * See docs/adr/0037-beside-the-main-path.md.
 */

/** One writer at a time in a company, so that an invoice cannot go out on two trips at once. */
const lock = ({ tx, tenantId }: Ctx) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`dispatch:${tenantId}`}, 0))`;

async function heads({ tx, tenantId }: Ctx, where: { id: string } | { open: boolean }): Promise<DispatchList> {
  return tx.$queryRaw<DispatchList>`
    SELECT d.id, n.formatted AS number, d.trip_date::text AS date, d.vehicle, d.driver, d.transporter, d.lr_number AS "lrNumber",
      d.is_cancelled AS cancelled, count(i.id)::int AS invoices, (count(i.id) FILTER (WHERE i.outcome IS NULL))::int AS waiting
    FROM dispatch d
    JOIN document_number n ON n.tenant_id = d.tenant_id AND n.document_id = d.id
    JOIN dispatch_invoice i ON i.tenant_id = d.tenant_id AND i.dispatch_id = d.id
    WHERE d.tenant_id = ${tenantId}::uuid AND ${'id' in where ? sql`d.id = ${where.id}::uuid` : sql`TRUE`}
    GROUP BY d.id, n.formatted
    HAVING ${'open' in where && where.open ? sql`NOT d.is_cancelled AND count(i.id) FILTER (WHERE i.outcome IS NULL) > 0` : sql`TRUE`}
    ORDER BY d.trip_date DESC, d.id DESC LIMIT 200`;
}

export const listDispatches = (ctx: Ctx, { show }: { show: 'open' | 'all' }) => heads(ctx, { open: show === 'open' });

export async function getDispatch(ctx: Ctx, id: string): Promise<Dispatch> {
  const [head] = await heads(ctx, { id });
  if (!head) throw notFound();
  const { tx, tenantId } = ctx;
  const lines = await tx.$queryRaw<Dispatch['lines']>`
    SELECT s.id AS "invoiceId", n.formatted AS number, s.party_id AS "partyId", p.name AS party, s.total::text AS total,
      coalesce(o.amount - coalesce((SELECT sum(x.amount) FROM settlement x WHERE x.tenant_id = o.tenant_id AND x.open_item_id = o.id), 0), 0)::numeric(18,2)::text AS outstanding,
      o.id AS "openItemId", s.is_cancelled AS cancelled, i.outcome, i.outcome_date::text AS "outcomeDate", i.outcome_note AS "outcomeNote"
    FROM dispatch_invoice i
    JOIN sales_invoice s ON s.tenant_id = i.tenant_id AND s.id = i.invoice_id
    JOIN party p ON p.tenant_id = s.tenant_id AND p.id = s.party_id
    JOIN document_number n ON n.tenant_id = s.tenant_id AND n.document_id = s.id
    LEFT JOIN journal j ON j.tenant_id = s.tenant_id AND j.source_type = 'sales_invoice' AND j.source_id = s.id AND j.reverses_id IS NULL
    LEFT JOIN open_item o ON o.tenant_id = j.tenant_id AND o.journal_id = j.id AND o.side = 'receivable' AND NOT s.is_cancelled
    WHERE i.tenant_id = ${tenantId}::uuid AND i.dispatch_id = ${id}::uuid
    ORDER BY i.id`;
  const [money] = await tx.$queryRaw<{ collected: string }[]>`
    SELECT coalesce(sum(v.amount), 0)::numeric(18,2)::text AS collected FROM money_voucher v
    WHERE v.tenant_id = ${tenantId}::uuid AND v.kind = 'receipt' AND v.reference = ${head.number}
      AND NOT EXISTS (SELECT 1 FROM journal j JOIN journal r ON r.tenant_id = j.tenant_id AND r.reverses_id = j.id
        WHERE j.tenant_id = v.tenant_id AND j.source_type = 'receipt' AND j.source_id = v.id)`;
  return { ...head, collected: money?.collected ?? Money.ZERO.toString(), lines };
}

/** Invoices of goods from the last two months that are on no trip, or came back from one. */
export async function dispatchWaiting({ tx, tenantId }: Ctx): Promise<DispatchWaiting> {
  return tx.$queryRaw<DispatchWaiting>`
    SELECT s.id AS "invoiceId", n.formatted AS number, p.name AS party, s.invoice_date::text AS date, s.total::text AS total
    FROM sales_invoice s
    JOIN party p ON p.tenant_id = s.tenant_id AND p.id = s.party_id
    JOIN document_number n ON n.tenant_id = s.tenant_id AND n.document_id = s.id
    WHERE s.tenant_id = ${tenantId}::uuid AND NOT s.is_cancelled AND s.invoice_date >= ${todayInIndia()}::date - 60
      AND EXISTS (SELECT 1 FROM sales_invoice_line l JOIN item m ON m.tenant_id = l.tenant_id AND m.id = l.item_id
        WHERE l.tenant_id = s.tenant_id AND l.invoice_id = s.id AND m.kind = 'stocked')
      AND NOT EXISTS (SELECT 1 FROM dispatch_invoice i JOIN dispatch d ON d.tenant_id = i.tenant_id AND d.id = i.dispatch_id
        WHERE i.tenant_id = s.tenant_id AND i.invoice_id = s.id AND NOT d.is_cancelled AND i.outcome IS DISTINCT FROM 'not_delivered')
    ORDER BY s.invoice_date, n.formatted LIMIT 300`;
}

export async function createDispatch(ctx: Ctx, input: z.output<typeof createDispatchSchema>): Promise<{ id: string; number: string }> {
  const { tx, tenantId, actor } = ctx;
  await lock(ctx);
  if (new Set(input.invoiceIds).size !== input.invoiceIds.length) throw invalid('invoiceIds', 'An invoice is there twice');
  const invoices = await tx.salesInvoice.findMany({ where: { tenantId, id: { in: input.invoiceIds } }, select: { id: true, isCancelled: true } });
  if (invoices.length !== input.invoiceIds.length) throw notFound();
  if (invoices.some((invoice) => invoice.isCancelled)) throw invalid('invoiceIds', 'A cancelled invoice cannot go out');
  const out = await tx.dispatchInvoice.findFirst({
    where: { tenantId, invoiceId: { in: input.invoiceIds }, dispatch: { isCancelled: false }, OR: [{ outcome: null }, { outcome: 'delivered' }] },
  });
  if (out) throw new AppError('conflict', 'An invoice is already on a trip');
  const id = uuidv7();
  await tx.dispatch.create({
    data: {
      id, tenantId, tripDate: toDate(input.date), vehicle: input.vehicle || null, driver: input.driver || null,
      transporter: input.transporter || null, lrNumber: input.lrNumber || null, createdBy: actor.userId,
    },
  });
  await tx.dispatchInvoice.createMany({ data: input.invoiceIds.map((invoiceId) => ({ id: uuidv7(), tenantId, dispatchId: id, invoiceId })) });
  await ensureSeries(tx, { tenantId, userId: actor.userId }, 'dispatch');
  const { formatted } = await issueNumber(tx, tenantId, { type: 'dispatch', id, date: input.date });
  return { id, number: formatted };
}

async function live(ctx: Ctx, id: string) {
  await lock(ctx);
  const row = await ctx.tx.dispatch.findFirst({ where: { tenantId: ctx.tenantId, id } });
  if (!row) throw notFound();
  if (row.isCancelled) throw new AppError('already_reversed', 'This trip was cancelled');
  return row;
}

/** The lorry receipt often comes after the goods have left. */
export async function updateDispatch(ctx: Ctx, id: string, input: z.output<typeof updateDispatchSchema>): Promise<void> {
  await live(ctx, id);
  await ctx.tx.dispatch.update({
    where: { tenantId_id: { tenantId: ctx.tenantId, id } },
    data: { vehicle: input.vehicle || null, driver: input.driver || null, transporter: input.transporter || null, lrNumber: input.lrNumber || null },
  });
}

export async function setOutcome(ctx: Ctx, id: string, invoiceId: string, input: z.output<typeof dispatchOutcomeSchema>): Promise<void> {
  const trip = await live(ctx, id);
  const { tx, tenantId } = ctx;
  if (input.date > todayInIndia()) throw new AppError('date_in_future', 'This date is in the future');
  if (toDate(input.date) < trip.tripDate) throw invalid('date', 'Before the trip left');
  const line = await tx.dispatchInvoice.findFirst({ where: { tenantId, dispatchId: id, invoiceId } });
  if (!line) throw notFound();
  // Once it has gone out again, what happened the first time stays as it was said.
  const again = await tx.dispatchInvoice.findFirst({ where: { tenantId, invoiceId, id: { gt: line.id }, dispatch: { isCancelled: false } } });
  if (again) throw new AppError('has_later_documents', 'It went out again on a later trip');
  await tx.dispatchInvoice.update({
    where: { tenantId_id: { tenantId, id: line.id } },
    data: { outcome: input.outcome, outcomeDate: toDate(input.date), outcomeNote: input.note },
  });
}

export async function cancelDispatch(ctx: Ctx, id: string): Promise<void> {
  await live(ctx, id);
  const { tx, tenantId } = ctx;
  if (await tx.dispatchInvoice.findFirst({ where: { tenantId, dispatchId: id, outcome: { not: null } } })) {
    throw new AppError('has_later_documents', 'Something is recorded against this trip');
  }
  await tx.dispatch.update({ where: { tenantId_id: { tenantId, id } }, data: { isCancelled: true } });
}
