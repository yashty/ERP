import {
  type Challan,
  type ChallanInput,
  type CompanyDetails,
  decimal,
  type DocumentQuery,
  isOtherState,
  JOB_WORK_WARN_DAYS,
  type JobReturnInput,
  type JobWorkReturnFormQuery,
  type JobWorkStatus,
  lineAmount,
  Money,
  type Outside,
  type PrintAddress,
  type StateCode,
  STATE_NAMES,
  stateOfGstin,
  type TaxRules,
  todayInIndia,
} from '@erp/shared';
import { v7 as uuidv7 } from 'uuid';
import { addDays, type Ctx, fromDate, invalid, toDate } from '../../kernel/context.ts';
import { headOf, listDocuments, lockDocument, plain, sql } from '../../kernel/documents.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { ensureSeries, issueNumber } from '../../kernel/numbering.ts';
import { lockOpenPeriod, onRecordCheck } from '../accounting/index.ts';
import { carry, chooseBatches, lockItems, undoCarry } from '../inventory/index.ts';
import { chosenRegistration, getCompanyDetails, readItemLines, readParty, readWarehouse, registrationOf, writeSheets } from '../masters/index.ts';
import { ratesOn, rulesByCode, sellerOn } from '../tax/index.ts';
import { assertOn } from './settings.ts';

/**
 * Goods with a job worker (docs/adr/0032-job-work.md). They stay ours and in our stock, in a place named after the
 * job worker. Every piece there belongs to a line of a challan, so that it is known until when it should be back.
 */

type Decimal = ReturnType<typeof decimal>;
const ZERO = decimal('0');

/** What the GST rules say about sending goods out. Without GST there is no limit. Refused until a CA has confirmed it. */
export async function jobWorkOn(ctx: Ctx, date: string, registrationId: string | null): Promise<{ company: CompanyDetails; rules: TaxRules | null; months: number | null }> {
  const { company, rules } = await sellerOn(ctx, date, registrationId);
  if (rules && !rules.jobWork) throw new AppError('job_work_unconfirmed', 'The GST rules in use do not say how goods may go to a job worker');
  return { company, rules, months: rules?.jobWork?.inputMonths ?? null };
}
export async function jobWorkStatus(ctx: Ctx): Promise<JobWorkStatus> {
  try {
    return { allowed: true, months: (await jobWorkOn(ctx, todayInIndia(), null)).months };
  } catch (error) {
    if (error instanceof AppError) return { allowed: false, months: null };
    throw error;
  }
}

/** The place of a job worker, made when it is first needed. */
export async function placeOf(ctx: Ctx, partyId: string): Promise<string> {
  const { tx, tenantId, actor } = ctx;
  const party = await readParty(ctx, partyId, 'supplier');
  const find = () => tx.warehouse.findUnique({ where: { tenantId_jobWorkerId: { tenantId, jobWorkerId: partyId } } });
  const found = await find();
  if (found) return found.id;
  // Warehouse names are used once, and this one must not stop anybody.
  const id = uuidv7();
  const name = `${party.name} (job work)`;
  const taken = await tx.warehouse.count({ where: { tenantId, name: { equals: name.replaceAll(/[\\%_]/g, String.raw`\$&`), mode: 'insensitive' } } });
  await tx.$executeRaw`
    INSERT INTO warehouse (id, tenant_id, name, is_default, is_active, is_transit, job_worker_id, created_by)
    VALUES (${id}::uuid, ${tenantId}::uuid, ${taken > 0 ? `${name} ${id.slice(-4)}` : name}, false, true, true, ${partyId}::uuid, ${actor.userId}::uuid)
    ON CONFLICT (tenant_id, job_worker_id) DO NOTHING`;
  const place = await find();
  if (!place) throw new Error('No place for the job worker');
  return place.id;
}

const linesOf = (a: { line1: string | null; line2: string | null; city: string | null; pincode: string | null }) =>
  [a.line1, a.line2, [a.city, a.pincode].filter(Boolean).join(' ')].filter((line): line is string => !!line);

/** The day before the same date so many months later. The careful reading of "within one year of their being sent out". */
export async function lastDayAfter({ tx }: Pick<Ctx, 'tx'>, date: string, months: number): Promise<string> {
  const [row] = await tx.$queryRaw<{ day: string }[]>`SELECT (${date}::date + make_interval(months => ${months}::int) - interval '1 day')::date::text AS day`;
  if (!row) throw new Error('No last day');
  return row.day;
}

// Sending -----------------------------------------------------------------------------------

