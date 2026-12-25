import {
  decimal,
  type DocumentQuery,
  type EntryRole,
  type MakeGoods,
  Money,
  type OrderEntry,
  type ProductionEntry,
  type RecipeKind,
} from '@erp/shared';
import { v7 as uuidv7 } from 'uuid';
import { defineCommand } from '../../kernel/approvals.ts';
import { type Ctx, fromDate, invalid, toDate } from '../../kernel/context.ts';
import { headOf, listDocuments, money, plain, shareOf, sql } from '../../kernel/documents.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { issueNumber } from '../../kernel/numbering.ts';
import { postJournalIfAny } from '../accounting/index.ts';
import { batchFor, type BatchInput, chooseBatches, lockItems, type Move, type PlannedStock, planStock, undoPosted } from '../inventory/index.ts';
import { readItemLines, readWarehouse } from '../masters/index.ts';
import { countAsUsed } from './job-work.ts';
import { scale } from './need.ts';
import { currentRecipe } from './recipes.ts';
import { assertOn } from './settings.ts';

/**
 * Everything that production does to stock and to the accounts (rules M1 to M6 in docs/design/03-posting-rules.md).
 * Materials go into work in progress at their average cost, and finished goods take it out again.
 *
 * Locks are taken in this order: the production order, all items sorted by id, the number series.
 */

type Decimal = ReturnType<typeof decimal>;
const ZERO = decimal('0');
const least = (a: Money, b: Money) => (a.compare(b) < 0 ? a : b);
const atLeastZero = (value: Money) => (value.compare(Money.ZERO) < 0 ? Money.ZERO : value);
const worth = (quantity: Decimal | string, rate: string) => Money.round(decimal(quantity).times(rate));

// Reading goods ---------------------------------------------------------------------------

interface Goods {
  id: string;
  name: string;
  trackBatch: boolean;
  trackExpiry: boolean;
}
/** Goods given in their own unit. `path` says where a mistake is. */
async function readOwn<L extends { itemId: string; quantity: string }>({ tx, tenantId }: Ctx, lines: readonly L[], path: string): Promise<(L & { item: Goods })[]> {
  const items = await tx.item.findMany({ where: { tenantId, id: { in: lines.map((line) => line.itemId) }, kind: 'stocked' }, include: { unit: true } });
  return lines.map((line, index) => {
    const item = items.find(({ id }) => id === line.itemId);
    if (!item) throw invalid(`${path}.${index}.itemId`, 'Choose an item');
    if (decimal(line.quantity).decimalPlaces() > item.unit.decimals) throw invalid(`${path}.${index}.quantity`, 'Too many decimals for this unit');
    return { ...line, item };
  });
}

/** Materials that leave stock, at their average cost. Their items must be locked. */
async function takeOut(ctx: Ctx, warehouseId: string, lines: readonly { item: Goods; quantity: string; batchId: string | null }[], date: string) {
  const chosen = await chooseBatches(
    ctx,
    lines.map((line) => ({
      itemId: line.item.id, warehouseId, trackBatch: line.item.trackBatch, batchId: line.item.trackBatch ? line.batchId : null, quantity: line.quantity,
    })),
    date,
  );
  const moves = chosen.map((move) => ({ ...move, lineId: uuidv7() }));
  const plan = await planStock(ctx, moves);
  return { moves, plan, value: Money.sum(plan.values).negate() };
}
type Out = Awaited<ReturnType<typeof takeOut>>;

interface Gain {
  role: Exclude<EntryRole, 'material'>;
  item: Goods;
  quantity: string;
  value: Money;
  batchId: string | null;
}

// Writing ---------------------------------------------------------------------------------

interface Head {
  kind: 'make' | 'apart' | 'order';
  orderId: string | null;
  recipeVersionId: string;
  warehouseId: string;
  date: string;
  notes: string | null;
  work: Money;
  loss: Money;
  lost: string;
  closes: boolean;
  /** Made outside: materials are at this place, and the work is owed to a job worker until their bill comes. */
  jobPlaceId: string | null;
  workerChallan: OrderEntry['workerChallan'];
}
const NOTHING: Pick<Head, 'work' | 'loss' | 'lost' | 'closes' | 'jobPlaceId' | 'workerChallan'> = {
  work: Money.ZERO, loss: Money.ZERO, lost: '0', closes: false, jobPlaceId: null, workerChallan: null,
};

