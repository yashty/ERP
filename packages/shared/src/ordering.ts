import { z } from 'zod';
import { dateSchema } from './accounting.ts';
import { DOCUMENT_STATES, documentTextSchema, lineAmount, quantitySchema } from './documents.ts';
import { decimal, Money } from './money.ts';
import { applySchemes, type SchemeRule } from './schemes.ts';

/** Orders taken in the shop: by a salesperson on the phone, or by the customer through a link. */

const id = z.uuid();
const money = z.string();
export const cartLineSchema = z.strictObject({ itemId: id, unitId: id, quantity: quantitySchema });
export type CartLine = z.infer<typeof cartLineSchema>;
const cart = z.array(cartLineSchema).min(1).max(200);

/** Something this customer can order, at their price. */
export const offerSchema = z.object({
  itemId: id,
  name: z.string(),
  /** The item's own unit first, then its packs. */
  units: z.array(z.object({ unitId: id, code: z.string(), price: z.string() })).min(1),
  inStock: z.boolean(),
  /** What the schemes give, counted in the own unit. `freeItem` is `null` when it is the same thing. */
  schemes: z.array(
    z.object({ buyQuantity: z.string(), freeQuantity: z.string().nullable(), freeItem: z.string().nullable(), freeUnit: z.string().nullable(), discount: z.string().nullable() }),
  ),
});
export type Offer = z.infer<typeof offerSchema>;
export const offersSchema = z.object({
  items: z.array(offerSchema),
  /** There are more than these: search for them. */
  more: z.boolean(),
});
export type Offers = z.infer<typeof offersSchema>;

const orderedLine = {
  itemId: id,
  item: z.string(),
  unitId: id,
  unit: z.string(),
  quantity: z.string(),
  price: money,
  discount: z.string(),
  amount: money,
  free: z.boolean(),
};
export const pricedCartSchema = z.object({
  lines: z.array(z.object(orderedLine)),
  /** Before GST. */
  total: money,
});
export type PricedCart = z.infer<typeof pricedCartSchema>;

// Prices ------------------------------------------------------------------------------------

/** What is known of one line before it has a price. The server and a phone without internet both start here. */
export interface GoodsLine {
  itemId: string;
  item: string;
  unitId: string;
  unit: string;
  /** In the chosen unit. */
  quantity: string;
  /** Own units in one chosen unit. */
  factor: string;
  /** For one own unit. */
  price: string;
}
interface OwnUnit {
  name: string;
  unitId: string;
  unit: string;
}

/** The price of a box from the price of a piece. */
export const packPrice = (price: string, factor: string): string => decimal(price).times(factor).toDecimalPlaces(4).toFixed();

/** Prices, discounts and free goods. `giftOf` describes an item that is given for free. */
export function priceGoods(lines: readonly GoodsLine[], rules: readonly SchemeRule[], giftOf: (itemId: string) => OwnUnit | undefined): PricedCart {
  const given = applySchemes(rules, lines.map((line) => ({ itemId: line.itemId, quantity: decimal(line.quantity).times(line.factor).toFixed() })));
  const bought = lines.map(({ factor, ...line }) => {
    const price = packPrice(line.price, factor);
    const discount = given.discounts.find((d) => d.itemId === line.itemId)?.discount ?? '0';
    return { ...line, price, discount, amount: lineAmount(line.quantity, price, discount).toString(), free: false };
  });
  const free = given.free.flatMap(({ itemId, quantity }) => {
    const gift = giftOf(itemId);
    return gift ? [{ itemId, item: gift.name, unitId: gift.unitId, unit: gift.unit, quantity, price: '0', discount: '0', amount: '0.00', free: true }] : [];
  });
  return { lines: [...bought, ...free], total: Money.sum(bought.map((line) => Money.of(line.amount))).toString() };
}

// The salesperson ---------------------------------------------------------------------------