export async function createChallan(ctx: Ctx, input: ChallanInput): Promise<{ id: string; number: string }> {
  const { tx, tenantId, actor, permissions } = ctx;
  await assertOn(ctx);
  await readWarehouse(ctx, input.warehouseId);
  const registrationId = await registrationOf(ctx, [input.warehouseId]);
  const { company, rules, months } = await jobWorkOn(ctx, input.date, registrationId);
  const party = await readParty(ctx, input.partyId, 'supplier');
  const address = await tx.partyAddress.findFirst({ where: { tenantId, partyId: party.id }, orderBy: { position: 'asc' } });
  const state = (party.gstin ? stateOfGstin(party.gstin) : (address?.stateCode as StateCode | null | undefined)) ?? null;
  // The paper and the return both need it, and without it nobody knows whether the goods cross a border.
  if (rules && !state) throw new AppError('job_worker_state', 'Fill in the state of the job worker first');
  const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId } });
  const sender: PrintAddress = { name: company.legalName ?? tenant.name, gstin: company.gstin, lines: linesOf(company), stateCode: company.stateCode, phone: company.phone };
  const worker: PrintAddress = { name: party.name, gstin: party.gstin, lines: address ? linesOf(address) : [], stateCode: state, phone: party.phone };
  const interState = rules && state ? isOtherState(rules, { treatment: party.gstTreatment, seller: company.stateCode ?? '', place: state }) : false;

  const read = await readItemLines(ctx, input.lines, { stocked: true });
  const rates = rules ? await ratesOn(ctx, rules, read.map((line) => line.item), input.date) : null;
  const placeId = await placeOf(ctx, party.id);
  // Companies that switched this part on before job work was there.
  await ensureSeries(tx, { tenantId, userId: actor.userId }, 'job_work_challan');
  await lockOpenPeriod(ctx, input.date);
  await lockItems(ctx, read.map((line) => line.item.id));
  const costs = await tx.itemCost.findMany({ where: { tenantId, itemId: { in: read.map((line) => line.item.id) } } });

  const id = uuidv7();
  const moves = [];
  const rows = [];
  for (const [index, line] of read.entries()) {
    const given = input.lines[index];
    if (!given) throw new Error('Line lost');
    // The average cost is for the eyes of those who may see costs.
    if (given.price === null && !permissions.has('costs.view')) throw invalid(`lines.${index}.price`, 'Enter the value of one');
    const price = given.price === null
      ? decimal(costs.find((cost) => cost.itemId === line.item.id)?.lastRate.toFixed() ?? '0').toDecimalPlaces(4)
      : decimal(given.price).dividedBy(line.factor).toDecimalPlaces(4);
    const rate = rates?.get(line.item.id);
    const chosen = await chooseBatches(
      ctx,
      [{ itemId: line.item.id, warehouseId: input.warehouseId, trackBatch: line.item.trackBatch, batchId: line.item.trackBatch ? given.batchId : null, quantity: line.quantity }],
      input.date,
    );
    for (const move of chosen) {
      const lineId = uuidv7();
      moves.push({ ...move, lineId });
      rows.push({
        id: lineId, tenantId, challanId: id, lineNo: rows.length + 1, itemId: line.item.id, batchId: move.batchId ?? null, hsnCode: line.item.hsnCode,
        quantity: move.quantity, price: price.toFixed(), amount: lineAmount(move.quantity, price).toString(),
        gstRate: rate?.gstRate ?? '0', cessRate: rate?.cessRate ?? '0',
      });
    }
  }
  await tx.jobWorkChallan.create({
    data: {
      id, tenantId, partyId: party.id, placeId, warehouseId: input.warehouseId, gstRegistrationId: registrationId, challanDate: toDate(input.date),
      lastDay: months === null ? null : toDate(await lastDayAfter(ctx, input.date, months)), ruleSet: rules?.code ?? null, interState,
      sender: { ...sender }, worker: { ...worker }, total: Money.sum(rows.map((row) => Money.of(row.amount))).toString(), notes: input.notes, createdBy: actor.userId,
    },
  });
  await tx.jobWorkChallanLine.createMany({ data: rows });
  await carry(ctx, moves, placeId, { type: 'job_work_challan', id }, input.date);
  const { formatted } = await issueNumber(tx, tenantId, { type: 'job_work_challan', id, date: input.date });
  return { id, number: formatted };
}

/** Only while everything is still with the job worker. The database checks that too. */
export async function cancelChallan(ctx: Ctx, id: string, input: { date: string; reason: string }): Promise<void> {
  const { tx, tenantId } = ctx;
  await lockDocument(ctx, 'job_work_challan', id);
  const challan = await tx.jobWorkChallan.findUniqueOrThrow({ where: { tenantId_id: { tenantId, id } }, include: { jobWorkChallanLine_challan: true } });
  if (input.date < fromDate(challan.challanDate)) throw invalid('date', 'Before the original date');
  await lockOpenPeriod(ctx, input.date);
  await lockItems(ctx, challan.jobWorkChallanLine_challan.map((line) => line.itemId));
  await tx.jobWorkChallan.update({ where: { tenantId_id: { tenantId, id } }, data: { isCancelled: true } });
  await undoCarry(ctx, { type: 'job_work_challan', id }, input.date);
}

