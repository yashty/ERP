import { type BillDraft, decimal, type Item, type PhotoLine, type Unbilled } from '@erp/shared';

/** Puts what was read from a photo into the form for a supplier's bill. */

/** Goods received before, as this bill charges them. */
export interface PickedReceipt {
  on: boolean;
  quantity: string;
  price: string;
  discount: string;
}
export type PhotoItem = Pick<Item, 'id' | 'name' | 'unitId' | 'packs' | 'trackBatch' | 'trackExpiry'>;
/** A line of the photo that brings goods of its own. */
export interface PhotoGoods {
  line: PhotoLine;
  item: PhotoItem;
}
export interface Placed {
  picked: Map<string, PickedReceipt>;
  goods: PhotoGoods[];
  /** Positions in the photo whose item is not known. */
  unknown: number[];
}

/** The unit the bill means, or `null` when it names one that this item does not have. */
export const unitOf = (line: PhotoLine, item: PhotoItem) => line.unitId ?? (line.unit ? null : item.unitId);

/** 2 boxes at 120 are 24 pieces at 10. Empty when that is not exact: then the person types it. */
function inUnit(line: PhotoLine, item: PhotoItem, unitId: string): { quantity: string; price: string } {
  const from = unitOf(line, item);
  const size = (id: string) => (id === item.unitId ? '1' : item.packs.find((pack) => pack.unitId === id)?.quantity);
  const [mine, theirs] = [from ? size(from) : undefined, size(unitId)];
  if (!mine || !theirs) return { quantity: '', price: '' };
  const quantity = line.quantity ? decimal(line.quantity).times(mine).dividedBy(theirs) : null;
  const price = line.price ? decimal(line.price).times(theirs).dividedBy(mine) : null;
  return {
    quantity: quantity && quantity.decimalPlaces() <= 3 ? quantity.toFixed() : '',
    price: price && price.decimalPlaces() <= 4 ? price.toFixed() : '',
  };
}

/**
 * Where one line belongs. Goods that were received earlier must not come into stock a second time, so a
 * line that fits a receipt is put there.
 */
export function placeLine(line: PhotoLine, unbilled: Unbilled, picked: ReadonlyMap<string, PickedReceipt>): { receiptLineId: string; row: PickedReceipt } | PhotoGoods | null {
  const { item } = line;
  if (!item) return null;
  const rows = unbilled.filter((entry) => entry.itemId === item.id && !picked.get(entry.id)?.on).map((entry) => ({ entry, ...inUnit(line, item, entry.unitId) }));
  const fits = rows.find(({ entry, quantity }) => entry.left === quantity) ?? rows[0];
  if (!fits) return { line, item };
  return { receiptLineId: fits.entry.id, row: { on: true, quantity: fits.quantity, price: fits.price, discount: line.discount ?? '0' } };
}

/** Receipts that the photo does not mention stay unticked: they belong to another bill. */
export function placeAll(draft: BillDraft, unbilled: Unbilled): Placed {
  const placed: Placed = {
    picked: new Map(unbilled.map((line) => [line.id, { on: false, quantity: line.left, price: line.price, discount: line.discount }])),
    goods: [],
    unknown: [],
  };
  draft.lines.forEach((line, index) => {
    const place = placeLine(line, unbilled, placed.picked);
    if (!place) placed.unknown.push(index);
    else if ('receiptLineId' in place) placed.picked.set(place.receiptLineId, place.row);
    else placed.goods.push(place);
  });
  return placed;
}
