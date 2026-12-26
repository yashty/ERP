import { decimal } from './money.ts';
import { type CartLine, type FieldCustomers, type Offers, type OrderBook, packPrice, type PricedCart, priceGoods } from './ordering.ts';

/** Taking orders from the copy on the phone, in the same shape as the server's answers. The server prices every order again. */

const SHOWN = 50;
const has = (text: string | null, word: string) => (text ?? '').toLowerCase().includes(word.toLowerCase());
const wordsOf = (q: string) => q.split(/\s+/).filter(Boolean);

export function bookCustomers(book: OrderBook, q: string): FieldCustomers['customers'] {
  return book.customers
    .filter((row) => wordsOf(q).every((word) => [row.name, row.phone, row.city, row.route].some((text) => has(text, word))))
    .slice(0, 2 * SHOWN)
    .map(({ id, name, city, phone, route }) => ({ id, name, city, phone, route }));
}

/** This customer's prices and schemes. */
function termsOf(book: OrderBook, partyId: string, today: string) {
  const list = book.customers.find((row) => row.id === partyId)?.priceListId ?? null;
  return {
    priceOf: (item: OrderBook['items'][number]) => (list ? book.prices[list]?.[item.id] : undefined) ?? item.price,
    schemes: book.schemes.filter((scheme) => (scheme.priceListId === null || scheme.priceListId === list) && (scheme.validTo === null || scheme.validTo >= today)),
  };
}

export function bookOffers(book: OrderBook, partyId: string, q: string, today: string): Offers {
  const { priceOf, schemes } = termsOf(book, partyId, today);
  const found = book.items.filter((item) => priceOf(item) !== null && wordsOf(q).every((word) => has(item.name, word) || item.barcode === word));
  return {
    more: found.length > SHOWN,
    items: found.slice(0, SHOWN).map((item) => ({
      itemId: item.id,
      name: item.name,
      units: item.units.map(({ unitId, code, factor }) => ({ unitId, code, price: packPrice(priceOf(item) ?? '0', factor) })),
      inStock: item.inStock,
      schemes: schemes
        .filter((scheme) => scheme.itemId === item.id)
        .map(({ buyQuantity, freeQuantity, freeItem, freeItemId, freeUnit, discount }) => ({
          buyQuantity, freeQuantity, freeItem: freeItemId === item.id ? null : freeItem, freeUnit, discount,
        })),
    })),
  };
}

/** `problem` makes the error for what cannot be ordered. */
export function bookPrice(book: OrderBook, partyId: string, cart: readonly CartLine[], today: string, problem: (path: string) => Error): PricedCart {
  const { priceOf, schemes } = termsOf(book, partyId, today);
  const lines = cart.map((line, index) => {
    const item = book.items.find((row) => row.id === line.itemId);
    const unit = item?.units.find((row) => row.unitId === line.unitId);
    const price = item && priceOf(item);
    if (!item || !unit || !price) throw problem(`lines.${index}.itemId`);
    const quantity = decimal(line.quantity);
    if (quantity.decimalPlaces() > unit.decimals || quantity.times(unit.factor).decimalPlaces() > 3) throw problem(`lines.${index}.quantity`);
    return { itemId: item.id, item: item.name, unitId: unit.unitId, unit: unit.code, quantity: line.quantity, factor: unit.factor, price };
  });
  return priceGoods(lines, schemes, (itemId) => {
    const gift = schemes.find((scheme) => scheme.freeItemId === itemId);
    return gift?.freeItem && gift.freeUnitId ? { name: gift.freeItem, unitId: gift.freeUnitId, unit: gift.freeUnit ?? '' } : undefined;
  });
}