// What is still out ---------------------------------------------------------------------------

interface OpenLine {
  id: string;
  itemId: string;
  batchId: string | null;
  left: string;
  date: string;
  placeId: string;
  registrationId: string | null;
}
/** Lines of challans with goods still out, the oldest first. Their items must be locked before anything is taken. */
const openLines = ({ tx, tenantId }: Ctx, where: { placeId?: string; ids?: string[]; itemIds?: string[] }) => tx.$queryRaw<OpenLine[]>`
  SELECT l.id, l.item_id AS "itemId", l.batch_id AS "batchId", trim_scale(l.quantity - job_work_used(l.tenant_id, l.id))::text AS left,
    c.challan_date::text AS date, c.place_id AS "placeId", c.gst_registration_id AS "registrationId"
  FROM job_work_challan_line l JOIN job_work_challan c ON c.tenant_id = l.tenant_id AND c.id = l.challan_id AND NOT c.is_cancelled
  WHERE l.tenant_id = ${tenantId}::uuid AND (${where.placeId ?? null}::uuid IS NULL OR c.place_id = ${where.placeId ?? null}::uuid)
    AND (${where.ids ?? null}::uuid[] IS NULL OR l.id = ANY (${where.ids ?? null}::uuid[]))
    AND (${where.itemIds ?? null}::uuid[] IS NULL OR l.item_id = ANY (${where.itemIds ?? null}::uuid[]))
    AND l.quantity > job_work_used(l.tenant_id, l.id)
  ORDER BY c.challan_date, c.id, l.line_no`;

interface Taken {
  itemId: string;
  batchId: string | null;
  quantity: string;
}
/**
 * Says which challans the materials of an entry had gone out with, the oldest first. Materials that come back into
 * the job worker's hands go to the challans they were counted against.
 */
export async function countAsUsed(
  ctx: Ctx,
  entry: { entryId: string; orderId: string; placeId: string; warehouseId: string; date: string; used: readonly Taken[]; returned: readonly Taken[] },
): Promise<void> {
  const { tx, tenantId } = ctx;
  const registrationId = await registrationOf(ctx, [entry.warehouseId]);
  const rows: { challanLineId: string; quantity: Decimal }[] = [];
  const same = (a: Pick<Taken, 'itemId' | 'batchId'>, b: Pick<Taken, 'itemId' | 'batchId'>) => a.itemId === b.itemId && a.batchId === b.batchId;
  if (entry.used.length > 0) {
    const open = (await openLines(ctx, { placeId: entry.placeId, itemIds: entry.used.map((line) => line.itemId) }))
      // Goods of another GSTIN of the company cannot be used up here.
      .filter((line) => line.date <= entry.date && line.registrationId === registrationId)
      .map((line) => ({ ...line, left: decimal(line.left) }));
    for (const want of entry.used) {
      let rest = decimal(want.quantity);
      for (const line of open.filter((row) => same(row, want))) {
        const take = line.left.lessThan(rest) ? line.left : rest;
        if (take.isZero()) continue;
        rows.push({ challanLineId: line.id, quantity: take });
        line.left = line.left.minus(take);
        rest = rest.minus(take);
      }
      if (!rest.isZero()) {
        const item = await tx.item.findUniqueOrThrow({ where: { tenantId_id: { tenantId, id: want.itemId } } });
        throw new AppError('not_sent_out', 'Not sent to this job worker by that day', [{ path: item.name, message: rest.toFixed() }]);
      }
    }
  }
  if (entry.returned.length > 0) {
    const before = await tx.$queryRaw<(Taken & { id: string })[]>`
      SELECT l.id, l.item_id AS "itemId", l.batch_id AS "batchId", sum(u.quantity)::text AS quantity
      FROM job_work_use u JOIN production_entry e ON e.tenant_id = u.tenant_id AND e.id = u.entry_id AND NOT e.is_cancelled
      JOIN job_work_challan_line l ON l.tenant_id = u.tenant_id AND l.id = u.challan_line_id
      JOIN job_work_challan c ON c.tenant_id = l.tenant_id AND c.id = l.challan_id
      WHERE u.tenant_id = ${tenantId}::uuid AND e.order_id = ${entry.orderId}::uuid
      GROUP BY l.id, l.item_id, l.batch_id, c.challan_date, c.id, l.line_no HAVING sum(u.quantity) > 0
      ORDER BY c.challan_date DESC, c.id DESC, l.line_no DESC`;
    const held = before.map((row) => ({ ...row, left: decimal(row.quantity) }));
    for (const back of entry.returned) {
      let rest = decimal(back.quantity);
      for (const line of held.filter((row) => same(row, back))) {
        const give = line.left.lessThan(rest) ? line.left : rest;
        if (give.isZero()) continue;
        rows.push({ challanLineId: line.id, quantity: give.negated() });
        line.left = line.left.minus(give);
        rest = rest.minus(give);
      }
      if (!rest.isZero()) throw new Error('More came back than was used');
    }
  }
  await tx.jobWorkUse.createMany({ data: rows.map((row) => ({ tenantId, entryId: entry.entryId, challanLineId: row.challanLineId, quantity: row.quantity.toFixed() })) });
}

