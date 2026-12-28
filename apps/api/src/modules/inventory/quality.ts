import { decimal, type QualityList, type qualityResultSchema } from '@erp/shared';
import { v7 as uuidv7 } from 'uuid';
import type { z } from 'zod';
import { type Ctx, invalid } from '../../kernel/context.ts';
import { notFound } from '../../kernel/errors.ts';

/**
 * Goods held on arrival. The database holds them and lets them go; here a person records what they found.
 * See docs/adr/0039-quality-check-on-arrival.md.
 */

export async function listChecks({ tx, tenantId }: Ctx, show: 'open' | 'all'): Promise<QualityList> {
  return tx.$queryRaw<QualityList>`
    SELECT c.id, i.id AS "itemId", i.name AS item, u.code AS unit, w.name AS warehouse, b.batch_number AS batch,
      n.formatted AS number, p.name AS supplier, c.arrival_date::text AS date, trim_scale(c.quantity)::text AS quantity,
      trim_scale(c.pending)::text AS pending, trim_scale(c.rejected)::text AS rejected
    FROM quality_check c
    JOIN item i ON i.tenant_id = c.tenant_id AND i.id = c.item_id
    JOIN unit u ON u.tenant_id = i.tenant_id AND u.id = i.unit_id
    JOIN warehouse w ON w.tenant_id = c.tenant_id AND w.id = c.warehouse_id
    LEFT JOIN batch b ON b.tenant_id = c.tenant_id AND b.id = c.batch_id
    LEFT JOIN document_number n ON n.tenant_id = c.tenant_id AND n.document_id = c.source_id
    LEFT JOIN goods_receipt r ON r.tenant_id = c.tenant_id AND r.id = c.source_id
    LEFT JOIN supplier_bill s ON s.tenant_id = c.tenant_id AND s.id = c.source_id
    LEFT JOIN party p ON p.tenant_id = c.tenant_id AND p.id = coalesce(r.party_id, s.party_id)
    WHERE c.tenant_id = ${tenantId}::uuid AND (${show} = 'all' OR c.pending + c.rejected > 0)
    ORDER BY c.arrival_date, c.created_at, c.id LIMIT 500`;
}

export async function recordResult(ctx: Ctx, checkId: string, input: z.output<typeof qualityResultSchema>): Promise<void> {
  const { tx, tenantId, actor } = ctx;
  // Two people must not pass the same goods twice.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`quality:${checkId}`}, 0))`;
  const check = await tx.qualityCheck.findFirst({ where: { tenantId, id: checkId } });
  if (!check) throw notFound();
  const passed = decimal(input.passed);
  const rejected = decimal(input.rejected);
  if (passed.plus(rejected).greaterThan(check.pending.toFixed())) throw invalid('passed', 'More than is waiting');
  const entry = { tenantId, checkId, note: input.note || null, createdBy: actor.userId };
  if (!passed.isZero()) {
    await tx.qualityEntry.create({ data: { ...entry, id: uuidv7(), kind: 'passed', pendingChange: passed.negated().toFixed(), rejectedChange: '0' } });
  }
  if (!rejected.isZero()) {
    await tx.qualityEntry.create({
      data: { ...entry, id: uuidv7(), kind: 'rejected', pendingChange: rejected.negated().toFixed(), rejectedChange: rejected.toFixed() },
    });
  }
}
