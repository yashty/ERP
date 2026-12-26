import {
  type BillDraft,
  type BillPhoto,
  type BillPhotoList,
  type BillReader,
  dateSchema,
  decimal,
  isGstin,
  moneySchema,
  percentSchema,
  type PhotoLine,
  type PhotoProblem,
  priceSchema,
  quantitySchema,
  todayInIndia,
} from '@erp/shared';
import { v7 as uuidv7 } from 'uuid';
import type { z } from 'zod';
import { config } from '../../kernel/config.ts';
import { type Ctx, invalid } from '../../kernel/context.ts';
import type { Actor, Tx } from '../../kernel/db.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { emit } from '../../kernel/outbox.ts';
import { reportError } from '../../kernel/report-error.ts';
import { listRegistrations, readParty, readUnit, stale } from '../masters/index.ts';
import { type BillText, billTextSchema, CannotRead, readBillPhoto, readerReady } from './reader.ts';

/**
 * From a photo to a bill that a person checks. Nothing here writes to the books: the person saves the bill
 * through the usual form, with the usual checks and approvals (docs/adr/0026-upi-and-bill-photos.md).
 */

export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const MAX_LINES = 200;
type Company = Pick<Ctx, 'tx' | 'tenantId'>;

export async function getBillReader({ tx, tenantId }: Company): Promise<BillReader> {
  const setting = await tx.billReaderSetting.findUnique({ where: { tenantId } });
  const monthStart = new Date(`${todayInIndia().slice(0, 7)}-01T00:00:00+05:30`);
  return {
    isConnected: readerReady(),
    isEnabled: readerReady() && (setting?.isEnabled ?? false),
    used: await tx.billPhoto.count({ where: { tenantId, createdAt: { gte: monthStart } } }),
    limit: config.BILL_READER_MONTHLY_LIMIT,
    rowVersion: setting?.rowVersion ?? 0,
  };
}

export async function updateBillReader(ctx: Ctx, { isEnabled, rowVersion }: { isEnabled: boolean; rowVersion: number }): Promise<BillReader> {
  const { tx, tenantId, actor } = ctx;
  if (isEnabled && !readerReady()) throw new AppError('service_down', 'No reading service is connected');
  if (rowVersion === 0) {
    const { count } = await tx.billReaderSetting.createMany({ data: { tenantId, isEnabled, createdBy: actor.userId }, skipDuplicates: true });
    if (count === 0) throw stale();
  } else {
    const { count } = await tx.billReaderSetting.updateMany({ where: { tenantId, rowVersion }, data: { isEnabled, rowVersion: { increment: 1 } } });
    if (count === 0) throw stale();
  }
  return getBillReader(ctx);
}

export async function addPhoto(ctx: Ctx, image: Buffer): Promise<{ id: string }> {
  const { tx, tenantId, actor } = ctx;
  // One at a time in a company, so that the limit holds.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`bill_photo:${tenantId}`}, 0))`;
  const reader = await getBillReader(ctx);
  if (!reader.isEnabled) throw new AppError('bill_reader_off', 'Reading bills from photos is switched off');
  if (reader.used >= reader.limit) throw new AppError('photo_limit', 'No photos left this month');
  // Our own page always sends JPEG.
  if (image.length < 100 || image.readUIntBE(0, 3) !== 0xffd8ff) throw new AppError('file_not_photo', 'Send a JPEG photo');
  const id = uuidv7();
  const eventId = await emit(tx, { tenantId, actorId: actor.userId }, 'bill_photo.read', { photoId: id });
  await tx.billPhoto.create({ data: { id, tenantId, image: Uint8Array.from(image), eventId, createdBy: actor.userId } });
  return { id };
}

/** Runs in the worker. When the service is busy this throws, and the job is tried again. */
export async function readPhotoJob(tx: Tx, tenantId: string, { photoId: id }: { photoId: string }, _actor: Actor): Promise<void> {
  const key = { where: { tenantId_id: { tenantId, id } } };
  const photo = await tx.billPhoto.findUnique(key);
  if (photo?.state !== 'waiting' || !photo.image) return;
  const failed = (problem: PhotoProblem) => tx.billPhoto.update({ ...key, data: { state: 'failed', problem } });
  // The owner may have changed their mind since.
  if (!(await getBillReader({ tx, tenantId })).isEnabled) {
    await failed('switched_off');
    return;
  }
  try {
    const { bill, inputTokens, outputTokens } = await readBillPhoto(photo.image);
    await tx.billPhoto.update({ ...key, data: { state: 'read', answer: bill, inputTokens, outputTokens } });
  } catch (error) {
    if (!(error instanceof CannotRead)) throw error;
    if (error.reason === 'service') reportError('job', error, { tenantId, photoId: id });
    await failed(error.reason);
  }
}

const SHOWN = { id: true, state: true, problem: true, eventId: true, answer: true, createdAt: true } as const;
interface Row {
  id: string;
  state: string;
  problem: string | null;
  eventId: string | null;
  answer: unknown;
  createdAt: Date;
}