/** What stands at a job worker's place is what their challans say is still out. */
onRecordCheck(async ({ tx, tenantId }) => {
  const [row] = await tx.$queryRaw<{ count: number }[]>`
    WITH open AS (SELECT c.place_id, l.item_id, l.batch_id, sum(l.quantity - job_work_used(l.tenant_id, l.id)) AS quantity
        FROM job_work_challan_line l JOIN job_work_challan c ON c.tenant_id = l.tenant_id AND c.id = l.challan_id AND NOT c.is_cancelled
        WHERE l.tenant_id = ${tenantId}::uuid GROUP BY 1, 2, 3),
      here AS (SELECT p.warehouse_id AS place_id, p.item_id, p.batch_id, sum(p.quantity) AS quantity FROM stock_position p
        JOIN warehouse w ON w.tenant_id = p.tenant_id AND w.id = p.warehouse_id AND w.job_worker_id IS NOT NULL
        WHERE p.tenant_id = ${tenantId}::uuid GROUP BY 1, 2, 3)
    SELECT count(*)::int AS count FROM (
      SELECT place_id, item_id, batch_id FROM (SELECT * FROM open UNION ALL SELECT place_id, item_id, batch_id, -quantity FROM here) both_sides
      GROUP BY 1, 2, 3 HAVING sum(quantity) <> 0) differs`;
  return row?.count ?? 0;
});

const stateOf = (lastDay: string | null, today: string): Outside[number]['state'] =>
  lastDay === null || lastDay > addDays(today, JOB_WORK_WARN_DAYS) ? 'ok' : lastDay < today ? 'late' : 'soon';

export async function listOutside({ tx, tenantId }: Ctx, partyId?: string): Promise<Outside> {
  const rows = await tx.$queryRaw<Omit<Outside[number], 'state'>[]>`
    SELECT l.id AS "lineId", l.item_id AS "itemId", i.name AS item, u.code AS unit, b.batch_number AS batch, trim_scale(l.quantity)::text AS sent,
      trim_scale(l.quantity - job_work_used(l.tenant_id, l.id))::text AS left, c.id AS "challanId", n.formatted AS number, c.challan_date::text AS date,
      p.id AS "partyId", p.name AS party, c.last_day::text AS "lastDay"
    FROM job_work_challan_line l JOIN job_work_challan c ON c.tenant_id = l.tenant_id AND c.id = l.challan_id AND NOT c.is_cancelled
    JOIN party p ON p.tenant_id = c.tenant_id AND p.id = c.party_id
    JOIN item i ON i.tenant_id = l.tenant_id AND i.id = l.item_id JOIN unit u ON u.tenant_id = i.tenant_id AND u.id = i.unit_id
    LEFT JOIN batch b ON b.tenant_id = l.tenant_id AND b.id = l.batch_id
    LEFT JOIN document_number n ON n.tenant_id = c.tenant_id AND n.document_id = c.id
    WHERE l.tenant_id = ${tenantId}::uuid AND (${partyId ?? null}::uuid IS NULL OR c.party_id = ${partyId ?? null}::uuid)
      AND l.quantity > job_work_used(l.tenant_id, l.id)
    ORDER BY c.last_day NULLS LAST, c.challan_date, c.id, l.line_no`;
  const today = todayInIndia();
  return rows.map((row) => ({ ...row, state: stateOf(row.lastDay, today) }));
}
/** Lines whose last day is near or over. */
export const jobWorkFalling = async (ctx: Ctx) => (await listOutside(ctx)).filter((row) => row.state !== 'ok').length;

// Coming back as it was --------------------------------------------------------------------------

