import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  type CartLine,
  decimal,
  type FieldCustomers,
  type FieldOrders,
  type Offer,
  type Offers,
  type FieldOrder,
  type FieldSaved,
  type OrderBook,
  type OrderLink,
  packPrice,
  priceGoods,
  type PricedCart,
  type SalesOrder,
  type Shop,
  todayInIndia,
} from '@erp/shared';
import { validate as isUuid } from 'uuid';
import { config } from '../../kernel/config.ts';
import { addDays, type Ctx, invalid } from '../../kernel/context.ts';
import { plain } from '../../kernel/documents.ts';
import { type Prisma, type Tx, withTenant } from '../../kernel/db.ts';
import { assertPaid } from '../../kernel/entitlements.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { membersWith, notify } from '../../kernel/notifications.ts';
import { limitRate } from '../../kernel/rate-limit.ts';
import { getCompanyDetails, readItemLines, runningSchemes, salePrices, schemesForLists } from '../masters/index.ts';
import { createOrder, getOrder, listOrders } from './orders.ts';
import { stockFree } from './terms.ts';

/**
 * Orders from the shop: a salesperson with a phone, or the customer through a link. Prices and
 * schemes always come from here and never from the phone.
 */

const SHOWN = 50;

/** What this customer can order: active items that have a price. */
async function offersFor(ctx: Pick<Ctx, 'tx' | 'tenantId'>, partyId: string, q: string): Promise<Offers> {
  const { tx, tenantId } = ctx;
  const found = await tx.item.findMany({
    where: {
      tenantId,
      isActive: true,
      AND: [
        { OR: [{ salePrice: { not: null } }, { prices: { some: { priceList: { isActive: true, parties: { some: { id: partyId } } } } } }] },
        ...q.split(/\s+/).filter(Boolean).map((word) => ({ OR: [{ name: { contains: escapeLike(word), mode: 'insensitive' as const } }, { barcode: word }] })),
      ],
    },
    include: { unit: true, packs: { include: { unit: true }, orderBy: { quantity: 'asc' } } },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    take: SHOWN + 1,
  });
  const items = found.slice(0, SHOWN);
  const ids = items.map((item) => item.id);
  const [prices, schemes, free] = [
    await salePrices(ctx, partyId, ids),
    await runningSchemes(ctx, partyId, todayInIndia(), ids),
    await stockFree(ctx, ids, null),
  ];
  return {
    more: found.length > SHOWN,
    items: items.map((item): Offer => {
      const price = prices.get(item.id) ?? '0';
      return {
        itemId: item.id,
        name: item.name,
        units: [
          { unitId: item.unitId, code: item.unit.code, price },
          ...item.packs.map((pack) => ({ unitId: pack.unitId, code: pack.unit.code, price: packPrice(price, plain(pack.quantity)) })),
        ],
        inStock: item.kind !== 'stocked' || decimal(free.get(item.id) ?? '0').greaterThan('0'),
        schemes: schemes
          .filter((scheme) => scheme.itemId === item.id)
          .map(({ buyQuantity, freeQuantity, freeItem, freeUnit, discount, freeItemId }) => ({
            buyQuantity,
            freeQuantity,
            freeItem: freeItemId === item.id ? null : freeItem,
            freeUnit,
            discount,
          })),
      };
    }),
  };
}
const escapeLike = (word: string) => word.replaceAll(/[\\%_]/g, String.raw`\$&`);

/** Prices, discounts and free goods for what someone wants to order. */
async function priceCart(ctx: Pick<Ctx, 'tx' | 'tenantId'>, partyId: string, cart: readonly CartLine[]): Promise<PricedCart> {
  const { tx, tenantId } = ctx;
  const lines = await readItemLines(ctx, cart);
  const ids = lines.map((line) => line.item.id);
  const prices = await salePrices(ctx, partyId, ids);
  const rules = await runningSchemes(ctx, partyId, todayInIndia(), ids);
  const gifts = await tx.item.findMany({ where: { tenantId, id: { in: rules.flatMap((rule) => rule.freeItemId ?? []) } }, include: { unit: true } });
  const units = new Map((await tx.unit.findMany({ where: { tenantId } })).map((unit) => [unit.id, unit.code]));
  return priceGoods(
    lines.map((line, index) => {
      const price = prices.get(line.item.id);
      if (price === null || price === undefined) throw invalid(`lines.${index}.itemId`, 'This has no price');
      return { itemId: line.item.id, item: line.item.name, unitId: line.unitId, unit: units.get(line.unitId) ?? '', quantity: line.unitQuantity, factor: line.factor, price };
    }),
    rules,
    (itemId) => {
      const gift = gifts.find((row) => row.id === itemId);
      return gift && { name: gift.name, unitId: gift.unitId, unit: gift.unit.code };
    },
  );
}