async function writeEntry(ctx: Ctx, head: Head, out: Out, gains: readonly Gain[]): Promise<{ id: string; number: string }> {
  const { tx, tenantId, actor } = ctx;
  const id = uuidv7();
  const ins = gains.map((gain) => ({ ...gain, id: uuidv7() }));
  const sum = (role: Gain['role']) => Money.sum(ins.filter((gain) => gain.role === role).map((gain) => gain.value));
  const [returned, goods, byproducts] = [sum('returned'), sum('product'), sum('byproduct')];
  await tx.productionEntry.create({
    data: {
      id, tenantId, kind: head.kind, orderId: head.orderId, recipeVersionId: head.recipeVersionId, warehouseId: head.warehouseId,
      entryDate: toDate(head.date), notes: head.notes, materialValue: out.value.minus(returned).toString(), workValue: head.work.toString(),
      goodsValue: goods.toString(), byproductValue: byproducts.toString(), lossValue: head.loss.toString(), lostQuantity: head.lost,
      closesOrder: head.closes, workerChallan: head.workerChallan?.number ?? null,
      workerChallanDate: head.workerChallan ? toDate(head.workerChallan.date) : null, createdBy: actor.userId,
    },
  });
  const rows = [
    ...out.moves.map((move, index) => ({
      id: move.lineId, role: 'material', itemId: move.itemId, batchId: move.batchId, quantity: move.quantity,
      value: (out.plan.values[index] ?? Money.ZERO).negate().toString(),
    })),
    ...ins.map((gain) => ({ id: gain.id, role: gain.role, itemId: gain.item.id, batchId: gain.batchId, quantity: gain.quantity, value: gain.value.toString() })),
  ];
  await tx.productionEntryLine.createMany({ data: rows.map((row, index) => ({ ...row, tenantId, entryId: id, lineNo: index + 1 })) });
  const plans: PlannedStock[] = [
    out.plan,
    await planStock(
      ctx,
      ins.map((gain): Move => ({
        kind: 'in', itemId: gain.item.id, warehouseId: (gain.role === 'returned' ? head.jobPlaceId : null) ?? head.warehouseId, batchId: gain.batchId, lineId: gain.id, quantity: gain.quantity, value: gain.value,
      })),
    ),
  ];
  const source = { type: 'production', id } as const;
  const journalId = await postJournalIfAny(ctx, {
    date: head.date,
    source,
    narration: head.notes,
    lines: [
      ...plans.flatMap((plan) => plan.lines),
      { account: 'work_in_progress', debit: out.value },
      { account: 'work_in_progress', credit: returned },
      { account: 'work_in_progress', debit: head.work },
      { account: head.jobPlaceId ? 'goods_received' : 'production_recovered', credit: head.work },
      { account: 'work_in_progress', credit: goods },
      { account: 'work_in_progress', credit: byproducts },
      { account: 'production_loss', debit: head.loss },
      { account: 'work_in_progress', credit: head.loss },
    ],
  });
  for (const plan of plans) await plan.save(source, head.date, journalId);
  const { formatted } = await issueNumber(tx, tenantId, { type: 'production_entry', id, date: head.date });
  return { id, number: formatted };
}

/** The batch that goods get when they come in. */
const batchOf = (ctx: Ctx, item: Goods, batch: BatchInput | null, path: string) => batchFor(ctx, item, batch, path);

// Made or taken apart in one step -----------------------------------------------------------

