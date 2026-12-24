import { decimal } from '@erp/shared';
import { type Ctx, invalid } from '../../kernel/context.ts';

export interface LineInput {
  itemId: string;
  unitId: string;
  quantity: string;
}
export interface ItemLine {
  item: { id: string; name: string; kind: string; trackBatch: boolean; trackExpiry: boolean; hsnCode: string | null };
  unitId: string;
  /** In the unit the person chose. */
  unitQuantity: string;
  /** In the item's own unit. */
  quantity: string;
  /** Own units in one chosen unit: 12 for a box of 12. */
  factor: string;
}

/** Reads the items of a document, turning boxes into pieces. */
export async function readItemLines(
  { tx, tenantId }: Pick<Ctx, 'tx' | 'tenantId'>,
  lines: readonly LineInput[],
  options: { stocked?: boolean } = {},
): Promise<ItemLine[]> {
  const items = await tx.item.findMany({
    where: { tenantId, id: { in: lines.map((line) => line.itemId) } },
    include: { unit: true, packs: { include: { unit: true } } },
  });
  const byId = new Map(items.map((item) => [item.id, item]));
  return lines.map((line, index) => {
    const item = byId.get(line.itemId);
    if (!item?.isActive || (options.stocked && item.kind !== 'stocked')) throw invalid(`lines.${index}.itemId`, 'Choose an item');
    const pack = item.packs.find((p) => p.unitId === line.unitId);
    if (!pack && item.unitId !== line.unitId) throw invalid(`lines.${index}.unitId`, 'Choose a unit of this item');
    const unit = pack?.unit ?? item.unit;
    const factor = decimal(pack?.quantity.toFixed() ?? '1');
    const quantity = decimal(line.quantity).times(factor);
    if (decimal(line.quantity).decimalPlaces() > unit.decimals || quantity.decimalPlaces() > 3) {
      throw invalid(`lines.${index}.quantity`, 'Too many decimals for this unit');
    }
    return {
      item: {
        id: item.id,
        name: item.name,
        kind: item.kind,
        trackBatch: item.trackBatch,
        trackExpiry: item.trackExpiry,
        hsnCode: item.hsnCode,
      },
      unitId: unit.id,
      unitQuantity: line.quantity,
      quantity: quantity.toFixed(),
      factor: factor.toFixed(),
    };
  });
}

/** The customer or supplier of a document. */
export async function readParty({ tx, tenantId }: Pick<Ctx, 'tx' | 'tenantId'>, id: string, kind: 'customer' | 'supplier') {
  const party = await tx.party.findFirst({ where: { tenantId, id, isActive: true } });
  if (!party || !(kind === 'customer' ? party.isCustomer : party.isSupplier)) {
    throw invalid('partyId', `Choose a ${kind}`);
  }
  return party;
}

/** The usual price for this customer, for one of the item's own unit. Their price list comes first. */
export async function salePrices(
  { tx, tenantId }: Pick<Ctx, 'tx' | 'tenantId'>,
  partyId: string | null,
  itemIds: readonly string[],
): Promise<Map<string, string | null>> {
  const party = partyId ? await tx.party.findFirst({ where: { tenantId, id: partyId }, include: { priceList: true } }) : null;
  const items = await tx.item.findMany({ where: { tenantId, id: { in: [...itemIds] } } });
  const special = party?.priceList?.isActive
    ? await tx.priceListLine.findMany({ where: { tenantId, priceListId: party.priceList.id, itemId: { in: [...itemIds] } } })
    : [];
  const byItem = new Map(special.map((line) => [line.itemId, line.price]));
  return new Map(items.map((item) => [item.id, (byItem.get(item.id) ?? item.salePrice)?.toFixed() ?? null]));
}

export async function readWarehouse({ tx, tenantId }: Pick<Ctx, 'tx' | 'tenantId'>, id: string, path = 'warehouseId') {
  const warehouse = await tx.warehouse.findFirst({ where: { tenantId, id, isActive: true, isTransit: false } });
  if (!warehouse) throw invalid(path, 'Choose a warehouse');
  return warehouse;
}