export async function createJobReturn(ctx: Ctx, input: JobReturnInput): Promise<{ id: string; number: string }> {
  const { tx, tenantId, actor } = ctx;
  await readWarehouse(ctx, input.warehouseId);
  const ids = input.lines.map((line) => line.challanLineId);
  const known = await tx.jobWorkChallanLine.findMany({ where: { tenantId, id: { in: ids } }, include: { item: { include: { unit: true } }, challan: true } });
  const [first] = known;
  if (!first || known.length < ids.length) throw notFound();
  await ensureSeries(tx, { tenantId, userId: actor.userId }, 'job_work_return');
  await lockOpenPeriod(ctx, input.date);
  await lockItems(ctx, known.map((line) => line.itemId));
  const open = await openLines(ctx, { ids });
  const registrationId = await registrationOf(ctx, [input.warehouseId]);
  const rows = input.lines.map((line, index) => {
    const at = known.find((row) => row.id === line.challanLineId);
    if (!at) throw notFound();
    if (at.challan.placeId !== first.challan.placeId) throw invalid(`lines.${index}.challanLineId`, 'One job worker at a time');
    if (at.challan.gstRegistrationId !== registrationId) throw new AppError('different_gstins', 'These goods went out from another GSTIN');
    if (input.date < fromDate(at.challan.challanDate)) throw invalid('date', 'Before the goods were sent');
    if (decimal(line.quantity).decimalPlaces() > at.item.unit.decimals) throw invalid(`lines.${index}.quantity`, 'Too many decimals for this unit');
    const left = decimal(open.find((row) => row.id === at.id)?.left ?? '0');
    if (left.lessThan(line.quantity)) throw new AppError('quantity_left', 'More than is there', [{ path: at.item.name, message: left.toFixed() }]);
    return { id: uuidv7(), tenantId, lineNo: index + 1, challanLineId: at.id, quantity: line.quantity, itemId: at.itemId, batchId: at.batchId };
  });
  const id = uuidv7();
  const { placeId, partyId } = first.challan;
  await tx.jobWorkReturn.create({
    data: {
      id, tenantId, partyId, placeId, warehouseId: input.warehouseId, returnDate: toDate(input.date), workerChallan: input.workerChallan?.number ?? null,
      workerChallanDate: input.workerChallan ? toDate(input.workerChallan.date) : null, notes: input.notes, createdBy: actor.userId,
    },
  });
  await tx.jobWorkReturnLine.createMany({
    data: rows.map((row) => ({ id: row.id, tenantId, returnId: id, lineNo: row.lineNo, challanLineId: row.challanLineId, quantity: row.quantity })),
  });
  await carry(
    ctx,
    rows.map((row) => ({ kind: 'out' as const, itemId: row.itemId, warehouseId: placeId, batchId: row.batchId, lineId: row.id, quantity: row.quantity })),
    input.warehouseId,
    { type: 'job_work_return', id },
    input.date,
  );
  const { formatted } = await issueNumber(tx, tenantId, { type: 'job_work_return', id, date: input.date });
  return { id, number: formatted };
}

export async function cancelJobReturn(ctx: Ctx, id: string, input: { date: string; reason: string }): Promise<void> {
  const { tx, tenantId } = ctx;
  await lockDocument(ctx, 'job_work_return', id);
  const row = await tx.jobWorkReturn.findUniqueOrThrow({
    where: { tenantId_id: { tenantId, id } },
    include: { jobWorkReturnLine_return: { include: { challanLine: true } } },
  });
  if (input.date < fromDate(row.returnDate)) throw invalid('date', 'Before the original date');
  await lockOpenPeriod(ctx, input.date);
  await lockItems(ctx, row.jobWorkReturnLine_return.map((line) => line.challanLine.itemId));
  await tx.jobWorkReturn.update({ where: { tenantId_id: { tenantId, id } }, data: { isCancelled: true } });
  await undoCarry(ctx, { type: 'job_work_return', id }, input.date);
}

// Reading ----------------------------------------------------------------------------------------

export const listChallans = (ctx: Ctx, query: DocumentQuery) =>
  listDocuments(
    ctx,
    query,
    sql`SELECT c.id, c.party_id, c.challan_date AS date, p.name, c.notes AS reference, c.total,
        CASE WHEN c.is_cancelled THEN 'cancelled' WHEN used.quantity = 0 THEN 'open' WHEN used.quantity < used.sent THEN 'part' ELSE 'done' END AS state
      FROM job_work_challan c JOIN party p ON p.tenant_id = c.tenant_id AND p.id = c.party_id
      CROSS JOIN LATERAL (SELECT sum(l.quantity) AS sent, sum(job_work_used(l.tenant_id, l.id)) AS quantity FROM job_work_challan_line l
        WHERE l.tenant_id = c.tenant_id AND l.challan_id = c.id) used
      WHERE c.tenant_id = ${ctx.tenantId}::uuid`,
  );

