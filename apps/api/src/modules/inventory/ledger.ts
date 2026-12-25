import { type CalendarDate, decimal, Money, type StockSource } from '@erp/shared';
import { AppError } from '../../kernel/errors.ts';
import { type Ctx, fromDate, toDate } from '../../kernel/context.ts';
import type { PostLine } from '../accounting/index.ts';

/**
 * The only way to move stock. Weighted average for the whole company, in posting order
 * (docs/adr/0006-inventory-costing.md). Totals are kept by a database trigger, which also refuses
 * stock below zero whatever this file does.
 */

type Decimal = ReturnType<typeof decimal>;
const ZERO = decimal('0');

export interface Place {
  itemId: string;
  warehouseId: string;
  batchId: string | null;
  /** The document line, if there is one. */
  lineId?: string | null;
}
export type Move = Place &
  (
    | { kind: 'in'; quantity: string; value: Money }
    /** Comes in at the present average, or the last one known. */
    | { kind: 'in_average'; quantity: string }
    /** Leaves at the present average. */
    | { kind: 'out'; quantity: string }
    /** Leaves at the value it came in at, when a receipt is cancelled. */
    | { kind: 'out_exact'; quantity: string; value: Money; reversesId: string }
    | { kind: 'back'; quantity: string; value: Money; reversesId: string }
    /** Changes the value of goods billed at another price than they were received at. */
    | { kind: 'revalue'; quantity: string; value: Money; reversesId?: string }
  );
interface Movement extends Place {
  quantity: Decimal;
  value: Money;
  reversesId?: string | undefined;
}

export interface PlannedStock {
  /** Value change caused by each move, in the order given, corrections left out. */
  values: Money[];
  /** Ledger lines for the stock account and, where costs could not stay in stock, the price difference. */
  lines: PostLine[];
  /** Total change of the stock account. */
  total: Money;
  /** For a cancelled document: what must be posted besides the mirror image of its entry. */
  corrections: PostLine[];
  save: (source: { type: StockSource; id: string }, date: CalendarDate, journalId: string | null) => Promise<void>;
}

