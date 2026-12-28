import { timingSafeEqual } from 'node:crypto';
import { decimal, Money, type ReminderChannel, type ReminderList, type ReminderSetting, type ReminderSettingInput, todayInIndia } from '@erp/shared';
import type { Request } from 'express';
import { validate as isUuid } from 'uuid';
import { config } from '../../kernel/config.ts';
import { addDays, type Ctx, fromDate, invalid, toDate } from '../../kernel/context.ts';
import { isSigned } from '../../kernel/crypto.ts';
import { type Tx, withTenant } from '../../kernel/db.ts';
import { entitlement } from '../../kernel/entitlements.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { logger } from '../../kernel/logger.ts';
import { sendMail } from '../../kernel/mail.ts';
import { emit } from '../../kernel/outbox.ts';
import { printDay, showAmount } from '../../kernel/show.ts';
import { reportSchema, sendTemplate, whatsappNumber, whatsappReady } from '../../kernel/whatsapp.ts';
import { getCompanyDetails, stale } from '../masters/index.ts';

const SYSTEM = '00000000-0000-0000-0000-000000000000';
type Inside = Pick<Ctx, 'tx' | 'tenantId'>;

/** So that a mistake, or a company made for sending spam, stays small. */
const EMAILS_A_DAY = 500;
const LISTED_BILLS = 20;

// Settings ----------------------------------------------------------------------------------

const DEFAULTS = { isEnabled: false, byEmail: true, byWhatsapp: false, afterDays: 3, everyDays: 7, minimum: '0.00', language: 'en', rowVersion: 0 } as const;
const settingOf = ({ tx, tenantId }: Inside) => tx.reminderSetting.findUnique({ where: { tenantId } });
const languageOf = (row: { language: string } | null) => (row?.language === 'hi' ? 'hi' : 'en');

export async function getReminderSetting(ctx: Inside): Promise<ReminderSetting> {
  const row = await settingOf(ctx);
  return {
    ...(row
      ? {
          isEnabled: row.isEnabled, byEmail: row.byEmail, byWhatsapp: row.byWhatsapp, afterDays: row.afterDays,
          everyDays: row.everyDays, minimum: row.minimum.toFixed(2), language: languageOf(row), rowVersion: row.rowVersion,
        }
      : DEFAULTS),
    whatsapp: whatsappReady() ? { limit: config.WHATSAPP_MONTHLY_LIMIT, used: await usedThisMonth(ctx) } : null,
  };
}

export async function saveReminderSetting(ctx: Ctx, { rowVersion, ...input }: ReminderSettingInput): Promise<ReminderSetting> {
  const { tx, tenantId, actor } = ctx;
  if (input.byWhatsapp && !whatsappReady()) throw invalid('byWhatsapp', 'WhatsApp is not connected');
  if (rowVersion === 0) {
    const { count } = await tx.reminderSetting.createMany({ data: [{ ...input, tenantId, createdBy: actor.userId }], skipDuplicates: true });
    if (count === 0) throw stale();
  } else {
    const { count } = await tx.reminderSetting.updateMany({ where: { tenantId, rowVersion }, data: { ...input, rowVersion: { increment: 1 } } });
    if (count === 0) throw stale();
  }
  return getReminderSetting(ctx);
}

// What is owed ----------------------------------------------------------------------------------

interface Owed {
  partyId: string;
  name: string;
  email: string | null;
  phone: string | null;
  /** Overdue bills less money on account. */
  amount: string;
  /** Days that the oldest bill is late. */
  late: number;
}

/** Customers with bills past their due date. The largest sum comes first. */
async function overdue({ tx, tenantId }: Inside, today: string, partyId: string | null): Promise<Owed[]> {
  return tx.$queryRaw<Owed[]>`
    WITH open AS (
      SELECT o.party_id, o.side, ${today}::date - o.due_date AS late,
        o.amount - coalesce((SELECT sum(s.amount) FROM settlement s
          WHERE s.tenant_id = o.tenant_id AND s.open_item_id = o.id), 0) AS due
      FROM open_item o WHERE o.tenant_id = ${tenantId}::uuid AND o.side IN ('receivable', 'customer_advance')
        AND (${partyId}::uuid IS NULL OR o.party_id = ${partyId}::uuid)
    ), taken AS (
      -- A salesperson has this money already, and the office has not booked it yet.
      SELECT party_id, sum(amount) AS amount FROM field_collection
      WHERE tenant_id = ${tenantId}::uuid AND decided_at IS NULL GROUP BY party_id
    ), sums AS (
      SELECT party_id, max(late) FILTER (WHERE side = 'receivable' AND late >= 0) AS late,
        coalesce(sum(due) FILTER (WHERE side = 'receivable' AND late >= 0), 0)
          - coalesce(sum(due) FILTER (WHERE side = 'customer_advance'), 0) AS amount
      FROM open WHERE due > 0 GROUP BY party_id
    )
    SELECT p.id AS "partyId", p.name, p.email, p.phone,
      (sums.amount - coalesce(taken.amount, 0))::numeric(18,2)::text AS amount, late::int AS late
    FROM sums LEFT JOIN taken ON taken.party_id = sums.party_id
    JOIN party p ON p.tenant_id = ${tenantId}::uuid AND p.id = sums.party_id
    WHERE sums.amount > coalesce(taken.amount, 0) AND late IS NOT NULL
    ORDER BY sums.amount - coalesce(taken.amount, 0) DESC, p.id`;
}