async function usualWarehouse({ tx, tenantId }: Pick<Ctx, 'tx' | 'tenantId'>): Promise<string> {
  const warehouse = await tx.warehouse.findFirst({ where: { tenantId, isActive: true, isTransit: false }, orderBy: [{ isDefault: 'desc' }, { name: 'asc' }] });
  if (!warehouse) throw new AppError('conflict', 'There is no warehouse');
  return warehouse.id;
}

async function saveCart(
  ctx: Ctx,
  order: { id?: string; kind: 'order' | 'request'; partyId: string; notes: string | null; lines: readonly CartLine[]; salespersonId?: string; date?: string },
) {
  const { lines, total } = await priceCart(ctx, order.partyId, order.lines);
  const made = await createOrder(ctx, {
    date: todayInIndia(),
    ...order,
    quotationId: null,
    replacesId: null,
    warehouseId: await usualWarehouse(ctx),
    dueDate: null,
    reference: null,
    lines: lines.map(({ itemId, unitId, quantity, price, discount, free }) => ({ itemId, unitId, quantity, price, discount, free })),
  });
  return { ...made, total };
}

// The salesperson ----------------------------------------------------------------------------

const salespersonOf = ({ tx, tenantId, actor }: Ctx) => tx.salesperson.findFirst({ where: { tenantId, userId: actor.userId, isActive: true } });

/**
 * Whose customers this person may order for. Who may write any order may do it here too, which is how
 * the counter goes on when the internet is gone.
 */
export async function scopeOf(ctx: Ctx) {
  const me = await salespersonOf(ctx);
  const all = ctx.permissions.has('sales_orders.post');
  return { me, all, mine: me || all ? { tenantId: ctx.tenantId, isCustomer: true, isActive: true, ...(all ? {} : { salespersonId: me?.id ?? null }) } : null };
}

/** One of those customers. Others look as if they were not there. */
export async function ownCustomer(ctx: Ctx, partyId: string): Promise<{ salespersonId?: string }> {
  const { me, all, mine } = await scopeOf(ctx);
  if (!mine || !(await ctx.tx.party.findFirst({ where: { ...mine, id: partyId } }))) throw notFound();
  return me && !all ? { salespersonId: me.id } : {};
}

const withPlace = { route: true, addresses: { orderBy: { position: 'asc' }, take: 1 } } as const;
type Placed = Prisma.PartyGetPayload<{ include: typeof withPlace }>;
const placed = ({ id, name, phone, route, addresses }: Placed) => ({ id, name, phone, route: route?.name ?? null, city: addresses[0]?.city ?? null });

export async function fieldCustomers(ctx: Ctx, q: string): Promise<FieldCustomers> {
  const { me, all, mine } = await scopeOf(ctx);
  if (!mine) return { salesperson: null, all, customers: [], more: false };
  const text = { contains: escapeLike(q), mode: 'insensitive' as const };
  const rows = await ctx.tx.party.findMany({
    where: { ...mine, ...(q ? { OR: [{ name: text }, { phone: { contains: escapeLike(q) } }, { route: { name: text } }, { addresses: { some: { city: text } } }] } : {}) },
    include: withPlace,
    orderBy: [{ route: { name: 'asc' } }, { name: 'asc' }],
    take: 2 * SHOWN + 1,
  });
  return { salesperson: me?.name ?? null, all, more: rows.length > 2 * SHOWN, customers: rows.slice(0, 2 * SHOWN).map(placed) };
}