export async function readChallan({ tx, tenantId }: Ctx, id: string) {
  const row = await tx.jobWorkChallan.findUnique({
    where: { tenantId_id: { tenantId, id } },
    include: { warehouse: true, party: true, jobWorkChallanLine_challan: { include: { item: { include: { unit: true } }, batch: true }, orderBy: { lineNo: 'asc' } } },
  });
  if (!row) throw notFound();
  return row;
}

export async function getChallan(ctx: Ctx, id: string): Promise<Challan> {
  const { tx, tenantId } = ctx;
  const row = await readChallan(ctx, id);
  const used = new Map(
    (await tx.$queryRaw<{ id: string; used: string }[]>`
      SELECT id, job_work_used(tenant_id, id)::text AS used FROM job_work_challan_line
      WHERE tenant_id = ${tenantId}::uuid AND challan_id = ${id}::uuid`).map((line) => [line.id, decimal(line.used)]),
  );
  const back = await tx.$queryRaw<Challan['back']>`
    SELECT x.kind, x.id, n.formatted AS number, x.date::text AS date, i.name AS item, u.code AS unit, trim_scale(sum(x.quantity))::text AS quantity, x.cancelled
    FROM (
      SELECT 'return' AS kind, r.id, r.return_date AS date, l.challan_line_id, l.quantity, r.is_cancelled AS cancelled FROM job_work_return_line l
      JOIN job_work_return r ON r.tenant_id = l.tenant_id AND r.id = l.return_id WHERE l.tenant_id = ${tenantId}::uuid
      UNION ALL SELECT 'entry', e.id, e.entry_date, s.challan_line_id, s.quantity, e.is_cancelled FROM job_work_use s
      JOIN production_entry e ON e.tenant_id = s.tenant_id AND e.id = s.entry_id WHERE s.tenant_id = ${tenantId}::uuid) x
    JOIN job_work_challan_line c ON c.tenant_id = ${tenantId}::uuid AND c.id = x.challan_line_id AND c.challan_id = ${id}::uuid
    JOIN item i ON i.tenant_id = c.tenant_id AND i.id = c.item_id JOIN unit u ON u.tenant_id = i.tenant_id AND u.id = i.unit_id
    LEFT JOIN document_number n ON n.tenant_id = c.tenant_id AND n.document_id = x.id
    GROUP BY x.kind, x.id, n.formatted, x.date, i.name, u.code, x.cancelled ORDER BY x.date, x.id, i.name`;
  const lines = row.jobWorkChallanLine_challan.map((line) => ({
    lineId: line.id,
    itemId: line.itemId,
    item: line.item.name,
    unit: line.item.unit.code,
    batch: line.batch?.batchNumber ?? null,
    sent: plain(line.quantity),
    left: row.isCancelled ? '0' : decimal(plain(line.quantity)).minus(used.get(line.id) ?? ZERO).toFixed(),
    price: plain(line.price),
    amount: line.amount.toFixed(2),
  }));
  return {
    ...(await headOf(ctx, row)),
    date: fromDate(row.challanDate),
    notes: row.notes,
    state: row.isCancelled ? 'cancelled' : lines.every((line) => line.left === '0') ? 'done' : lines.every((line) => line.left === line.sent) ? 'open' : 'part',
    partyId: row.partyId,
    party: row.party.name,
    warehouse: row.warehouse.name,
    warehouseId: row.warehouseId,
    lastDay: row.lastDay ? fromDate(row.lastDay) : null,
    total: row.total.toFixed(2),
    lines,
    back,
  };
}

// What the job worker may bill ----------------------------------------------------------------------

export interface DoneWork {
  entryId: string;
  number: string | null;
  date: string;
  partyId: string;
  itemId: string;
  item: string;
  unitId: string;
  unit: string;
  batchId: string | null;
  warehouseId: string;
  quantity: string;
  /** What the work was valued at when the goods came. */
  value: string;
}
/** Finished goods that came from job workers, with what was agreed for them. */
export const doneWork = ({ tx, tenantId }: Ctx, where: { partyId?: string; entryIds?: string[] }) => tx.$queryRaw<DoneWork[]>`
  SELECT e.id AS "entryId", n.formatted AS number, e.entry_date::text AS date, w.job_worker_id AS "partyId", l.item_id AS "itemId", i.name AS item,
    i.unit_id AS "unitId", u.code AS unit, l.batch_id AS "batchId", e.warehouse_id AS "warehouseId", trim_scale(l.quantity)::text AS quantity, e.work_value::text AS value
  FROM production_entry e JOIN production_order o ON o.tenant_id = e.tenant_id AND o.id = e.order_id
  JOIN warehouse w ON w.tenant_id = o.tenant_id AND w.id = o.job_place_id
  JOIN production_entry_line l ON l.tenant_id = e.tenant_id AND l.entry_id = e.id AND l.role = 'product'
  JOIN item i ON i.tenant_id = l.tenant_id AND i.id = l.item_id JOIN unit u ON u.tenant_id = i.tenant_id AND u.id = i.unit_id
  LEFT JOIN document_number n ON n.tenant_id = e.tenant_id AND n.document_id = e.id
  WHERE e.tenant_id = ${tenantId}::uuid AND NOT e.is_cancelled
    AND (${where.partyId ?? null}::uuid IS NULL OR w.job_worker_id = ${where.partyId ?? null}::uuid)
    AND (${where.entryIds ?? null}::uuid[] IS NULL OR e.id = ANY (${where.entryIds ?? null}::uuid[]))
  ORDER BY e.entry_date, e.id`;