export async function makeGoods(ctx: Ctx, input: MakeGoods): Promise<{ id: string; number: string }> {
  await assertOn(ctx);
  await readWarehouse(ctx, input.warehouseId);
  const recipe = await currentRecipe(ctx, input.recipeId);
  const [main] = await readItemLines(ctx, [{ itemId: recipe.itemId, unitId: input.unitId, quantity: input.quantity }], { stocked: true });
  if (!main) throw invalid('recipeId', 'Choose a recipe');
  const apart = recipe.kind === 'apart';
  const planned = scale(recipe.version, main.quantity).filter((line) => !decimal(line.needed).isZero());
  const materials = planned.filter((line) => line.role === 'material').map((line) => ({ itemId: line.itemId, quantity: line.needed, batchId: null }));
  const others = planned.filter((line) => line.role !== 'material').map((line) => ({ itemId: line.itemId, quantity: line.needed, batch: null }));

  const used = apart ? [{ item: main.item, quantity: main.quantity, batchId: input.batchId }] : await readOwn(ctx, input.used ?? materials, 'used');
  const gained = await readOwn(ctx, input.gained ?? others, 'gained');
  if (used.length === 0) throw invalid('used', 'Enter what was used');
  if (apart && gained.length === 0) throw invalid('gained', 'Enter what came out');
  if (!apart && used.some((line) => line.item.id === recipe.itemId)) throw invalid('used', 'The finished item cannot be its own material');
  if (new Set(gained.map((line) => line.item.id)).size < gained.length) throw invalid('gained', 'An item can be in the list once');
  const lineOf = (itemId: string) => recipe.version.recipeLine_version.find((line) => line.itemId === itemId && line.role !== 'material');
  for (const [index, line] of gained.entries()) if (!lineOf(line.item.id)) throw invalid(`gained.${index}.itemId`, 'Not in this recipe');

  // One entry cannot both take an item and give it: its average cost would depend on which came first.
  if (!apart && gained.some((line) => used.some(({ item }) => item.id === line.item.id))) throw invalid('used', 'This comes out as a by-product');

  await lockItems(ctx, [main.item.id, ...used.map((line) => line.item.id), ...gained.map((line) => line.item.id)]);
  const out = await takeOut(ctx, input.warehouseId, used, input.date);
  const head = {
    ...NOTHING, kind: recipe.kind as RecipeKind, orderId: null, recipeVersionId: recipe.version.id, warehouseId: input.warehouseId,
    date: input.date, notes: input.notes,
  };
  const batchIds: (string | null)[] = [];
  for (const [index, line] of gained.entries()) batchIds.push(await batchOf(ctx, line.item, line.batch, `gained.${index}`));

  if (apart) {
    // The cost goes to the parts by their shares. When a part did not come out, the others carry its share.
    const shares = gained.map((line) => decimal(lineOf(line.item.id)?.share?.toFixed() ?? '0'));
    const all = shares.reduce((sum, share) => sum.plus(share), ZERO);
    let left = out.value;
    const gains = gained.map((line, index): Gain => {
      const share = all.isZero() ? ZERO : (shares[index] ?? ZERO).dividedBy(all);
      const value = index === gained.length - 1 ? left : least(left, Money.round(decimal(out.value.toString()).times(share)));
      left = left.minus(value);
      return { role: 'product', item: line.item, quantity: line.quantity, value, batchId: batchIds[index] ?? null };
    });
    return writeEntry(ctx, head, out, gains);
  }

  const work = worth(main.quantity, recipe.version.workRate?.toFixed() ?? '0');
  const gains = gained.map((line, index): Gain => ({
    role: 'byproduct', item: line.item, quantity: line.quantity, value: worth(line.quantity, lineOf(line.item.id)?.rate?.toFixed() ?? '0'), batchId: batchIds[index] ?? null,
  }));
  const rest = out.value.plus(work).minus(Money.sum(gains.map((gain) => gain.value)));
  if (rest.compare(Money.ZERO) < 0) throw tooHigh();
  gains.push({ role: 'product', item: main.item, quantity: main.quantity, value: rest, batchId: await batchOf(ctx, main.item, input.batch, 'made') });
  return writeEntry(ctx, { ...head, work }, out, gains);
}
const tooHigh = () => new AppError('byproducts_too_high', 'The by-products are worth more than the materials');

// For an order ------------------------------------------------------------------------------