const BOOK = { customers: 3000, items: 5000 };
/** Taken along on the phone. No costs and no stock figures, as on the page itself. */
export async function orderBook(ctx: Ctx): Promise<OrderBook> {
  const { tx, tenantId } = ctx;
  const { mine } = await scopeOf(ctx);
  const parties = mine
    ? await tx.party.findMany({ where: mine, include: { ...withPlace, priceList: true }, orderBy: [{ name: 'asc' }, { id: 'asc' }], take: BOOK.customers + 1 })
    : [];
  const customers = parties.slice(0, BOOK.customers).map((row) => ({ ...placed(row), priceListId: row.priceList?.isActive ? row.priceList.id : null }));
  // Only the lists of these customers: what others pay is not this person's business.
  const lists = [...new Set(customers.flatMap((row) => row.priceListId ?? []))];
  const found = mine
    ? await tx.item.findMany({
        where: { tenantId, isActive: true, OR: [{ salePrice: { not: null } }, { prices: { some: { priceListId: { in: lists } } } }] },
        include: { unit: true, packs: { include: { unit: true }, orderBy: { quantity: 'asc' } } },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        take: BOOK.items + 1,
      })
    : [];
  const items = found.slice(0, BOOK.items);
  const ids = items.map((item) => item.id);
  const free = await stockFree(ctx, ids, null);
  const special = await tx.priceListLine.findMany({ where: { tenantId, priceListId: { in: lists }, itemId: { in: ids } } });
  const prices: OrderBook['prices'] = {};
  for (const line of special) (prices[line.priceListId] ??= {})[line.itemId] = line.price.toFixed();
  const schemes = mine ? await schemesForLists(ctx, lists, todayInIndia()) : [];
  return {
    takenAt: new Date().toISOString(),
    customers,
    items: items.map((item) => ({
      id: item.id,
      name: item.name,
      barcode: item.barcode,
      units: [
        { unitId: item.unitId, code: item.unit.code, decimals: item.unit.decimals, factor: '1' },
        ...item.packs.map((pack) => ({ unitId: pack.unitId, code: pack.unit.code, decimals: pack.unit.decimals, factor: plain(pack.quantity) })),
      ],
      price: item.salePrice?.toFixed() ?? null,
      inStock: item.kind !== 'stocked' || decimal(free.get(item.id) ?? '0').greaterThan('0'),
    })),
    prices,
    schemes,
    more: parties.length > BOOK.customers || found.length > BOOK.items,
  };
}

export async function fieldItems(ctx: Ctx, partyId: string, q: string): Promise<Offers> {
  await ownCustomer(ctx, partyId);
  return offersFor(ctx, partyId, q);
}

export async function fieldPrice(ctx: Ctx, { partyId, lines }: { partyId: string; lines: CartLine[] }): Promise<PricedCart> {
  await ownCustomer(ctx, partyId);
  return priceCart(ctx, partyId, lines);
}

/** An order that waited on a phone keeps its day, within reason: the phone's clock can be wrong. */
const OLDEST_DAYS = 30;
export function dayOf(takenOn: string | undefined): string {
  const today = todayInIndia();
  const oldest = addDays(today, -OLDEST_DAYS);
  if (!takenOn || takenOn > today) return today;
  return takenOn < oldest ? oldest : takenOn;
}

export async function fieldOrder(ctx: Ctx, { takenOn, ...input }: Omit<FieldOrder, 'notes'> & { notes: string | null }): Promise<FieldSaved> {
  return saveCart(ctx, { ...input, kind: 'order', date: dayOf(takenOn), ...(await ownCustomer(ctx, input.partyId)) });
}

export async function fieldOrders(ctx: Ctx): Promise<FieldOrders> {
  const { me, all } = await scopeOf(ctx);
  if (!me && !all) return [];
  const { items } = await listOrders(ctx, 'order', { q: '', show: 'all' }, { salespersonId: me?.id ?? null, createdBy: ctx.actor.userId });
  return items.map(({ id, number, date, name, total, state }) => ({ id, number, date, customer: name ?? '', total: total ?? '0.00', state }));
}

// The customer's link ---------------------------------------------------------------------------

/** Computed from the link's id, so the secret itself is stored nowhere. */
function shopToken(tenantId: string, linkId: string): string {
  const signature = createHmac('sha256', config.APP_SECRET).update(`shop:${tenantId}:${linkId}`).digest('base64url');
  return `${tenantId}.${linkId}.${signature}`;
}
/** After the #, so that no server along the way writes the secret into its logs. */
const urlOf = (tenantId: string, link: { id: string } | null): OrderLink => ({
  url: link ? `${config.WEB_ORIGIN}/shop#${shopToken(tenantId, link.id)}` : null,
});