const fieldCustomer = { id, name: z.string(), city: z.string().nullable(), phone: z.string().nullable(), route: z.string().nullable() };
export const fieldCustomersSchema = z.object({
  /** `null`: this login is not given to a salesperson. */
  salesperson: z.string().nullable(),
  /** This person may order for every customer, and not only for their own. */
  all: z.boolean(),
  customers: z.array(z.object(fieldCustomer)),
  more: z.boolean(),
});
export type FieldCustomers = z.infer<typeof fieldCustomersSchema>;
export const fieldCartSchema = z.strictObject({ partyId: id, lines: cart });
export const fieldOrderSchema = z.strictObject({
  partyId: id,
  notes: documentTextSchema(500),
  lines: cart,
  /** The day it was taken, when it could not be sent at once. */
  takenOn: dateSchema.optional(),
});
export type FieldOrder = z.input<typeof fieldOrderSchema>;
export const fieldSavedSchema = z.object({ id, number: z.string().nullable(), total: money });
export type FieldSaved = z.infer<typeof fieldSavedSchema>;
export const fieldOrdersSchema = z.array(
  z.object({ id, number: z.string().nullable(), date: dateSchema, customer: z.string(), total: money, state: z.enum(DOCUMENT_STATES) }),
);
export type FieldOrders = z.infer<typeof fieldOrdersSchema>;
/** Everything needed to take orders without internet, as it stood when it was fetched. */
export const orderBookSchema = z.object({
  takenAt: z.iso.datetime(),
  /** Each customer's own price list, when it is in use. */
  customers: z.array(z.object({ ...fieldCustomer, priceListId: id.nullable() })),
  items: z.array(
    z.object({
      id,
      name: z.string(),
      barcode: z.string().nullable(),
      /** The item's own unit first, then its packs. */
      units: z.array(z.object({ unitId: id, code: z.string(), decimals: z.number().int(), factor: z.string() })).min(1),
      /** `null`: only on some price lists. */
      price: z.string().nullable(),
      inStock: z.boolean(),
    }),
  ),
  /** Prices by price list, then by item. */
  prices: z.record(id, z.record(id, z.string())),
  schemes: z.array(
    z.object({
      name: z.string(), itemId: id, buyQuantity: z.string(), freeItemId: id.nullable(), freeQuantity: z.string().nullable(), discount: z.string().nullable(),
      priceListId: id.nullable(), freeItem: z.string().nullable(), freeUnit: z.string().nullable(), freeUnitId: id.nullable(), validTo: dateSchema.nullable(),
    }),
  ),
  /** There were too many customers or items to take all of them. */
  more: z.boolean(),
});
export type OrderBook = z.infer<typeof orderBookSchema>;
export const offerQuerySchema = z.object({ q: z.string().trim().max(100).default('') });

// The customer's link -------------------------------------------------------------------------

export const orderLinkSchema = z.object({ url: z.string().nullable() });
export type OrderLink = z.infer<typeof orderLinkSchema>;

const token = z.string().min(1).max(300);
export const shopOpenSchema = z.strictObject({ token });
export const shopItemsSchema = z.strictObject({ token, q: z.string().trim().max(100) });
export const shopCartSchema = z.strictObject({ token, lines: cart });
/** `id` is made in the browser, so an order that is sent twice is there once. */
export const shopOrderSchema = z.strictObject({ token, id, notes: documentTextSchema(500), lines: cart });

/** `waiting`: the seller has not looked at it. `sent`: everything left the seller. */
export const SHOP_ORDER_STATES = ['waiting', 'accepted', 'sent', 'declined'] as const;
export const shopSchema = z.object({
  seller: z.object({ name: z.string(), phone: z.string().nullable() }),
  customer: z.string(),
  orders: z.array(
    z.object({
      id,
      number: z.string().nullable(),
      date: dateSchema,
      state: z.enum(SHOP_ORDER_STATES),
      total: money,
      lines: z.array(z.object(orderedLine)),
    }),
  ),
});
export type Shop = z.infer<typeof shopSchema>;
