import { FOUND_DOCUMENTS, type Permission, type SearchResult } from '@erp/shared';
import type { Tx } from '../../kernel/db.ts';
import type { Permissions } from './common.ts';
import { itemWhere } from './items.ts';
import { partyWhere } from './parties.ts';

const EACH = 6;
const SEES: Record<(typeof FOUND_DOCUMENTS)[number], Permission> = {
  sales_invoice: 'invoices.view',
  sales_order: 'sales_orders.view',
  quotation: 'sales_orders.view',
  delivery: 'deliveries.view',
  credit_note: 'credit_notes.view',
  debit_note: 'credit_notes.view',
  purchase_requisition: 'requisitions.view',
  rfq: 'rfqs.view',
  purchase_order: 'purchase_orders.view',
  goods_receipt: 'goods_receipts.view',
  supplier_bill: 'bills.view',
  purchase_return: 'purchase_returns.view',
  supplier_credit: 'bills.view',
  freight_charge: 'bills.view',
  self_invoice: 'bills.view',
  pick_list: 'picking.view',
  production_order: 'production.view',
  job_work_challan: 'production.view',
  production_entry: 'production.view',
};

/** Finds customers, suppliers, items and numbered documents the person may see. */
export async function search(
  tx: Tx,
  tenantId: string,
  permissions: Permissions,
  q: string,
): Promise<SearchResult> {
  const filter = { q, status: 'active' } as const;
  const options = { take: EACH, orderBy: { name: 'asc' } } as const;
  const parties = async (kind: 'customer' | 'supplier') =>
    permissions.has(`${kind}s.view`)
      ? (await tx.party.findMany({ where: partyWhere(tenantId, { ...filter, kind }, permissions), ...options })).map(
          (party) => ({ kind, id: party.id, name: party.name, detail: party.gstin ?? party.phone }),
        )
      : [];
  const items = permissions.has('items.view')
    ? await tx.item.findMany({ where: itemWhere(tenantId, filter), ...options })
    : [];
  // Anything with a digit may be part of a document number. Newest first.
  const types = FOUND_DOCUMENTS.filter((type) => permissions.has(SEES[type]));
  const documents = /\d/.test(q)
    ? await tx.documentNumber.findMany({
        where: { tenantId, documentType: { in: types }, formatted: { contains: q, mode: 'insensitive' } },
        orderBy: { issuedAt: 'desc' },
        take: EACH,
      })
    : [];
  return [
    ...(await parties('customer')),
    ...(await parties('supplier')),
    ...items.map((item) => ({ kind: 'item' as const, id: item.id, name: item.name, detail: item.sku })),
    ...documents.map((row) => ({
      kind: row.documentType as (typeof FOUND_DOCUMENTS)[number], id: row.documentId, name: row.formatted, detail: null,
    })),
  ];
}