async function customerOf({ tx, tenantId }: Ctx, partyId: string): Promise<void> {
  if (!(await tx.party.findFirst({ where: { tenantId, id: partyId, isCustomer: true } }))) throw notFound();
}
export async function getOrderLink(ctx: Ctx, partyId: string): Promise<OrderLink> {
  await customerOf(ctx, partyId);
  return urlOf(ctx.tenantId, await ctx.tx.orderLink.findFirst({ where: { tenantId: ctx.tenantId, partyId, revokedAt: null } }));
}
export async function createOrderLink(ctx: Ctx, partyId: string): Promise<OrderLink> {
  const { tx, tenantId, actor } = ctx;
  await customerOf(ctx, partyId);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`shop:${partyId}`}, 0))`;
  const link = await tx.orderLink.findFirst({ where: { tenantId, partyId, revokedAt: null } });
  return urlOf(tenantId, link ?? (await tx.orderLink.create({ data: { tenantId, partyId, createdBy: actor.userId } })));
}
export async function revokeOrderLink(ctx: Ctx, partyId: string): Promise<OrderLink> {
  await customerOf(ctx, partyId);
  await ctx.tx.orderLink.updateMany({ where: { tenantId: ctx.tenantId, partyId, revokedAt: null }, data: { revokedAt: new Date() } });
  return { url: null };
}

/** Nobody is signed in: the link stands for one customer, and `work` gets no permissions. */
const NOBODY = '00000000-0000-0000-0000-000000000000';
async function inShop<T>(token: string, work: (ctx: Ctx, party: { id: string; name: string }) => Promise<T>): Promise<T> {
  const [tenantId = '', linkId = ''] = token.split('.');
  const expected = Buffer.from(shopToken(tenantId, linkId));
  const given = Buffer.from(token);
  const invalidLink = () => new AppError('link_invalid', 'This link is no longer valid');
  if (!isUuid(tenantId) || !isUuid(linkId) || expected.length !== given.length || !timingSafeEqual(expected, given)) throw invalidLink();
  await limitRate(`shop:${linkId}`, 120, 60);
  const actor = { userId: NOBODY };
  return withTenant(tenantId, actor, async (tx: Tx) => {
    const link = await tx.orderLink.findFirst({ where: { tenantId, id: linkId, revokedAt: null, party: { isCustomer: true, isActive: true } }, include: { party: true } });
    if (!link) throw invalidLink();
    return work({ tx, tenantId, actor, permissions: new Set() }, link.party);
  });
}

const SHOWN_ORDERS = 10;
/** The seller's name, and what was ordered through links before. Nothing about money owed. */
export const openShop = (token: string): Promise<Shop> =>
  inShop(token, async (ctx, party) => {
    const { tx, tenantId } = ctx;
    const company = await getCompanyDetails(tx, tenantId);
    const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    const rows = await tx.salesOrder.findMany({
      where: { tenantId, partyId: party.id, kind: 'request' },
      include: { salesOrder_quotation: { where: { isCancelled: false } } },
      orderBy: { createdAt: 'desc' },
      take: SHOWN_ORDERS,
    });
    const orders: Shop['orders'] = [];
    for (const row of rows) {
      const made = row.salesOrder_quotation[0];
      const request = await getOrder(ctx, row.id);
      // What the seller agreed to, once they did.
      const order = made ? await getOrder(ctx, made.id) : request;
      orders.push({
        id: row.id,
        number: made ? order.number : null,
        date: request.date,
        state: stateFor(request, made ? order : null),
        total: order.total,
        lines: order.lines.map(({ itemId, item, unitId, unit, quantity, price, discount, amount, free }) => ({ itemId, item, unitId, unit, quantity, price, discount, amount, free })),
      });
    }
    return { seller: { name: company.legalName ?? tenant.name, phone: company.phone }, customer: party.name, orders };
  });
function stateFor(request: SalesOrder, order: SalesOrder | null): Shop['orders'][number]['state'] {
  if (order) return order.state === 'done' ? 'sent' : order.state === 'closed' ? 'declined' : 'accepted';
  return request.state === 'open' ? 'waiting' : 'declined';
}

export const shopItems = (token: string, q: string): Promise<Offers> => inShop(token, (ctx, party) => offersFor(ctx, party.id, q));
export const shopPrice = (token: string, lines: CartLine[]): Promise<PricedCart> => inShop(token, (ctx, party) => priceCart(ctx, party.id, lines));

/** So that a lost or misused link cannot fill the seller's list. */
const MAX_WAITING = 20;
export const shopOrder = (token: string, input: { id: string; notes: string | null; lines: CartLine[] }): Promise<void> =>
  inShop(token, async (ctx, party) => {
    const { tx, tenantId } = ctx;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`shop:${party.id}`}, 0))`;
    if (await tx.salesOrder.findFirst({ where: { tenantId, id: input.id, partyId: party.id, kind: 'request' } })) return;
    await assertPaid(tx, tenantId).catch((error: unknown) => {
      // The seller's bills are no business of the customer.
      throw error instanceof AppError && error.code === 'account_read_only' ? new AppError('shop_closed', 'No orders here now') : error;
    });
    const waiting = await tx.salesOrder.count({
      where: { tenantId, partyId: party.id, kind: 'request', isClosed: false, isCancelled: false, salesOrder_quotation: { none: { isCancelled: false } } },
    });
    if (waiting >= MAX_WAITING) throw new AppError('too_many_waiting', 'Too many orders are waiting');
    await saveCart(ctx, { ...input, kind: 'request', partyId: party.id });
    const { total } = await tx.salesOrder.findUniqueOrThrow({ where: { tenantId_id: { tenantId, id: input.id } } });
    await notify(tx, tenantId, await membersWith(tx, 'sales_orders.post'), 'order_request', { name: party.name, amount: total.toFixed(2) });
  });

