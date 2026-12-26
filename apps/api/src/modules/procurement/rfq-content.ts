import { STATE_NAMES, type StateCode } from '@erp/shared';
import type { Ctx } from '../../kernel/context.ts';
import { plain } from '../../kernel/documents.ts';
import { notFound } from '../../kernel/errors.ts';
import { getCompanyDetails } from '../masters/index.ts';

/** What a supplier may know about a request: for the PDF, the email and their own page. */
export async function contentOf({ tx, tenantId }: Pick<Ctx, 'tx' | 'tenantId'>, rfqId: string, partyId: string) {
  const rfq = await tx.rfq.findUnique({
    where: { tenantId_id: { tenantId, id: rfqId } },
    include: { warehouse: true, rfqLine_rfq: { include: { item: true, unit: true }, orderBy: { lineNo: 'asc' } } },
  });
  const supplier = await tx.rfqSupplier.findFirst({ where: { tenantId, rfqId, partyId }, include: { party: true } });
  if (!rfq || !supplier) throw notFound();
  const number = (await tx.documentNumber.findFirst({ where: { tenantId, documentId: rfqId } }))?.formatted ?? '';
  const company = await getCompanyDetails(tx, tenantId);
  const from = company.legalName ?? (await tx.tenant.findUniqueOrThrow({ where: { id: tenantId } })).name;
  const place = rfq.warehouse;
  const address = [place.name, place.line1, [place.city, place.pincode].filter(Boolean).join(' '), place.stateCode ? STATE_NAMES[place.stateCode as StateCode] : null]
    .filter(Boolean)
    .join(', ');
  return {
    rfq,
    supplier,
    number,
    from,
    address,
    contact: [company.phone, company.email].filter(Boolean).join(', '),
    email: company.email,
    lines: rfq.rfqLine_rfq.map((line) => ({ item: line.item.name, quantity: `${plain(line.unitQuantity)} ${line.unit.code}` })),
  };
}
