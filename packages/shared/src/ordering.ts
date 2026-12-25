import { z } from 'zod';
import { dateSchema } from './accounting.ts';
import { DOCUMENT_STATES, documentTextSchema, quantitySchema } from './documents.ts';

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

// The salesperson ---------------------------------------------------------------------------

export const fieldCustomersSchema = z.object({
  /** `null`: this login is not given to a salesperson. */
  salesperson: z.string().nullable(),
  customers: z.array(z.object({ id, name: z.string(), city: z.string().nullable(), phone: z.string().nullable(), route: z.string().nullable() })),
  more: z.boolean(),
});
export type FieldCustomers = z.infer<typeof fieldCustomersSchema>;
export const fieldCartSchema = z.strictObject({ partyId: id, lines: cart });
export const fieldOrderSchema = z.strictObject({ partyId: id, notes: documentTextSchema(500), lines: cart });
export const fieldOrdersSchema = z.array(
  z.object({ id, number: z.string().nullable(), date: dateSchema, customer: z.string(), total: money, state: z.enum(DOCUMENT_STATES) }),
);
export type FieldOrders = z.infer<typeof fieldOrdersSchema>;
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
