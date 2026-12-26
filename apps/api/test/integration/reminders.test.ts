import { randomUUID } from 'node:crypto';
import type { ReminderList, ReminderSetting } from '@erp/shared';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { morning } from '../../src/daily.ts';
import { handlers } from '../../src/handlers.ts';
import { config } from '../../src/kernel/config.ts';
import { addDays } from '../../src/kernel/context.ts';
import { Dispatcher, processEvent } from '../../src/kernel/jobs.ts';
import { redis } from '../../src/kernel/redis.ts';
import { FakeWhatsapp } from '../fake-whatsapp.ts';
import { addMember, app, asTenant, type Company, errorCode, ownerDb, Seller } from '../helpers.ts';
import { MailServer } from '../mail-server.ts';

const { TODAY } = Seller;
const mail = new MailServer();
const whatsapp = new FakeWhatsapp({ port: 4512, token: 'test-whatsapp-token', phoneId: '1000', appSecret: 'test-app-secret' });
const before = { ...config };
beforeAll(async () => {
  await Promise.all([mail.start(), whatsapp.start()]);
  Object.assign(config, {
    WHATSAPP_PROVIDER: 'cloud', WHATSAPP_API_URL: 'http://127.0.0.1:4512/v25.0', WHATSAPP_PHONE_ID: '1000', WHATSAPP_TOKEN: 'test-whatsapp-token',
    WHATSAPP_APP_SECRET: 'test-app-secret', WHATSAPP_VERIFY_TOKEN: 'our-word',
  });
});
afterAll(async () => {
  Object.assign(config, before);
  await Promise.all([mail.stop(), whatsapp.stop()]);
});

let company: Company;
beforeEach(async () => {
  mail.inbox.length = 0;
  whatsapp.messages.length = 0;
  whatsapp.refuse = null;
  company = (await Seller.create()).company;
});

const SETTING = { isEnabled: true, byEmail: true, byWhatsapp: false, afterDays: 3, everyDays: 7, minimum: '0', language: 'en', rowVersion: 0 };
const save = (more: object = {}) => company.send<ReminderSetting>('put', 'reminder-settings', { ...SETTING, ...more });
const customer = (name: string, more: object = {}) => company.party(name, 'customer', { email: `${randomUUID().slice(0, 8)}@example.test`, phone: '98765 43210', ...more });
/** Bills from before the books began, `late` days past their due date. */
const owes = (...bills: { partyId: string; late: number; amount: string; reference?: string }[]) =>
  company.send('post', 'opening', {
    lines: [],
    bills: bills.map(({ late, reference = 'OLD-1', ...bill }) => {
      const dueDate = addDays(TODAY, -late);
      const date = dueDate < '2020-03-31' ? dueDate : '2020-03-31';
      return { ...bill, side: 'receivable', reference, date, dueDate };
    }),
  });
/** Money from a customer, for one bill or on account. */
const receive = async (partyId: string, amount: string, openItemId?: string) =>
  company.send('post', 'vouchers', {
    kind: 'receipt', date: TODAY, moneyAccountId: (await company.accounts()).cash, partyId, accountId: null, mode: 'cash', reference: null, amount, narration: null,
    settlements: openItemId ? [{ openItemId, amount }] : [],
  });
/** As the owner of the tables, for what only time can change. */
async function change(sql: string): Promise<void> {
  const db = await ownerDb.connect();
  try {
    await db.query('BEGIN');
    await db.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [company.id, company.owner.userId]);
    await db.query(sql);
    await db.query('COMMIT');
  } finally {
    db.release();
  }
}
const work = async () => {
  const events = await asTenant<{ id: string }>(company.id, null, `SELECT id FROM outbox_event WHERE type = 'reminder.send' AND completed_at IS NULL ORDER BY created_at`);
  for (const event of events) await processEvent(handlers, { tenantId: company.id, eventId: event.id });
};
const list = () => company.get<ReminderList>('reminders');

const letter = (index = 0) => {
  const [to = '', ...lines] = (mail.inbox[index] ?? '').split('\n');
  const [head = '', ...body] = lines.join('\n').split(/\r?\n\r?\n/);
  const text = body.join('\n\n');
  const plain = /base64/i.test(head)
    ? Buffer.from(text, 'base64').toString()
    : Buffer.from(text.replaceAll(/=([0-9A-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))), 'latin1').toString();
  return { to, head, text: plain };
};