export async function planStock(ctx: Ctx, moves: readonly Move[]): Promise<PlannedStock> {
  const { tx, tenantId, actor } = ctx;
  const ids = [...new Set(moves.map((move) => move.itemId))];
  const rows =
    ids.length === 0
      ? []
      : await tx.$queryRaw<{ item_id: string; quantity: string; value: string; last_rate: string }[]>`
          SELECT item_id, quantity::text, value::text, last_rate::text FROM lock_item_costs(${ids}::uuid[])`;
  const state = new Map(
    rows.map((row) => [row.item_id, { q: decimal(row.quantity), v: Money.of(row.value), rate: decimal(row.last_rate) }]),
  );
  await checkAvailable(ctx, moves);

  const movements: Movement[] = [];
  const values: Money[] = [];
  let difference = Money.ZERO;
  let corrected = Money.ZERO;
  for (const { kind, quantity: text, ...rest } of moves) {
    const at = state.get(rest.itemId);
    if (!at) throw new Error('Unknown item');
    const place: Place = { itemId: rest.itemId, warehouseId: rest.warehouseId, batchId: rest.batchId, lineId: rest.lineId ?? null };
    const quantity = decimal(text);
    const given = 'value' in rest ? rest.value : Money.ZERO;
    const reverses = 'reversesId' in rest && rest.reversesId ? { reversesId: rest.reversesId } : { reversesId: undefined };
    const add = (change: Decimal, value: Money, extra: { reversesId?: string | undefined } = {}) => {
      if (change.isZero() && value.isZero()) return;
      movements.push({ ...place, quantity: change, value, ...extra });
      at.q = at.q.plus(change);
      at.v = at.v.plus(value);
      if (at.q.isPositive() && !at.q.isZero()) at.rate = decimal(at.v.toString()).dividedBy(at.q);
    };
    /** Moves money between stock and the price difference, so what is left has a sensible value. */
    const settle = (target: Money) => {
      const change = target.minus(at.v);
      add(ZERO, change);
      corrected = corrected.plus(change);
      difference = difference.minus(change);
    };
    switch (kind) {
      case 'in':
      case 'in_average':
      case 'back': {
        const value = kind === 'in_average' ? Money.round(at.rate.times(quantity)) : given;
        const before = { ...at };
        values.push(value);
        add(quantity, value, reverses);
        if (before.q.isNegative()) {
          // Goods were sent out before they came in. What is left is worth what this receipt cost.
          settle(
            at.q.isNegative() || at.q.isZero()
              ? Money.round(decimal(before.v.toString()).times(at.q).dividedBy(before.q))
              : Money.round(decimal(value.toString()).times(at.q).dividedBy(quantity)),
          );
        }
        break;
      }
      case 'out': {
        const enough = at.q.greaterThanOrEqualTo(quantity) && !at.q.isZero();
        const value = enough
          ? at.q.equals(quantity)
            ? at.v
            : Money.round(decimal(at.v.toString()).times(quantity).dividedBy(at.q))
          : at.q.isPositive()
            ? at.v.plus(Money.round(at.rate.times(quantity.minus(at.q))))
            : Money.round(at.rate.times(quantity));
        values.push(value.negate());
        add(quantity.negated(), value.negate());
        break;
      }
      case 'out_exact': {
        const before = { ...at };
        values.push(given.negate());
        add(quantity.negated(), given.negate(), reverses);
        if (at.q.isZero()) settle(Money.ZERO);
        else if (at.q.isNegative()) {
          if (at.v.compare(Money.ZERO) > 0) settle(Money.round(at.rate.times(at.q)));
        } else if (at.v.compare(Money.ZERO) < 0) {
          settle(Money.round(decimal(before.v.toString()).times(at.q).dividedBy(before.q)));
        }
        break;
      }
      case 'revalue': {
        // Only the share still in stock can carry the change; the rest belongs to goods already sold.
        const held = at.q.isNegative() ? ZERO : at.q.lessThan(quantity) ? at.q : quantity;
        let share = Money.round(decimal(given.toString()).times(held).dividedBy(quantity));
        if (reverses.reversesId) {
          const before = at.v;
          values.push(given);
          add(ZERO, given, reverses);
          const target = before.plus(share);
          settle(at.q.isPositive() && !at.q.isZero() && target.compare(Money.ZERO) < 0 ? Money.ZERO : target);
          break;
        }
        if (at.v.plus(share).compare(Money.ZERO) < 0) share = at.v.negate();
        values.push(share);
        add(ZERO, share, reverses);
        difference = difference.plus(given.minus(share));
        break;
      }
    }
  }

  const total = Money.sum(movements.map((movement) => movement.value));
  return {
    values,
    total,
    lines: [
      { account: 'inventory', debit: total },
      { account: 'purchase_difference', debit: difference },
    ],
    corrections: [
      { account: 'inventory', debit: corrected },
      { account: 'purchase_difference', credit: corrected },
    ],
    save: async (source, date, journalId) => {
      await tx.stockMovement.createMany({
        data: movements.map(({ quantity, value, lineId, ...movement }) => ({
          ...movement,
          reversesId: movement.reversesId ?? null,
          tenantId,
          effectiveDate: toDate(date),
          quantity: quantity.toFixed(),
          value: value.toString(),
          sourceType: source.type,
          sourceId: source.id,
          sourceLineId: lineId ?? null,
          journalId,
          createdBy: actor.userId,
        })),
      });
    },
  };
}

