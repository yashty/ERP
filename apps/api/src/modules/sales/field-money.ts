import { type Collection, type collectSchema, type FieldDueList, type FieldDues, type FieldPay, Money, todayInIndia } from '@erp/shared';
import type { z } from 'zod';
import type { Ctx } from '../../kernel/context.ts';
import { assertFeature } from '../../kernel/entitlements.ts';
import { createCollection, listCollections, openCheques, outstanding, waitingAmount } from '../accounting/index.ts';
import { getCompanyDetails } from '../masters/index.ts';
import { dayOf, ownCustomer, scopeOf } from './ordering.ts';
import { getSalesSetting } from './terms.ts';

/** Dues and money for a salesperson, for the same customers as orders. */

const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

export async function fieldDues(ctx: Ctx, partyId: string): Promise<FieldDues> {
  await assertFeature(ctx.tx, ctx.tenantId, 'salesman_pro');
  await ownCustomer(ctx, partyId);
  const today = todayInIndia();
  const items = await outstanding(ctx, { partyId });
  const bills = items.filter((item) => item.side === 'receivable');
  const late = bills.filter((item) => item.dueDate < today);
  return {
    bills: bills.map(({ reference, date, dueDate, outstanding: left }) => ({
      reference, date, dueDate, daysLate: Math.max(0, daysBetween(dueDate, today)), outstanding: left.toString(),
    })),
    due: Money.sum(bills.map((item) => item.outstanding)).toString(),
    overdue: Money.sum(late.map((item) => item.outstanding)).toString(),
    advance: Money.sum(items.filter((item) => item.side === 'customer_advance').map((item) => item.outstanding)).toString(),
    chequesHeld: (await openCheques(ctx, 'received', { by: today, partyId })).total,
    waiting: (await waitingAmount(ctx, partyId)).toString(),
  };
}

/** For the list of customers: who owes, and how much is late. */
export async function fieldDueList(ctx: Ctx): Promise<FieldDueList> {
  const { tx, tenantId } = ctx;
  await assertFeature(tx, tenantId, 'salesman_pro');
  const { me, all, mine } = await scopeOf(ctx);
  if (!mine) return [];
  const salespersonId = all ? null : (me?.id ?? null);
  return tx.$queryRaw<FieldDueList>`
    SELECT o.party_id AS "partyId", sum(o.amount - coalesce(s.total, 0))::numeric(18,2)::text AS due,
      coalesce(sum(o.amount - coalesce(s.total, 0)) FILTER (WHERE o.due_date < ${todayInIndia()}::date), 0)::numeric(18,2)::text AS overdue
    FROM open_item o
    JOIN party p ON p.tenant_id = o.tenant_id AND p.id = o.party_id AND p.is_customer AND p.is_active
      AND (${salespersonId}::uuid IS NULL OR p.salesperson_id = ${salespersonId}::uuid)
    LEFT JOIN LATERAL (SELECT sum(amount) AS total FROM settlement
      WHERE tenant_id = o.tenant_id AND open_item_id = o.id) s ON true
    WHERE o.tenant_id = ${tenantId}::uuid AND o.side = 'receivable' AND o.amount > coalesce(s.total, 0)
    GROUP BY o.party_id`;
}

export async function fieldPayDetails(ctx: Ctx): Promise<FieldPay> {
  const { tx, tenantId } = ctx;
  await assertFeature(tx, tenantId, 'salesman_pro');
  const company = await getCompanyDetails(tx, tenantId);
  const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId } });
  return { upiId: (await getSalesSetting(ctx)).upiId, seller: company.legalName ?? tenant.name };
}

export async function fieldCollect(ctx: Ctx, { takenOn, ...input }: z.output<typeof collectSchema>): Promise<{ id: string }> {
  const { salespersonId } = await ownCustomer(ctx, input.partyId);
  const me = salespersonId ?? (await scopeOf(ctx)).me?.id ?? null;
  await createCollection(ctx, { ...input, collectedOn: dayOf(takenOn), salespersonId: me });
  return { id: input.id };
}

export async function fieldCollections(ctx: Ctx): Promise<Collection[]> {
  await assertFeature(ctx.tx, ctx.tenantId, 'salesman_pro');
  return listCollections(ctx, { show: 'all', by: ctx.actor.userId });
}