describe('every morning', () => {
  it('sends nothing until the company switches it on', async () => {
    await owes({ partyId: await customer('Late'), late: 30, amount: '100' });
    await morning(company.id);
    expect(await list()).toEqual([]);
    expect(await company.get('reminder-settings')).toMatchObject({ isEnabled: false, rowVersion: 0, whatsapp: { limit: 500, used: 0 } });
  });

  it('writes to those whose bills are late enough and large enough, once in so many days', async () => {
    const [late, soon, small, off, silent, covered] = [
      await customer('Late'), await customer('Soon'), await customer('Small'), await customer('Off', { reminders: false }),
      await customer('Silent', { email: null, phone: null }), await customer('Covered'),
    ];
    await owes(
      { partyId: late, late: 40, amount: '125000.50' }, { partyId: late, late: 1, amount: '10', reference: 'OLD-2' },
      { partyId: late, late: -5, amount: '999', reference: 'NOT-DUE' },
      { partyId: soon, late: 2, amount: '5000' }, { partyId: small, late: 40, amount: '99.99' }, { partyId: off, late: 40, amount: '5000' },
      { partyId: silent, late: 40, amount: '5000' }, { partyId: covered, late: 40, amount: '500' },
    );
    await receive(late, '100');
    await receive(covered, '500');
    await save({ minimum: '100' });
    await Promise.all([morning(company.id), morning(company.id)]);
    expect(await list()).toMatchObject([{ name: 'Late', channel: 'email', amount: '124910.50', isAutomatic: true, state: 'waiting' }]);
    await work();
    await work();
    expect(mail.inbox).toHaveLength(1);
    const { to, text, head } = letter();
    expect(to).toMatch(/@example\.test$/);
    expect(head).toMatch(/^Subject: /m);
    for (const part of ['Dear Late', 'Pune Traders', 'OLD-1', '₹1,25,000.50', 'OLD-2', 'Less money you paid in advance: ₹100.00', 'Total: ₹1,24,910.50']) expect(text).toContain(part);
    expect(text).not.toContain('NOT-DUE');
    expect(await list()).toMatchObject([{ state: 'sent' }]);
    // Six days later it is too early, a day after that it is time.
    const move = (days: number) => change(`UPDATE payment_reminder SET day = date '${TODAY}' - ${days}`);
    await move(6);
    await morning(company.id);
    expect(await list()).toHaveLength(1);
    await move(7);
    await morning(company.id);
    expect(await list()).toHaveLength(2);
  });

  it('says nothing when it was paid meanwhile, or when the day is over', async () => {
    const [paid, old] = [await customer('Paid'), await customer('Old')];
    await owes({ partyId: paid, late: 10, amount: '100' }, { partyId: old, late: 10, amount: '100' });
    await save();
    await morning(company.id);
    const [item] = await company.get<{ id: string }[]>(`parties/${paid}/open-items`);
    await receive(paid, '100', item?.id);
    await change(`UPDATE payment_reminder SET day = day - 1 WHERE party_id = '${old}'`);
    // Not sent, and nobody will: that is what people see.
    expect((await list()).find((row) => row.name === 'Old')?.state).toBe('failed');
    await work();
    expect(mail.inbox).toEqual([]);
    expect((await list()).map((row) => row.state)).toEqual(['skipped', 'skipped']);
  });

  it('stops for a company that has not paid us', async () => {
    await owes({ partyId: await customer('Late'), late: 30, amount: '100' });
    await save();
    await change(`UPDATE subscription SET trial_ends_at = now() - interval '60 days'`);
    await morning(company.id);
    expect(await list()).toEqual([]);
  });

  it('runs between 10 and 17 in India, once', async () => {
    const prefix = `test-${randomUUID()}`;
    const dispatcher = new Dispatcher(prefix);
    const at = (time: string) => dispatcher.startMorning(new Date(`2031-02-01T${time}Z`));
    expect([await at('04:29:00'), await at('11:30:00')]).toEqual([0, 0]);
    expect(await at('04:30:00')).toBeGreaterThan(0);
    expect(await at('05:30:00')).toBe(0);
    await dispatcher.stop();
    const keys = await redis.keys(`${prefix}:*`);
    if (keys.length > 0) await redis.del(keys);
  });
});