/** Says which item is short and how much is there, which the database cannot say as clearly. */
async function checkAvailable(ctx: Ctx, moves: readonly Move[]): Promise<void> {
  const { tx, tenantId } = ctx;
  const out = moves.filter((move) => move.kind === 'out' || move.kind === 'out_exact');
  if (out.length === 0) return;
  const setting = await tx.inventorySetting.findUniqueOrThrow({ where: { tenantId } });
  if (setting.allowNegativeStock) return;
  const key = (p: Place) => `${p.itemId}|${p.warehouseId}|${p.batchId}`;
  const net = new Map<string, { move: Move; wanted: Decimal }>();
  for (const move of moves) {
    if (move.kind === 'revalue') continue;
    const wanted = decimal(move.quantity).times(move.kind.startsWith('out') ? '1' : '-1');
    const seen = net.get(key(move));
    net.set(key(move), { move, wanted: seen ? seen.wanted.plus(wanted) : wanted });
  }
  const positions = await tx.stockPosition.findMany({
    where: { tenantId, itemId: { in: out.map((move) => move.itemId) } },
  });
  const held = new Map(positions.map((p) => [key(p), decimal(p.quantity.toFixed())]));
  const short = [...net.values()].filter(({ move, wanted }) => wanted.greaterThan(held.get(key(move)) ?? ZERO));
  if (short.length === 0) return;
  throw await notEnough(ctx, short.map(({ move }) => ({ itemId: move.itemId, there: held.get(key(move)) ?? ZERO })));
}

async function notEnough({ tx, tenantId }: Ctx, short: { itemId: string; there: Decimal }[]): Promise<AppError> {
  const items = await tx.item.findMany({
    where: { tenantId, id: { in: short.map((s) => s.itemId) } },
    include: { unit: true },
  });
  return new AppError(
    'not_enough_stock',
    'Not enough stock',
    short.slice(0, 10).map(({ itemId, there }) => {
      const item = items.find((i) => i.id === itemId);
      return { path: item?.name ?? '', message: `${there.toFixed()} ${item?.unit.code ?? ''}`.trim() };
    }),
  );
}

/** The moves that undo a document. */
export async function movesToUndo(
  { tx, tenantId }: Ctx,
  source: { type: StockSource; id: string },
  /** Goods behind a change of value, by document line. */
  quantities: ReadonlyMap<string, string> = new Map(),
): Promise<Move[]> {
  const rows = await tx.stockMovement.findMany({
    where: { tenantId, sourceType: source.type, sourceId: source.id, reversesId: null },
    orderBy: { seq: 'desc' },
  });
  const undone = new Set(
    (await tx.stockMovement.findMany({ where: { tenantId, reversesId: { in: rows.map((row) => row.id) } } })).map(
      (row) => row.reversesId,
    ),
  );
  // A change of value went to the goods that were there then, so that many goods give it back.
  const held = new Map(
    (
      await tx.$queryRaw<{ id: string; held: string }[]>`
        SELECT r.id, (SELECT coalesce(sum(m.quantity), 0) FROM stock_movement m
          WHERE m.tenant_id = r.tenant_id AND m.item_id = r.item_id AND m.seq < r.seq)::text AS held
        FROM stock_movement r WHERE r.tenant_id = ${tenantId}::uuid AND r.quantity = 0
          AND r.id = ANY (${rows.map((row) => row.id)}::uuid[])`
    ).map((row) => [row.id, decimal(row.held)]),
  );
  return rows
    .filter((row) => !undone.has(row.id))
    .map((row): Move => {
      const place = { itemId: row.itemId, warehouseId: row.warehouseId, batchId: row.batchId, lineId: row.sourceLineId, reversesId: row.id };
      const quantity = decimal(row.quantity.toFixed());
      const value = Money.of(row.value.toFixed(2));
      if (quantity.isZero()) {
        const then = held.get(row.id) ?? ZERO;
        const billed = decimal(quantities.get(row.sourceLineId ?? '') ?? then.toFixed());
        const share = then.lessThan(billed) ? then : billed;
        return { ...place, kind: 'revalue', quantity: share.greaterThan(0) ? share.toFixed() : '1', value: value.negate() };
      }
      return quantity.isNegative()
        ? { ...place, kind: 'back', quantity: quantity.negated().toFixed(), value: value.negate() }
        : { ...place, kind: 'out_exact', quantity: quantity.toFixed(), value };
    });
}

export interface BatchInput {
  number: string;
  expiryDate: string | null;
  mrp: string | null;
}