/** Holds the order still until commit. */
export async function lockOrder({ tx, tenantId }: Ctx, id: string) {
  await tx.$queryRaw`SELECT 1 FROM production_order WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid FOR UPDATE`;
  const order = await tx.productionOrder.findUnique({
    where: { tenantId_id: { tenantId, id } },
    include: { item: true, productionOrderLine_order: { orderBy: { lineNo: 'asc' } } },
  });
  if (!order) throw notFound();
  return order;
}
const stage = () => new AppError('production_stage', 'This order is at another stage');

export const liveEntries = ({ tx, tenantId }: Ctx, orderId: string) =>
  tx.productionEntry.findMany({
    where: { tenantId, orderId, isCancelled: false },
    include: { productionEntryLine_entry: { orderBy: { lineNo: 'asc' } } },
    // Ids are made in the order of time.
    orderBy: { id: 'asc' },
  });

/** What was used less what came back, by item and batch. */
export function netUsed(entries: Awaited<ReturnType<typeof liveEntries>>) {
  const net = new Map<string, { itemId: string; batchId: string | null; quantity: Decimal; value: Money }>();
  for (const line of entries.flatMap((entry) => entry.productionEntryLine_entry)) {
    if (line.role !== 'material' && line.role !== 'returned') continue;
    const key = `${line.itemId}|${line.batchId}`;
    const at = net.get(key) ?? { itemId: line.itemId, batchId: line.batchId, quantity: ZERO, value: Money.ZERO };
    const [quantity, value] = [decimal(plain(line.quantity)), money(line.value)];
    const back = line.role === 'returned';
    net.set(key, { ...at, quantity: back ? at.quantity.minus(quantity) : at.quantity.plus(quantity), value: back ? at.value.minus(value) : at.value.plus(value) });
  }
  return net;
}
export const madeSoFar = (entries: Awaited<ReturnType<typeof liveEntries>>, role: 'product' | 'byproduct', itemId: string) =>
  entries
    .flatMap((entry) => entry.productionEntryLine_entry)
    .filter((line) => line.role === role && line.itemId === itemId)
    .reduce((sum, line) => sum.plus(plain(line.quantity)), ZERO);
export const inWork = (entry: { materialValue: Fixed; workValue: Fixed; goodsValue: Fixed; byproductValue: Fixed; lossValue: Fixed }) =>
  money(entry.materialValue).plus(money(entry.workValue)).minus(money(entry.goodsValue)).minus(money(entry.byproductValue)).minus(money(entry.lossValue));
interface Fixed {
  toFixed: (digits: number) => string;
}