describe('WhatsApp', () => {
  const report = ({ body, signature }: { body: string; signature: string }) =>
    request(app).post('/api/v1/webhooks/whatsapp').set('Content-Type', 'application/json').set('X-Hub-Signature-256', signature).send(body);
  const state = async () => (await list())[0]?.state;

  it('sends the approved text in the chosen language, and hears what became of it', async () => {
    const party = await customer('Late');
    await owes({ partyId: party, late: 10, amount: '1500' });
    await save({ byEmail: false, byWhatsapp: true, language: 'hi' });
    await morning(company.id);
    await work();
    const [message] = whatsapp.messages;
    if (!message) throw new Error('Nothing was sent');
    expect(message).toMatchObject({ to: '919876543210', template: { name: 'payment_reminder', language: { code: 'hi' } } });
    expect(message.template.components[0]?.parameters.map((p) => p.text)).toEqual(['Late', 'Pune Traders', '1,500.00', addDays(TODAY, -10).split('-').reverse().join('-'), 'Pune Traders']);
    expect(await state()).toBe('sent');
    expect(errorCode(await report({ ...whatsapp.report(message, 'read'), signature: `sha256=${'0'.repeat(64)}` }))).toBe('forbidden');
    expect(await state()).toBe('sent');
    await report(whatsapp.report(message, 'read')).expect(200);
    // Late news does not turn it back.
    await report(whatsapp.report(message, 'delivered')).expect(200);
    expect(await state()).toBe('read');
    // A report cannot touch another company's messages.
    const other = await Seller.create();
    await report(whatsapp.report({ ...message, biz_opaque_callback_data: message.biz_opaque_callback_data.replace(company.id, other.company.id) }, 'failed', 1)).expect(200);
    expect(await state()).toBe('read');
    expect(await company.get('reminder-settings')).toMatchObject({ whatsapp: { used: 1 } });
  });

  it('a number that cannot be reached is a failure; trouble on our side is tried again', async () => {
    await owes({ partyId: await customer('Late'), late: 10, amount: '1500' });
    await save({ byEmail: false, byWhatsapp: true });
    await morning(company.id);
    whatsapp.refuse = { status: 401, code: 190 };
    await expect(work()).rejects.toThrow(/401, code 190/);
    expect(await state()).toBe('waiting');
    whatsapp.refuse = { status: 400, code: 131026 };
    await work();
    expect(await list()).toMatchObject([{ state: 'failed', error: '131026' }]);
  });

  it('answers Meta’s question about the address only with the right word', async () => {
    const ask = (token: string, challenge: string) =>
      request(app).get('/api/v1/webhooks/whatsapp').query({ 'hub.mode': 'subscribe', 'hub.verify_token': token, 'hub.challenge': challenge });
    const right = await ask('our-word', '12345');
    expect([right.status, right.text]).toEqual([200, '12345']);
    expect(errorCode(await ask('other', '12345'))).toBe('forbidden');
    expect(errorCode(await ask('our-word', '<script>'))).toBe('forbidden');
  });

  it('keeps to the number of messages in a month', async () => {
    config.WHATSAPP_MONTHLY_LIMIT = 1;
    try {
      const [a, b] = [await customer('One'), await customer('Two', { phone: '9876543211' })];
      await owes({ partyId: a, late: 10, amount: '10' }, { partyId: b, late: 10, amount: '20' });
      await save({ byEmail: false, byWhatsapp: true });
      await morning(company.id);
      // The larger debt first.
      expect((await list()).map((row) => row.name)).toEqual(['Two']);
      expect(await company.try('post', `parties/${a}/reminders`, { channel: 'whatsapp' })).toBe('reminder_limit');
    } finally {
      config.WHATSAPP_MONTHLY_LIMIT = 500;
    }
  });
});

describe('by hand', () => {
  it('goes to one customer, once a day, when something is overdue', async () => {
    const [late, fine, silent] = [await customer('Late', { reminders: false }), await customer('Fine'), await customer('Silent', { email: null, phone: '020 1234567' })];
    await owes({ partyId: late, late: 1, amount: '10' }, { partyId: silent, late: 1, amount: '10' }, { partyId: fine, late: -3, amount: '10' });
    const remind = (id: string, channel = 'email', who = company.owner) => company.try('post', `parties/${id}/reminders`, { channel }, who);
    const clerk = await addMember(company.owner, company.id, ['sales']);
    expect(await remind(late, 'email', clerk)).toBe('forbidden');
    expect(await remind(fine)).toBe('nothing_overdue');
    expect(await remind(silent)).toBe('no_address');
    // A landline.
    expect(await remind(silent, 'whatsapp')).toBe('no_address');
    expect((await Promise.all([remind(late), remind(late)])).sort()).toEqual(['ok', 'reminded_today']);
    expect(await remind(late, 'whatsapp')).toBe('ok');
    await work();
    expect(mail.inbox).toHaveLength(1);
    expect(await company.get<ReminderList>(`reminders?partyId=${late}`)).toMatchObject([{ channel: 'whatsapp', isAutomatic: false, state: 'sent' }, { state: 'sent' }]);
    expect(await company.get(`reminders?partyId=${fine}`)).toEqual([]);
  });

  it('settings: two people at once, nothing chosen, and WhatsApp that is not connected', async () => {
    const saved = await save();
    expect(saved.rowVersion).toBe(1);
    const put = (more: object) => company.try('put', 'reminder-settings', { ...SETTING, ...more });
    expect(await put({})).toBe('stale_version');
    expect(await put({ rowVersion: 1, byEmail: false })).toBe('validation_failed');
    config.WHATSAPP_PROVIDER = 'none';
    try {
      expect(await put({ rowVersion: 1, byWhatsapp: true })).toBe('validation_failed');
      expect(await company.get('reminder-settings')).toMatchObject({ whatsapp: null });
      expect((await request(app).post('/api/v1/webhooks/whatsapp').set('X-Hub-Signature-256', 'x').send({})).status).toBe(404);
    } finally {
      config.WHATSAPP_PROVIDER = 'cloud';
    }
  });
});
