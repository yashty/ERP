import type { CompanyPart } from '@erp/shared';
import type { Tx } from './db.ts';

/** Extra parts a company has switched on. The module of each part keeps the switch; the menu needs all of them. */
export async function partsOf(tx: Tx, tenantId: string): Promise<CompanyPart[]> {
  const production = await tx.productionSetting.findUnique({ where: { tenantId } });
  return production?.isOn ? ['production'] : [];
}