/** Finds the batch, or adds it the first time its goods arrive. */
export async function batchFor(
  { tx, tenantId, actor }: Ctx,
  item: { id: string; trackBatch: boolean; trackExpiry: boolean },
  batch: BatchInput | null,
  path: string,
): Promise<string | null> {
  if (!item.trackBatch) return null;
  const fail = (field: string) =>
    new AppError('validation_failed', 'Batch details are missing', [{ path: `${path}.batch.${field}`, message: 'Fill this in' }]);
  if (!batch) throw fail('number');
  const known = await tx.batch.findUnique({
    where: { tenantId_itemId_batchNumber: { tenantId, itemId: item.id, batchNumber: batch.number } },
  });
  if (known) {
    // The same number with another date is a typing mistake, or another batch.
    if (batch.expiryDate && known.expiryDate && fromDate(known.expiryDate) !== batch.expiryDate) throw fail('expiryDate');
    return known.id;
  }
  if (item.trackExpiry && !batch.expiryDate) throw fail('expiryDate');
  const { id } = await tx.batch.create({
    data: {
      tenantId,
      itemId: item.id,
      batchNumber: batch.number,
      expiryDate: batch.expiryDate ? toDate(batch.expiryDate) : null,
      mrp: batch.mrp,
      createdBy: actor.userId,
    },
  });
  return id;
}

export interface Wanted {
  itemId: string;
  warehouseId: string;
  trackBatch: boolean;
  batchId: string | null;
  quantity: string;
  lineId?: string | null;
}

/** Chooses batches for goods going out: the ones that expire first, never one that has expired or is kept for an order. */
export async function chooseBatches(ctx: Ctx, lines: readonly Wanted[], date: CalendarDate): Promise<Move[]> {
  const { tx, tenantId } = ctx;
  const open = lines.filter((line) => line.trackBatch && !line.batchId);
  const positions = open.length
    ? await tx.stockPosition.findMany({
        where: { tenantId, itemId: { in: open.map((line) => line.itemId) }, quantity: { gt: 0 }, batchId: { not: null } },
        include: { batch: true },
      })
    : [];
  const kept = new Map(
    positions.length
      ? (
          await tx.$queryRaw<{ id: string; kept: string }[]>`
            SELECT id, kept_for_orders(tenant_id, item_id, warehouse_id, batch_id)::text AS kept FROM stock_position
            WHERE tenant_id = ${tenantId}::uuid AND id = ANY(${positions.map((p) => p.id)}::uuid[])`
        ).map((row) => [row.id, row.kept])
      : [],
  );
  const left = positions
    .map((p) => ({ ...p, free: decimal(p.quantity.toFixed()).minus(kept.get(p.id) ?? '0'), expiry: p.batch?.expiryDate ? fromDate(p.batch.expiryDate) : '9999' }))
    .filter((p) => p.expiry >= date && p.free.greaterThan(0))
    .sort((a, b) => a.expiry.localeCompare(b.expiry) || a.id.localeCompare(b.id));
  const short: { line: Wanted; there: Decimal }[] = [];
  const moves = lines.flatMap((line): Move[] => {
    const place = { itemId: line.itemId, warehouseId: line.warehouseId, lineId: line.lineId ?? null };
    if (!line.trackBatch) return [{ ...place, kind: 'out', batchId: null, quantity: line.quantity }];
    if (line.batchId) return [{ ...place, kind: 'out', batchId: line.batchId, quantity: line.quantity }];
    let wanted = decimal(line.quantity);
    const moves: Move[] = [];
    for (const position of left) {
      if (wanted.isZero()) break;
      if (position.itemId !== line.itemId || position.warehouseId !== line.warehouseId || position.free.isZero()) continue;
      const take = position.free.lessThan(wanted) ? position.free : wanted;
      moves.push({ ...place, kind: 'out', batchId: position.batchId, quantity: take.toFixed() });
      position.free = position.free.minus(take);
      wanted = wanted.minus(take);
    }
    if (!wanted.isZero()) short.push({ line, there: decimal(line.quantity).minus(wanted) });
    return moves;
  });
  if (short.length > 0) throw await notEnough(ctx, short.map(({ line, there }) => ({ itemId: line.itemId, there })));
  return moves;
}