/** Works out one entry of an order without writing anything, so that its loss is known before it is posted. */
async function planEntry(ctx: Ctx, input: OrderEntry) {
  const { tx, tenantId } = ctx;
  await assertOn(ctx);
  const order = await lockOrder(ctx, input.orderId);
  if (order.status !== 'released' && order.status !== 'started') throw stage();
  if (input.workerChallan && !order.jobPlaceId) throw invalid('workerChallan.number', 'These goods are made here');
  const entries = await liveEntries(ctx, order.id);
  const [last] = entries.map((entry) => fromDate(entry.entryDate)).sort().reverse();
  if (input.date < (last ?? fromDate(order.orderDate))) throw invalid('date', 'Before the order or its last entry');

  const used = await readOwn(ctx, input.used, 'used');
  const returned = await readOwn(ctx, input.returned, 'returned');
  const byproducts = await readOwn(ctx, input.byproducts, 'byproducts');
  const [made] = await readOwn(ctx, input.made ? [{ itemId: order.itemId, ...input.made }] : [], 'made');
  await readOwn(ctx, input.lost ? [{ itemId: order.itemId, quantity: input.lost }] : [], 'lost');
  const planOf = (role: string) => order.productionOrderLine_order.filter((line) => line.role === role);
  const byproductIds = new Set(planOf('byproduct').map((line) => line.itemId));
  for (const [index, { itemId }] of used.entries()) {
    if (itemId === order.itemId || byproductIds.has(itemId)) throw invalid(`used.${index}.itemId`, 'This comes out of the order');
  }
  for (const [index, { itemId }] of byproducts.entries()) if (!byproductIds.has(itemId)) throw invalid(`byproducts.${index}.itemId`, 'Not in this order');
  if (new Set(byproducts.map((line) => line.itemId)).size < byproducts.length) throw invalid('byproducts', 'An item can be in the list once');

  await lockItems(ctx, [order.itemId, ...[...used, ...returned, ...byproducts, ...planOf('material')].map((line) => line.itemId)]);
  const out = await takeOut(ctx, order.jobPlaceId ?? order.warehouseId, used, input.date);

  // What comes back is worth what it was when it went in.
  const net = netUsed(entries);
  const gains: Gain[] = returned.map((line, index) => {
    const at = net.get(`${line.itemId}|${line.batchId}`);
    if (!at || decimal(line.quantity).greaterThan(at.quantity)) {
      throw new AppError('more_than_used', 'More than was used', [{ path: line.item.name, message: at?.quantity.toFixed() ?? '0' }, { path: `returned.${index}.quantity`, message: 'Too much' }]);
    }
    const value = shareOf(at, { quantity: ZERO, value: Money.ZERO }, decimal(line.quantity));
    net.set(`${line.itemId}|${line.batchId}`, { ...at, quantity: at.quantity.minus(line.quantity), value: at.value.minus(value) });
    return { role: 'returned', item: line.item, quantity: line.quantity, value, batchId: line.batchId };
  });
  for (const [index, move] of out.moves.entries()) {
    const at = net.get(`${move.itemId}|${move.batchId}`) ?? { itemId: move.itemId, batchId: move.batchId, quantity: ZERO, value: Money.ZERO };
    net.set(`${move.itemId}|${move.batchId}`, { ...at, quantity: at.quantity.plus(move.quantity), value: at.value.minus(out.plan.values[index] ?? Money.ZERO) });
  }
  if (made && entries.length === 0 && out.moves.length === 0) throw new AppError('production_no_materials', 'Enter the materials first');

  const rate = order.workRate?.toFixed() ?? '0';
  const work = made ? worth(made.quantity, rate) : Money.ZERO;
  const before = Money.sum(entries.map(inWork));
  let rest = before.plus(out.value).minus(Money.sum(gains.map((gain) => gain.value))).plus(work);
  const rateOf = (itemId: string) => planOf('byproduct').find((line) => line.itemId === itemId)?.rate?.toFixed() ?? '0';
  const extras = byproducts.map((line): Gain & { batch: BatchInput | null } => ({
    role: 'byproduct', item: line.item, quantity: line.quantity, value: worth(line.quantity, rateOf(line.itemId)), batchId: null, batch: line.batch,
  }));
  rest = rest.minus(Money.sum(extras.map((gain) => gain.value)));
  if (extras.length > 0 && rest.compare(Money.ZERO) < 0) throw tooHigh();

  let goods = Money.ZERO;
  if (made && input.close) {
    // All that is left goes to the last goods, except the part of the spoiled ones.
    const all = decimal(made.quantity).plus(input.lost ?? '0');
    goods = atLeastZero(shareOf({ quantity: all, value: rest }, { quantity: ZERO, value: Money.ZERO }, decimal(made.quantity)));
  } else if (made) {
    // Their part of what the rest of the order will cost: what is in work now and what is still to come.
    const toMake = decimal(plain(order.quantity)).minus(madeSoFar(entries, 'product', order.itemId));
    const quantity = decimal(made.quantity);
    const costs = await tx.itemCost.findMany({ where: { tenantId, itemId: { in: planOf('material').map((line) => line.itemId) } } });
    const usedOf = (itemId: string) => [...net.values()].filter((at) => at.itemId === itemId).reduce((sum, at) => sum.plus(at.quantity), ZERO);
    const madeOf = (itemId: string) =>
      madeSoFar(entries, 'byproduct', itemId).plus(byproducts.find((line) => line.itemId === itemId)?.quantity ?? '0');
    const open = (planned: Decimal, done: Decimal) => (done.greaterThan(planned) ? ZERO : planned.minus(done));
    let expected = rest.plus(worth(open(toMake, quantity), rate));
    for (const line of planOf('material')) {
      const cost = costs.find((row) => row.itemId === line.itemId)?.lastRate.toFixed() ?? '0';
      expected = expected.plus(worth(open(decimal(plain(line.quantity)), usedOf(line.itemId)), cost));
    }
    for (const line of planOf('byproduct')) expected = expected.minus(worth(open(decimal(plain(line.quantity)), madeOf(line.itemId)), rateOf(line.itemId)));
    const share = quantity.greaterThanOrEqualTo(toMake) ? expected : Money.round(decimal(expected.toString()).times(quantity).dividedBy(toMake));
    goods = atLeastZero(least(share, rest));
  }
  const loss = input.close ? rest.minus(goods) : Money.ZERO;
  return { order, out, gains, extras, made, goods, work, loss };
}

