import { MSME_DAYS, type SmallSupplierInput, type SmallSuppliers, todayInIndia } from '@erp/shared';
import { addDays, type Ctx, invalid } from '../../kernel/context.ts';
import { notFound } from '../../kernel/errors.ts';

/**
 * Section 15 of the MSMED Act, and section 43B(h) of the Income-tax Act: a micro or small supplier is paid
 * within 15 days of the goods coming, or within the days agreed in writing, never more than 45.
 * See docs/adr/0037-beside-the-main-path.md.
 */

export async function setSmallSupplier({ tx, tenantId }: Ctx, partyId: string, input: SmallSupplierInput): Promise<void> {
  const key = { tenantId_id: { tenantId, id: partyId } };
  const party = await tx.party.findUnique({ where: key });
  if (!party) throw notFound();
  if (!party.isSupplier) throw invalid('partyId', 'Choose a supplier');
  await tx.party.update({
    where: key,
    data: { msmeSize: input.size, udyamNumber: input.udyamNumber, msmeAgreedDays: input.agreedDays, rowVersion: { increment: 1 } },
  });
}

/** What is still to pay to them, by the last day. A bill counts from its first receipt, or else its date. */
export async function smallSupplierDues({ tx, tenantId }: Ctx): Promise<SmallSuppliers['dues']> {
  const rows = await tx.$queryRaw<(Omit<SmallSuppliers['dues'][number], 'lastDay' | 'late'> & { days: number })[]>`
    SELECT b.id AS "billId", p.name AS party, b.supplier_number AS "supplierNumber", n.formatted AS number,
      coalesce((SELECT min(r.receipt_date) FROM supplier_bill_line l
        JOIN goods_receipt_line g ON g.tenant_id = l.tenant_id AND g.id = l.receipt_line_id
        JOIN goods_receipt r ON r.tenant_id = g.tenant_id AND r.id = g.receipt_id
        WHERE l.tenant_id = b.tenant_id AND l.bill_id = b.id), b.bill_date)::text AS "receivedOn",
      coalesce(p.msme_agreed_days, ${MSME_DAYS.withoutAgreement}::int) AS days,
      (o.amount - coalesce((SELECT sum(s.amount) FROM settlement s WHERE s.tenant_id = o.tenant_id AND s.open_item_id = o.id), 0))::numeric(18,2)::text AS outstanding
    FROM supplier_bill b
    JOIN party p ON p.tenant_id = b.tenant_id AND p.id = b.party_id AND p.msme_size IS NOT NULL
    JOIN journal j ON j.tenant_id = b.tenant_id AND j.source_type = 'supplier_bill' AND j.source_id = b.id AND j.reverses_id IS NULL
    JOIN open_item o ON o.tenant_id = j.tenant_id AND o.journal_id = j.id AND o.side = 'payable'
    LEFT JOIN document_number n ON n.tenant_id = b.tenant_id AND n.document_id = b.id
    WHERE b.tenant_id = ${tenantId}::uuid AND NOT b.is_cancelled
      AND o.amount > coalesce((SELECT sum(s.amount) FROM settlement s WHERE s.tenant_id = o.tenant_id AND s.open_item_id = o.id), 0)`;
  const today = todayInIndia();
  return rows
    .map(({ days, ...row }) => {
      const lastDay = addDays(row.receivedOn, days);
      return { ...row, lastDay, late: lastDay < today };
    })
    .sort((a, b) => a.lastDay.localeCompare(b.lastDay) || a.billId.localeCompare(b.billId));
}

export async function smallSuppliers(ctx: Ctx): Promise<SmallSuppliers> {
  const { tx, tenantId } = ctx;
  const marked = await tx.party.findMany({ where: { tenantId, msmeSize: { not: null } }, orderBy: [{ name: 'asc' }, { id: 'asc' }] });
  return {
    suppliers: marked.map((row) => ({
      partyId: row.id,
      name: row.name,
      size: row.msmeSize as 'micro' | 'small',
      udyamNumber: row.udyamNumber,
      agreedDays: row.msmeAgreedDays,
    })),
    dues: await smallSupplierDues(ctx),
  };
}

/** For Home: those already late, and those due within a week. */
export async function smallSuppliersFalling(ctx: Ctx): Promise<number> {
  const soon = addDays(todayInIndia(), 7);
  return (await smallSupplierDues(ctx)).filter((row) => row.lastDay <= soon).length;
}