/** What all goods from job workers were valued at for the work, for comparing with the accounts. */
export const workReceived = async ({ tx, tenantId }: Pick<Ctx, 'tx' | 'tenantId'>): Promise<Money> => {
  const [row] = await tx.$queryRaw<{ value: string }[]>`
    SELECT coalesce(sum(e.work_value), 0)::numeric(18,2)::text AS value FROM production_entry e
    JOIN production_order o ON o.tenant_id = e.tenant_id AND o.id = e.order_id AND o.job_place_id IS NOT NULL
    WHERE e.tenant_id = ${tenantId}::uuid AND NOT e.is_cancelled`;
  return Money.of(row?.value ?? '0');
};

// For the return ----------------------------------------------------------------------------------

/** The columns of tables 4 and 5(A) of form ITC-04 (rule T50). A list to copy from: the portal has its own file format. */
export async function exportJobWork(ctx: Ctx, query: JobWorkReturnFormQuery) {
  const { tx, tenantId } = ctx;
  const registrationId = await chosenRegistration(ctx, query.gstRegistrationId ?? null);
  const { gstin } = await getCompanyDetails(tx, tenantId, registrationId);
  const day = { gte: toDate(query.from), lte: toDate(query.to) };
  const sent = await tx.jobWorkChallan.findMany({
    where: { tenantId, isCancelled: false, gstRegistrationId: registrationId, challanDate: day },
    include: { jobWorkChallanLine_challan: { include: { item: { include: { unit: true } } }, orderBy: { lineNo: 'asc' } } },
    orderBy: [{ challanDate: 'asc' }, { id: 'asc' }],
  });
  const names = new Map((await tx.documentNumber.findMany({ where: { tenantId, documentId: { in: sent.map((row) => row.id) } } })).map((n) => [n.documentId, n.formatted]));
  const rules = new Map<string, TaxRules | null>();
  for (const code of new Set(sent.flatMap((row) => row.ruleSet ?? []))) rules.set(code, await rulesByCode(ctx, code));
  /** The part of a rate that is one of the taxes, as the rules of that day divide it. */
  const partOf = (challan: (typeof sent)[number], rate: string, part: 'cgst' | 'sgst' | 'igst') => {
    const shares = rules.get(challan.ruleSet ?? '')?.[challan.interState ? 'otherState' : 'sameState'] ?? [];
    return Number(decimal(rate).times(shares.find((row) => row.part === part)?.share ?? '0').toFixed());
  };
  const who = (address: PrintAddress) => address.gstin ?? (address.stateCode ? STATE_NAMES[address.stateCode] : '');

  // One row for each kind of goods that came. The original challan is named when there is only one.
  const back = await tx.$queryRaw<
    { gstin: string | null; state: string | null; challan: string | null; challanDate: string | null; item: string; unit: string; quantity: string; originals: string[]; dates: string[]; nature: string | null; lost: string }[]
  >`
    WITH came AS (
      SELECT r.id, r.place_id, r.return_date AS date, r.worker_challan, r.worker_challan_date, NULL::text AS nature, 0::numeric AS lost,
        c.item_id, sum(l.quantity) AS quantity, array_agg(DISTINCT c.challan_id) AS challans
      FROM job_work_return r JOIN job_work_return_line l ON l.tenant_id = r.tenant_id AND l.return_id = r.id
      JOIN job_work_challan_line c ON c.tenant_id = l.tenant_id AND c.id = l.challan_line_id
      WHERE r.tenant_id = ${tenantId}::uuid AND NOT r.is_cancelled GROUP BY r.id, c.item_id
      UNION ALL
      SELECT e.id, o.job_place_id, e.entry_date, e.worker_challan, e.worker_challan_date, o.job_nature,
        CASE WHEN i.item_id = o.item_id THEN e.lost_quantity ELSE 0 END, i.item_id, i.quantity,
        (SELECT array_agg(DISTINCT c.challan_id) FROM job_work_use u JOIN production_entry x ON x.tenant_id = u.tenant_id AND x.id = u.entry_id AND NOT x.is_cancelled
          JOIN job_work_challan_line c ON c.tenant_id = u.tenant_id AND c.id = u.challan_line_id WHERE u.tenant_id = e.tenant_id AND x.order_id = e.order_id)
      FROM production_entry e JOIN production_order o ON o.tenant_id = e.tenant_id AND o.id = e.order_id AND o.job_place_id IS NOT NULL
      CROSS JOIN LATERAL (SELECT l.item_id, sum(l.quantity) AS quantity FROM production_entry_line l
        WHERE l.tenant_id = e.tenant_id AND l.entry_id = e.id AND l.role IN ('product', 'byproduct') GROUP BY l.item_id
        -- Nothing came, and some was spoiled.
        UNION ALL SELECT o.item_id, 0 WHERE e.lost_quantity > 0 AND NOT EXISTS (SELECT 1 FROM production_entry_line l
          WHERE l.tenant_id = e.tenant_id AND l.entry_id = e.id AND l.role = 'product')) i
      WHERE e.tenant_id = ${tenantId}::uuid AND NOT e.is_cancelled)
    SELECT p.gstin, a.state_code AS state, came.worker_challan AS challan, came.worker_challan_date::text AS "challanDate", i.name AS item, u.code AS unit,
      trim_scale(came.quantity)::text AS quantity, came.nature, trim_scale(came.lost)::text AS lost,
      coalesce(o.numbers, '{}') AS originals, coalesce(o.dates, '{}') AS dates
    FROM came JOIN warehouse w ON w.tenant_id = ${tenantId}::uuid AND w.id = came.place_id JOIN party p ON p.tenant_id = w.tenant_id AND p.id = w.job_worker_id
    LEFT JOIN LATERAL (SELECT state_code FROM party_address WHERE tenant_id = p.tenant_id AND party_id = p.id ORDER BY position LIMIT 1) a ON true
    JOIN item i ON i.tenant_id = w.tenant_id AND i.id = came.item_id JOIN unit u ON u.tenant_id = i.tenant_id AND u.id = i.unit_id
    LEFT JOIN LATERAL (SELECT array_agg(n.formatted) AS numbers, array_agg(c.challan_date::text) AS dates,
        bool_or(c.gst_registration_id IS NOT DISTINCT FROM ${registrationId}::uuid) AS ours
      FROM job_work_challan c JOIN document_number n ON n.tenant_id = c.tenant_id AND n.document_id = c.id
      WHERE c.tenant_id = w.tenant_id AND c.id = ANY (came.challans)) o ON true
    WHERE came.date BETWEEN ${query.from}::date AND ${query.to}::date AND o.ours
    ORDER BY came.date, came.id, i.name`;
  const one = (all: string[]) => (all.length === 1 ? (all[0] ?? '') : '');
  return {
    fileName: `job-work-${gstin ?? 'company'}-${query.from}-${query.to}.xlsx`,
    data: await writeSheets([
      {
        name: '4 Sent',
        headers: ['GSTIN or state of job worker', 'Challan no.', 'Challan date', 'Description of goods', 'UQC', 'Quantity', 'Taxable value', 'Type of goods', 'Central tax %', 'State tax %', 'Integrated tax %', 'Cess %'],
        rows: sent.flatMap((challan) =>
          challan.jobWorkChallanLine_challan.map((line) => {
            const rate = line.gstRate.toFixed();
            return [
              who(challan.worker as unknown as PrintAddress), names.get(challan.id) ?? '', fromDate(challan.challanDate), line.item.name, line.item.unit.code,
              Number(line.quantity), Number(line.amount), 'Inputs', partOf(challan, rate, 'cgst'), partOf(challan, rate, 'sgst'), partOf(challan, rate, 'igst'), Number(line.cessRate),
            ];
          }),
        ),
      },
      {
        name: '5A Received back',
        headers: ['GSTIN or state of job worker', 'Challan no. of job worker', 'Challan date of job worker', 'Description of goods', 'UQC', 'Quantity', 'Original challan no.', 'Original challan date', 'Nature of job work', 'Losses and wastes UQC', 'Losses and wastes quantity'],
        rows: back.map((row) => [
          row.gstin ?? (row.state ? STATE_NAMES[row.state as StateCode] : ''), row.challan ?? '', row.challanDate ?? '', row.item, row.unit, Number(row.quantity),
          one(row.originals), one(row.dates), row.nature ?? 'Returned without work', row.lost === '0' ? '' : row.unit, row.lost === '0' ? '' : Number(row.lost),
        ]),
      },
    ]),
  };
}