export async function addEntry(ctx: Ctx, input: OrderEntry): Promise<{ id: string; number: string }> {
  const { tx, tenantId } = ctx;
  const plan = await planEntry(ctx, input);
  const { order, made } = plan;
  const gains = [...plan.gains];
  for (const [index, { batch, ...gain }] of plan.extras.entries()) gains.push({ ...gain, batchId: await batchOf(ctx, gain.item, batch, `byproducts.${index}`) });
  if (made) {
    gains.push({ role: 'product', item: made.item, quantity: made.quantity, value: plan.goods, batchId: await batchOf(ctx, made.item, made.batch, 'made') });
  }
  if (order.status === 'released') await moveOrder(ctx, order.id, 'started');
  const result = await writeEntry(
    ctx,
    {
      kind: 'order', orderId: order.id, recipeVersionId: order.recipeVersionId, warehouseId: order.warehouseId, date: input.date, notes: input.notes,
      work: plan.work, loss: plan.loss, lost: input.lost ?? '0', closes: input.close, jobPlaceId: order.jobPlaceId, workerChallan: input.workerChallan,
    },
    plan.out,
    gains,
  );
  if (order.jobPlaceId) {
    await countAsUsed(ctx, {
      entryId: result.id, orderId: order.id, placeId: order.jobPlaceId, warehouseId: order.warehouseId, date: input.date,
      used: plan.out.moves.map((move) => ({ itemId: move.itemId, batchId: move.batchId ?? null, quantity: move.quantity })),
      returned: plan.gains.map((gain) => ({ itemId: gain.item.id, batchId: gain.batchId, quantity: gain.quantity })),
    });
  }
  if (input.close) await tx.productionOrder.update({ where: { tenantId_id: { tenantId, id: order.id } }, data: { status: 'closed', rowVersion: { increment: 1 } } });
  return result;
}

export async function moveOrder({ tx, tenantId }: Ctx, id: string, status: 'released' | 'started' | 'cancelled'): Promise<void> {
  await tx.productionOrder.update({ where: { tenantId_id: { tenantId, id } }, data: { status, rowVersion: { increment: 1 } } });
}

/** Writing off a large loss needs a second person, as with goods that are missing or broken. */
export const entryCommand = defineCommand<OrderEntry>({
  type: 'production_entry',
  postPermission: () => 'production.manage',
  approvePermission: () => 'stock.approve',
  triggers: async (input, ctx) => {
    if (!input.close) return [];
    const { loss } = await planEntry(ctx, input);
    return loss.compare(Money.ZERO) > 0 ? [{ trigger: 'stock_adjustment', amount: loss.toString() }] : [];
  },
  summary: async (input, ctx) => {
    const { order, loss } = await planEntry(ctx, input);
    return { amount: loss.toString(), date: input.date, name: order.item.name, text: input.notes };
  },
  post: (input, ctx) => addEntry(ctx, input),
});

// Cancelling --------------------------------------------------------------------------------