async function headsOf({ tx, tenantId }: Company, rows: Row[]) {
  const waiting = rows.flatMap((row) => (row.state === 'waiting' && row.eventId ? [row.eventId] : []));
  const gaveUp = new Set((await tx.outboxEvent.findMany({ where: { tenantId, id: { in: waiting }, failedAt: { not: null } }, select: { id: true } })).map((e) => e.id));
  return rows.map((row) => {
    const lost = gaveUp.has(row.eventId ?? '');
    return {
      id: row.id,
      state: lost ? ('failed' as const) : (row.state as BillPhoto['state']),
      problem: lost ? ('service' as const) : (row.problem as PhotoProblem | null),
      createdAt: row.createdAt.toISOString(),
    };
  });
}

export async function listPhotos(ctx: Company): Promise<BillPhotoList> {
  const rows = await ctx.tx.billPhoto.findMany({
    where: { tenantId: ctx.tenantId, state: { not: 'done' } },
    select: SHOWN,
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  const heads = await headsOf(ctx, rows);
  return heads.map((head, i) => {
    const bill = billTextSchema.safeParse(rows[i]?.answer).data;
    return { ...head, supplierName: bill ? short(bill.supplierName) : null, total: bill ? kept(moneySchema, bill.total) : null };
  });
}

async function openPhoto({ tx, tenantId }: Company, id: string): Promise<Row> {
  const row = await tx.billPhoto.findFirst({ where: { tenantId, id, state: { not: 'done' } }, select: SHOWN });
  if (!row) throw notFound();
  return row;
}

export async function getPhoto(ctx: Company, id: string, partyId?: string): Promise<BillPhoto> {
  const row = await openPhoto(ctx, id);
  const [head] = await headsOf(ctx, [row]);
  if (!head) throw notFound();
  return { ...head, draft: row.state === 'read' ? await draftOf(ctx, billTextSchema.parse(row.answer), partyId) : null };
}

export async function photoFile({ tx, tenantId }: Company, id: string): Promise<{ fileName: string; data: Buffer }> {
  const row = await tx.billPhoto.findFirst({ where: { tenantId, id, state: { not: 'done' } }, select: { image: true } });
  if (!row?.image) throw notFound();
  return { fileName: 'bill.jpg', data: Buffer.from(row.image) };
}

/** The bill is entered, or nobody wants it. The picture and what was read from it are erased. */
export async function dropPhoto(ctx: Company, id: string): Promise<void> {
  const { tx, tenantId } = ctx;
  await openPhoto(ctx, id);
  await tx.$executeRaw`UPDATE bill_photo SET state = 'done', image = NULL, answer = NULL WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid`;
}

/** Remembers what a supplier calls an item, so that the next bill finds it. */
export async function nameItem(ctx: Ctx, id: string, input: { partyId: string; itemId: string; line: number }): Promise<PhotoLine> {
  const { tx, tenantId, actor } = ctx;
  const row = await openPhoto(ctx, id);
  const printed = billTextSchema.safeParse(row.answer).data?.lines[input.line];
  const name = nameKey(printed?.name ?? '');
  if (!printed || !name) throw invalid('line', 'No such line');
  await readParty(ctx, input.partyId, 'supplier');
  const item = (await itemsWhere(ctx, { id: input.itemId }))[0];
  if (!item) throw invalid('itemId', 'Choose an item');
  await tx.supplierItemName.upsert({
    where: { tenantId_partyId_name: { tenantId, partyId: input.partyId, name } },
    create: { tenantId, partyId: input.partyId, name, itemId: item.id, createdBy: actor.userId },
    update: { itemId: item.id },
  });
  return lineOf(printed, item);
}

// From printed text to values of ours ---------------------------------------------------------

/** The value if it makes sense, else nothing. A wrong guess is worse than an empty field. */
function kept(schema: z.ZodType<string>, text: string): string | null {
  return schema.safeParse(text.replaceAll(/[,₹\s]/g, '')).data ?? null;
}
const short = (text: string, max = 200) => text.replaceAll(/\s+/g, ' ').trim().slice(0, max) || null;
/** For comparing names: "Tata Salt, 1kg" and "TATA SALT 1KG" are the same. */
export const nameKey = (text: string) =>
  text.normalize('NFKC').toUpperCase().replaceAll(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim().slice(0, 200).trim();

const itemsWhere = ({ tx, tenantId }: Company, where: { id: string } | { id: { in: string[] } }) =>
  tx.item.findMany({ where: { tenantId, isActive: true, kind: 'stocked', ...where }, include: { unit: true, packs: { include: { unit: true } } } });
type FoundItem = Awaited<ReturnType<typeof itemsWhere>>[number];

/** The printed price, or the one that quantity and amount give exactly. */
function priceOf(line: BillText['lines'][number], quantity: string | null): string | null {
  const price = kept(priceSchema, line.price);
  const amount = kept(moneySchema, line.amount);
  if (price !== null || amount === null || quantity === null || line.discountPercent.trim()) return price;
  const each = decimal(amount).dividedBy(quantity);
  return each.decimalPlaces() <= 4 ? each.toFixed() : null;
}

function lineOf(line: BillText['lines'][number], item: FoundItem | undefined): PhotoLine {
  const quantity = kept(quantitySchema, line.quantity);
  const units = item ? [item.unit, ...item.packs.map((pack) => pack.unit)] : [];
  const discount = kept(percentSchema, line.discountPercent.replace('%', ''));
  return {
    name: short(line.name) ?? '?',
    item: item
      ? {
          id: item.id, name: item.name, unitId: item.unitId, trackBatch: item.trackBatch, trackExpiry: item.trackExpiry,
          packs: item.packs.map((pack) => ({ unitId: pack.unitId, quantity: pack.quantity.toFixed() })),
        }
      : null,
    unitId: (line.unit.trim() ? readUnit(line.unit, units)?.id : null) ?? null,
    unit: short(line.unit, 30),
    quantity,
    price: priceOf(line, quantity),
    discount: discount === null || Number(discount) === 0 ? null : discount,
    batch: short(line.batch, 50),
    expiryDate: kept(dateSchema, line.expiryDate),
    mrp: kept(moneySchema, line.mrp),
  };
}

async function supplierOf({ tx, tenantId }: Company, gstin: string | null, name: string) {
  const suppliers = { tenantId, isSupplier: true, isActive: true };
  const only = <T>(rows: T[]) => (rows.length === 1 ? rows[0] : undefined);
  const byGstin = gstin ? only(await tx.party.findMany({ where: { ...suppliers, gstin }, take: 2 })) : undefined;
  if (byGstin) return byGstin;
  const key = nameKey(name);
  if (!key) return undefined;
  const found = only((await tx.party.findMany({ where: suppliers, select: { id: true, name: true, gstin: true } })).filter((party) => nameKey(party.name) === key));
  // The same name with another GSTIN is somebody else, or another branch.
  return found && gstin && found.gstin && found.gstin !== gstin ? undefined : found;
}

/** Our item for each printed name: first what this supplier's names meant before, then the same name or code. */
async function itemsOf(ctx: Company, partyId: string | undefined, names: string[]): Promise<Map<string, FoundItem>> {
  const { tx, tenantId } = ctx;
  const keys = [...new Set(names.map(nameKey))].filter(Boolean);
  const ids = new Map<string, string>();
  const all = await tx.item.findMany({ where: { tenantId, isActive: true, kind: 'stocked' }, select: { id: true, name: true, sku: true, barcode: true } });
  const wanted = new Set(keys);
  const twice = new Set<string>();
  for (const item of all) {
    for (const key of new Set([item.name, item.sku ?? '', item.barcode ?? ''].map(nameKey))) {
      if (!wanted.has(key)) continue;
      if (ids.has(key)) twice.add(key);
      ids.set(key, item.id);
    }
  }
  for (const key of twice) ids.delete(key);
  if (partyId) {
    const known = new Set(all.map((item) => item.id));
    for (const row of await tx.supplierItemName.findMany({ where: { tenantId, partyId, name: { in: keys } } })) {
      if (known.has(row.itemId)) ids.set(row.name, row.itemId);
    }
  }
  const items = new Map((await itemsWhere(ctx, { id: { in: [...ids.values()] } })).map((item) => [item.id, item]));
  return new Map([...ids].flatMap(([key, id]) => (items.has(id) ? [[key, items.get(id) as FoundItem]] : [])));
}

async function draftOf(ctx: Company, bill: BillText, partyId?: string): Promise<BillDraft> {
  const own = (await listRegistrations(ctx.tx, ctx.tenantId)).map((registration) => registration.gstin);
  const printed = bill.supplierGstin.replaceAll(/\s/g, '').toUpperCase();
  const gstin = isGstin(printed) && !own.includes(printed) ? printed : null;
  const supplier = await supplierOf(ctx, gstin, bill.supplierName);
  const lines = bill.lines.slice(0, MAX_LINES);
  const items = await itemsOf(ctx, partyId ?? supplier?.id, lines.map((line) => line.name));
  const billDate = kept(dateSchema, bill.billDate);
  const dueDate = kept(dateSchema, bill.dueDate);
  return {
    supplier: supplier ? { id: supplier.id, name: supplier.name } : null,
    supplierName: short(bill.supplierName),
    supplierGstin: gstin,
    supplierNumber: short(bill.billNumber, 50),
    billDate,
    dueDate: billDate && dueDate && dueDate < billDate ? null : dueDate,
    lines: lines.map((line) => lineOf(line, items.get(nameKey(line.name)))),
    charges: kept(moneySchema, bill.charges),
    cgst: kept(moneySchema, bill.cgst),
    sgst: kept(moneySchema, bill.sgst),
    igst: kept(moneySchema, bill.igst),
    cess: kept(moneySchema, bill.cess),
    total: kept(moneySchema, bill.total),
  };
}