const addressOf = (party: { email: string | null; phone: string | null }, channel: ReminderChannel) =>
  channel === 'email' ? party.email : whatsappNumber(party.phone);

// Sending ----------------------------------------------------------------------------------------

const COUNTED = { state: { not: 'skipped' } };
const usedThisMonth = ({ tx, tenantId }: Inside) =>
  tx.paymentReminder.count({ where: { tenantId, channel: 'whatsapp', day: { gte: toDate(`${todayInIndia().slice(0, 7)}-01`) }, ...COUNTED } });

/** How many more may be sent now. Takes turns, so that two at once cannot both take the last one. */
async function roomFor(ctx: Inside, channel: ReminderChannel, today: string): Promise<number> {
  const { tx, tenantId } = ctx;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`reminders:${tenantId}`}, 0))`;
  if (channel === 'whatsapp') return whatsappReady() ? config.WHATSAPP_MONTHLY_LIMIT - (await usedThisMonth(ctx)) : 0;
  return EMAILS_A_DAY - (await tx.paymentReminder.count({ where: { tenantId, channel, day: toDate(today), ...COUNTED } }));
}

async function queue(ctx: Inside, actorId: string, owed: Owed, channel: ReminderChannel, sentTo: string, today: string, isAutomatic: boolean): Promise<boolean> {
  const { tx, tenantId } = ctx;
  const [made] = await tx.paymentReminder.createManyAndReturn({
    data: [{ tenantId, partyId: owed.partyId, channel, day: toDate(today), sentTo, amount: owed.amount, isAutomatic, createdBy: actorId }],
    skipDuplicates: true,
  });
  if (made) await emit(tx, { tenantId, actorId }, 'reminder.send', { reminderId: made.id });
  return made !== undefined;
}

/** Every morning. Looks at how things stand, so a morning that was missed is made up on the next one. */
export async function remindCustomers(tx: Tx, tenantId: string, now = new Date()): Promise<number> {
  const ctx = { tx, tenantId };
  const setting = await settingOf(ctx);
  if (!setting?.isEnabled || (await entitlement(tx, tenantId)).state === 'read_only') return 0;
  const today = todayInIndia(now);
  const channels: ReminderChannel[] = [...(setting.byWhatsapp ? (['whatsapp'] as const) : []), ...(setting.byEmail ? (['email'] as const) : [])];
  const room = new Map<ReminderChannel, number>();
  for (const channel of channels) room.set(channel, await roomFor(ctx, channel, today));
  const parties = (await overdue(ctx, today, null)).filter(
    (row) => row.late >= setting.afterDays && !decimal(row.amount).lessThan(setting.minimum.toFixed()),
  );
  const ids = parties.map((row) => row.partyId);
  const off = new Set((await tx.party.findMany({ where: { tenantId, id: { in: ids }, reminders: false }, select: { id: true } })).map(({ id }) => id));
  const recent = await tx.paymentReminder.findMany({
    where: { tenantId, partyId: { in: ids }, day: { gt: toDate(addDays(today, -setting.everyDays)) }, ...COUNTED },
    select: { partyId: true },
  });
  const reminded = new Set(recent.map(({ partyId }) => partyId));
  let count = 0;
  for (const party of parties) {
    if (off.has(party.partyId) || reminded.has(party.partyId)) continue;
    for (const channel of channels) {
      const to = addressOf(party, channel);
      const left = room.get(channel) ?? 0;
      if (!to || left <= 0) continue;
      if (await queue(ctx, SYSTEM, party, channel, to, today, true)) {
        room.set(channel, left - 1);
        count += 1;
      }
    }
  }
  return count;
}

/** A person presses the button. Their choice counts, also when reminders are off for this customer. */
export async function remindNow(ctx: Ctx, partyId: string, channel: ReminderChannel): Promise<ReminderList> {
  const { tx, tenantId, actor } = ctx;
  const party = await tx.party.findFirst({ where: { tenantId, id: partyId, isCustomer: true } });
  if (!party) throw notFound();
  const today = todayInIndia();
  if (channel === 'whatsapp' && !whatsappReady()) throw invalid('channel', 'WhatsApp is not connected');
  const to = addressOf(party, channel);
  if (!to) throw new AppError('no_address', 'This customer has no address of this kind');
  const [owed] = await overdue(ctx, today, partyId);
  if (!owed) throw new AppError('nothing_overdue', 'Nothing is overdue');
  if ((await roomFor(ctx, channel, today)) <= 0) throw new AppError('reminder_limit', 'No more messages can be sent now');
  if (!(await queue(ctx, actor.userId, owed, channel, to, today, false))) throw new AppError('reminded_today', 'A reminder was sent today');
  return listReminders(ctx, partyId);
}

/** Job handler for `reminder.send`. Something may have been paid since. */
export async function sendReminderMessage(tx: Tx, tenantId: string, { reminderId }: { reminderId: string }): Promise<void> {
  const ctx = { tx, tenantId };
  const row = await tx.paymentReminder.findFirst({ where: { tenantId, id: reminderId, state: 'waiting' }, include: { party: true } });
  if (!row) return;
  const set = (data: { state: string; error?: string | null; amount?: string }) =>
    tx.paymentReminder.updateMany({ where: { tenantId, id: row.id }, data });
  const today = todayInIndia();
  const [owed] = await overdue(ctx, today, row.partyId);
  // Yesterday's message is not sent tonight: the next morning decides again.
  if (!owed || fromDate(row.day) !== today || (row.isAutomatic && !row.party.reminders)) {
    await set({ state: 'skipped' });
    return;
  }
  const company = await getCompanyDetails(tx, tenantId);
  const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId } });
  const language = languageOf(await settingOf(ctx));
  const from = company.legalName ?? tenant.name;
  const oldest = printDay(addDays(today, -owed.late));
  const contact = company.phone ?? company.email ?? from;
  if (row.channel === 'whatsapp') {
    const { refused } = await sendTemplate({
      to: row.sentTo,
      template: config.WHATSAPP_TEMPLATE,
      language,
      values: [owed.name, from, showAmount(owed.amount), oldest, contact],
      reference: `${tenantId}.${row.id}`,
    });
    await set(refused ? { state: 'failed', error: refused } : { state: 'sent', amount: owed.amount });
    return;
  }
  try {
    await sendMail({ to: row.sentTo, ...(company.email ? { replyTo: company.email } : {}), ...LETTER[language]({ name: owed.name, from, contact, amount: showAmount(owed.amount), bills: await billsOf(ctx, row.partyId, today, language) }) });
  } catch (error) {
    // 5xx: the mail server will not take it, today or later. Anything else is tried again.
    const code = (error as { responseCode?: number }).responseCode ?? 0;
    if (code < 500) throw error;
    await set({ state: 'failed', error: String(code) });
    return;
  }
  await set({ state: 'sent', amount: owed.amount });
}

async function billsOf({ tx, tenantId }: Inside, partyId: string, today: string, language: 'en' | 'hi'): Promise<string> {
  const rows = await tx.$queryRaw<{ reference: string | null; due_date: Date; side: string; due: string }[]>`
    SELECT * FROM (
      SELECT o.reference, o.due_date, o.side, (o.amount - coalesce((SELECT sum(s.amount) FROM settlement s
        WHERE s.tenant_id = o.tenant_id AND s.open_item_id = o.id), 0))::numeric(18,2)::text AS due
      FROM open_item o WHERE o.tenant_id = ${tenantId}::uuid AND o.party_id = ${partyId}::uuid
        AND (o.side = 'customer_advance' OR (o.side = 'receivable' AND o.due_date <= ${today}::date))
    ) open WHERE due::numeric > 0 ORDER BY side DESC, due_date`;
  const bills = rows.filter((row) => row.side === 'receivable');
  const advance = Money.sum(rows.filter((row) => row.side !== 'receivable').map((row) => Money.of(row.due)));
  const w = language === 'hi' ? { due: 'देय तिथि', more: 'और बिल', less: 'आपका जमा पैसा' } : { due: 'due', more: 'more bills', less: 'Less money you paid in advance' };
  return [
    ...bills.slice(0, LISTED_BILLS).map((row) => `- ${row.reference ?? '-'}, ${w.due} ${printDay(fromDate(row.due_date))}: ₹${showAmount(row.due)}`),
    ...(bills.length > LISTED_BILLS ? [`- + ${bills.length - LISTED_BILLS} ${w.more}`] : []),
    ...(advance.isZero() ? [] : [`- ${w.less}: ₹${showAmount(advance.toString())}`]),
  ].join('\n');
}

interface Letter { name: string; from: string; contact: string; amount: string; bills: string }
const LETTER: Record<'en' | 'hi', (v: Letter) => { subject: string; text: string }> = {
  en: ({ name, from, contact, amount, bills }) => ({
    subject: `Payment reminder from ${from}: ₹${amount}`,
    text: `Dear ${name},\n\nthese bills of ${from} are past their due date:\n\n${bills}\n\nTotal: ₹${amount}\n\nIf you have already paid, please ignore this message. Questions: ${contact}\n\nThank you,\n${from}\n`,
  }),
  hi: ({ name, from, contact, amount, bills }) => ({
    subject: `${from} का भुगतान रिमाइंडर: ₹${amount}`,
    text: `प्रिय ${name},\n\n${from} के इन बिलों की देय तिथि निकल चुकी है:\n\n${bills}\n\nकुल: ₹${amount}\n\nअगर आप भुगतान कर चुके हैं, तो इस संदेश पर ध्यान न दें। सवाल हो तो संपर्क करें: ${contact}\n\nधन्यवाद,\n${from}\n`,
  }),
};

// What became of it ------------------------------------------------------------------------------

export async function listReminders({ tx, tenantId }: Inside, partyId?: string): Promise<ReminderList> {
  const rows = await tx.paymentReminder.findMany({
    where: { tenantId, ...(partyId ? { partyId } : {}) },
    include: { party: true },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: partyId ? 10 : 100,
  });
  const today = todayInIndia();
  return rows.map((row) => ({
    id: row.id,
    partyId: row.partyId,
    name: row.party.name,
    channel: row.channel as ReminderChannel,
    day: fromDate(row.day),
    sentTo: row.sentTo,
    amount: row.amount.toFixed(2),
    isAutomatic: row.isAutomatic,
    // Every try failed on its day, and it will not be sent any more.
    state: row.state === 'waiting' && fromDate(row.day) < today ? 'failed' : (row.state as ReminderList[number]['state']),
    error: row.error,
  }));
}

/** Reports can come twice, and in any order. */
const AFTER: Record<string, string[]> = {
  delivered: ['waiting', 'sent'],
  read: ['waiting', 'sent', 'delivered'],
  failed: ['waiting', 'sent'],
};
export async function receiveWhatsapp(body: Buffer, req: Request): Promise<void> {
  if (!whatsappReady()) throw notFound();
  if (!isSigned(body, req.get('x-hub-signature-256')?.replace(/^sha256=/, ''), config.WHATSAPP_APP_SECRET)) {
    logger.warn({ ip: req.ip }, 'webhook with a wrong signature');
    throw new AppError('forbidden', 'Wrong signature');
  }
  // Meta sends other kinds of news to the same address. Refusing them would make it send them again and again.
  const report = reportSchema.safeParse(JSON.parse(body.toString('utf8')));
  if (!report.success) return;
  const statuses = report.data.entry.flatMap((entry) => entry.changes.flatMap((change) => change.value.statuses ?? []));
  for (const { status, biz_opaque_callback_data: reference, errors } of statuses) {
    const [tenantId = '', id = ''] = (reference ?? '').split('.');
    const before = AFTER[status];
    if (!before || !isUuid(tenantId) || !isUuid(id)) continue;
    await withTenant(tenantId, { userId: SYSTEM, requestId: 'webhook:whatsapp' }, (tx) =>
      tx.paymentReminder.updateMany({
        where: { tenantId, id, channel: 'whatsapp', state: { in: before } },
        data: { state: status, ...(status === 'failed' ? { error: String(errors?.[0]?.code ?? '') || null } : {}) },
      }),
    );
  }
}

/** Meta asks once whether this address is ours, and wants its own word back. */
export function confirmWhatsapp(query: Record<string, unknown>): string {
  const read = (name: string) => (typeof query[name] === 'string' ? query[name] : '');
  const given = Buffer.from(read('hub.verify_token'));
  const expected = Buffer.from(config.WHATSAPP_VERIFY_TOKEN);
  const right = whatsappReady() && given.length === expected.length && timingSafeEqual(given, expected);
  if (!right || query['hub.mode'] !== 'subscribe') throw new AppError('forbidden', 'Wrong token');
  // Digits only: whatever comes back is shown to whoever asks.
  const challenge = read('hub.challenge');
  if (!/^\d{1,40}$/.test(challenge)) throw new AppError('forbidden', 'Wrong token');
  return challenge;
}