/** Entries of an order are cancelled from the last one back, because each one's cost follows from those before. */
export async function cancelEntry(ctx: Ctx, id: string, input: { date: string; reason: string }): Promise<void> {
  const { tx, tenantId } = ctx;
  const key = { tenantId_id: { tenantId, id } };
  const seen = await tx.productionEntry.findUnique({ where: key });
  if (!seen) throw notFound();
  const order = seen.orderId ? await lockOrder(ctx, seen.orderId) : null;
  await tx.$queryRaw`SELECT 1 FROM production_entry WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid FOR UPDATE`;
  const entry = await tx.productionEntry.findUniqueOrThrow({ where: key });
  if (entry.isCancelled) throw new AppError('already_reversed', 'This is already cancelled');
  if (input.date < fromDate(entry.entryDate)) throw invalid('date', 'Before the original date');
  const entries = order ? await liveEntries(ctx, order.id) : [];
  if (order && entries.at(-1)?.id !== id) throw new AppError('has_later_documents', 'Cancel the later entries first');
  await undoPosted(ctx, 'production', id, input);
  await tx.productionEntry.update({ where: key, data: { isCancelled: true } });
  if (!order) return;
  if (order.status === 'closed') await moveOrder(ctx, order.id, 'started');
  if (entries.length === 1) await moveOrder(ctx, order.id, 'released');
}

// Reading -----------------------------------------------------------------------------------

export const listEntries = (ctx: Ctx, query: DocumentQuery) =>
  listDocuments(
    ctx,
    query,
    sql`SELECT e.id, NULL::uuid AS party_id, e.entry_date AS date, i.name, r.name AS reference, e.material_value AS total,
        CASE WHEN e.is_cancelled THEN 'cancelled' ELSE 'posted' END AS state
      FROM production_entry e
      JOIN recipe_version v ON v.tenant_id = e.tenant_id AND v.id = e.recipe_version_id
      JOIN recipe r ON r.tenant_id = v.tenant_id AND r.id = v.recipe_id
      JOIN item i ON i.tenant_id = r.tenant_id AND i.id = r.item_id
      WHERE e.tenant_id = ${ctx.tenantId}::uuid AND e.order_id IS NULL`,
    { showTotal: ctx.permissions.has('costs.view') },
  );

export async function readEntries(ctx: Ctx, where: { id: string } | { orderId: string }): Promise<ProductionEntry[]> {
  const { tx, tenantId, permissions } = ctx;
  const rows = await tx.productionEntry.findMany({
    where: { tenantId, ...where },
    include: {
      warehouse: true,
      recipeVersion: { include: { recipe: true } },
      productionEntryLine_entry: { include: { item: { include: { unit: true } }, batch: true }, orderBy: { lineNo: 'asc' } },
    },
    orderBy: { id: 'asc' },
  });
  const sees = permissions.has('costs.view');
  const orderIds = [...new Set(rows.flatMap((row) => row.orderId ?? []))];
  const orders = await tx.documentNumber.findMany({ where: { tenantId, documentId: { in: orderIds } } });
  const result: ProductionEntry[] = [];
  for (const row of rows) {
    result.push({
      ...(await headOf(ctx, row)),
      date: fromDate(row.entryDate),
      notes: row.notes,
      state: row.isCancelled ? 'cancelled' : 'posted',
      kind: row.kind as ProductionEntry['kind'],
      warehouse: row.warehouse.name,
      recipe: row.recipeVersion.recipe.name,
      order: row.orderId ? { id: row.orderId, number: orders.find((n) => n.documentId === row.orderId)?.formatted ?? null } : null,
      closesOrder: row.closesOrder,
      workerChallan: row.workerChallan && row.workerChallanDate ? { number: row.workerChallan, date: fromDate(row.workerChallanDate) } : null,
      lostQuantity: plain(row.lostQuantity),
      lines: row.productionEntryLine_entry.map((line) => ({
        id: line.id, role: line.role as EntryRole, itemId: line.itemId, item: line.item.name, unit: line.item.unit.code, batchId: line.batchId,
        batch: line.batch?.batchNumber ?? null, quantity: plain(line.quantity), value: sees ? line.value.toFixed(2) : null,
      })),
      cost: sees
        ? {
            materials: row.materialValue.toFixed(2), work: row.workValue.toFixed(2), goods: row.goodsValue.toFixed(2),
            byproducts: row.byproductValue.toFixed(2), loss: row.lossValue.toFixed(2),
          }
        : null,
    });
  }
  return result;
}

export async function getEntry(ctx: Ctx, id: string): Promise<ProductionEntry> {
  const [entry] = await readEntries(ctx, { id });
  if (!entry) throw notFound();
  return entry;
}
