import type { SearchResult } from '@erp/shared';
import type { Tx } from '../../kernel/db.ts';
import type { Permissions } from './common.ts';
import { itemWhere } from './items.ts';
import { partyWhere } from './parties.ts';

const EACH = 6;

/** Finds customers, suppliers and items the person may see. */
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
  return [
    ...(await parties('customer')),
    ...(await parties('supplier')),
    ...items.map((item) => ({ kind: 'item' as const, id: item.id, name: item.name, detail: item.sku })),
  ];
}
