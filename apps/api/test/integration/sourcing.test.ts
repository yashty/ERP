import { todayInIndia } from '@erp/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { addDays } from '../../src/kernel/context.ts';
import { withTenant } from '../../src/kernel/db.ts';
import { sendRfqMessage } from '../../src/modules/procurement/index.ts';
import { MailServer } from '../mail-server.ts';
import { addMember, Company, errorCode, type Person } from '../helpers.ts';

const today = todayInIndia();

interface Quote {
  id: string;
  goods: string;
  gst: string;
  total: string;
  cost: string;
  complete: boolean;
  lowest: boolean;
  expired: boolean;
  lines: { lowest: boolean }[];
}
interface Rfq {
  state: string;
  number: string;
  order: { id: string; reason: string | null } | null;
  requisition: { id: string } | null;
  lines: { id: string }[];
  suppliers: { partyId: string; emailState: string; quote: Quote | null }[];
}

let company: Company;
let buyer: Person;
let clerk: Person;
let warehouse = '';
let cheap = '';
let dear = '';
let tea: Awaited<ReturnType<Company['item']>>;
let sugar: Awaited<ReturnType<Company['item']>>;

beforeAll(async () => {
  company = await Company.create();
  buyer = await addMember(company.owner, company.id, ['purchase']);
  clerk = await addMember(company.owner, company.id, ['warehouse']);
  warehouse = await company.warehouse();
  cheap = await company.party('Cheap Traders', 'supplier', { email: 'cheap@example.test' });
  dear = await company.party('Dear Mills', 'supplier');
  tea = await company.item('Tea');
  sugar = await company.item('Sugar');
});

const goods = () => [
  { itemId: tea.itemId, unitId: tea.unitId, quantity: '10' },
  { itemId: sugar.itemId, unitId: sugar.boxId, quantity: '2' },
];
const request = () => ({ date: today, warehouseId: warehouse, neededBy: addDays(today, 7), notes: null, lines: goods() });
const rfqBody = (more: object = {}) => ({
  date: today, requisitionId: null, warehouseId: warehouse, replyBy: null, notes: null, supplierIds: [cheap, dear], lines: goods(), ...more,
});
const rfqOf = (id: string, who = company.owner) => company.get<Rfq>(`rfqs/${id}`, who);
const quoteBody = (rfq: Rfq, partyId: string, prices: (string | null)[], more: object = {}) => ({
  partyId, date: today, reference: null, validUntil: null, deliveryDays: 4, paymentTerms: '30 days', freight: '0', notes: null,
  lines: rfq.lines.flatMap((line, i) => (prices[i] ? [{ rfqLineId: line.id, price: prices[i], gstRate: '5' }] : [])),
  ...more,
});
const quote = (id: string, body: object) => company.send<Rfq>('post', `rfqs/${id}/quotes`, body);
const quoteOf = (rfq: Rfq, partyId: string) => {
  const found = rfq.suppliers.find((s) => s.partyId === partyId)?.quote;
  if (!found) throw new Error('No quote');
  return found;
};
const orderCount = async () => (await company.get<{ items: unknown[] }>('purchase-orders')).items.length;

describe('requisitions', () => {
  it('waits for approval when the person may not approve, and can then be acted on', async () => {
    const asked = await company.send<{ status: string; approvalId: string }>('post', 'requisitions', request(), clerk);
    expect(asked.status).toBe('waiting');
    expect((await company.get<{ items: unknown[] }>('requisitions')).items).toEqual([]);
    const [waiting] = await company.get<{ id: string; type: string; summary: { text: string } }[]>('approvals?status=waiting');
    expect(waiting).toMatchObject({ type: 'purchase_requisition', summary: { text: 'Tea 10 PCS, Sugar 2 BOX' } });
    await company.send('post', `approvals/${asked.approvalId}/decision`, { decision: 'approve', note: null });
    expect((await company.get<{ items: object[] }>('requisitions')).items).toMatchObject([{ state: 'open', total: null }]);
  });

  it('is posted at once by someone who may approve, and is closed to a second request for quotation', async () => {
    const made = await company.send<{ id: string; status: string; number: string }>('post', 'requisitions', request());
    expect(made).toMatchObject({ status: 'posted', number: expect.stringMatching(/^REQ\//) as string });
    const body = rfqBody({ requisitionId: made.id });
    const { id } = await company.send<{ id: string }>('post', 'rfqs', body, buyer);
    expect(await company.try('post', 'rfqs', body)).toBe('nothing_to_post');
    expect(await company.try('post', `requisitions/${made.id}/cancel`, {})).toBe('has_later_documents');
    expect(await company.get(`requisitions/${made.id}`)).toMatchObject({ state: 'done', rfq: { id } });
    await company.send('post', `rfqs/${id}/cancel`, {});
    await company.send('post', `requisitions/${made.id}/cancel`, {});
    expect(await company.try('post', 'rfqs', body)).toBe('already_reversed');
  });

  it('is not for everyone', async () => {
    const auditor = await addMember(company.owner, company.id, ['auditor']);
    expect(await company.try('post', 'requisitions', request(), auditor)).toBe('forbidden');
    expect(errorCode(await clerk.get(`/companies/${company.id}/rfqs`))).toBe('forbidden');
  });
});

describe('quotes', () => {
  let id = '';
  beforeAll(async () => {
    ({ id } = await company.send<{ id: string }>('post', 'rfqs', rfqBody(), buyer));
    const rfq = await rfqOf(id);
    // Cheap: cheaper tea and more for sugar, less in all. Sugar is priced for a box.
    await quote(id, quoteBody(rfq, cheap, ['100', '500'], { freight: '50' }));
    await quote(id, quoteBody(rfq, dear, ['120', '480']));
  });

  it('are compared by what they cost, line by line and in all', async () => {
    const rfq = await rfqOf(id);
    // The company is not registered for GST, so GST is part of the cost.
    expect(quoteOf(rfq, cheap)).toMatchObject({ goods: '2000.00', gst: '100.00', total: '2150.00', cost: '2150.00', complete: true, lowest: true });
    expect(quoteOf(rfq, dear)).toMatchObject({ goods: '2160.00', total: '2268.00', lowest: false });
    expect(quoteOf(rfq, cheap).lines.map((line) => line.lowest)).toEqual([true, false]);
  });

  it('cannot be turned into an order with other prices, or for more than the cheapest without a reason', async () => {
    const rfq = await rfqOf(id);
    const chosen = quoteOf(rfq, dear);
    const before = await orderCount();
    expect(await company.try('post', `rfqs/${id}/order`, { quoteId: chosen.id, date: today, reason: null })).toBe('validation_failed');
    expect(
      await company.try('post', 'purchase-orders', {
        date: today, partyId: dear, warehouseId: warehouse, expectedDate: null, notes: null, supplierQuoteId: chosen.id, choiceReason: 'Faster',
        lines: goods().map((line) => ({ ...line, price: '1' })),
      }),
    ).toBe('validation_failed');
    expect(await orderCount()).toBe(before);
  });

  it('become one order, which closes the request until the order is cancelled', async () => {
    const rfq = await rfqOf(id);
    const chosen = quoteOf(rfq, dear);
    const made = await company.send<{ id: string; status: string }>(
      'post', `rfqs/${id}/order`, { quoteId: chosen.id, date: today, reason: 'Delivers sooner' }, buyer,
    );
    expect(made.status).toBe('posted');
    expect(await company.get(`purchase-orders/${made.id}`)).toMatchObject({
      partyId: dear, total: '2160.00', expectedDate: addDays(today, 4), lines: [{ price: '120' }, { price: '480', quantity: '2' }],
    });
    expect(await rfqOf(id)).toMatchObject({ state: 'done', order: { id: made.id, reason: 'Delivers sooner' } });
    expect(await company.try('post', `rfqs/${id}/order`, { quoteId: chosen.id, date: today, reason: 'Again' })).toBe('nothing_to_post');
    expect(await company.try('post', `rfqs/${id}/quotes`, quoteBody(rfq, dear, ['1', '1']))).toBe('has_later_documents');
    expect(await company.try('post', `rfqs/${id}/cancel`, {})).toBe('has_later_documents');
    await company.send('post', `purchase-orders/${made.id}/cancel`);
    expect(await rfqOf(id)).toMatchObject({ state: 'open', order: null });
  });

  it('keep only the last answer of a supplier, and need all lines to be the cheapest', async () => {
    const rfq = await rfqOf(id);
    const old = quoteOf(rfq, cheap);
    await quote(id, quoteBody(rfq, cheap, ['10', null]));
    const now = await rfqOf(id);
    expect(quoteOf(now, cheap)).toMatchObject({ complete: false, lowest: false });
    expect(quoteOf(now, dear).lowest).toBe(true);
    expect(await company.try('post', `rfqs/${id}/order`, { quoteId: old.id, date: today, reason: 'Old' })).toBe('validation_failed');
  });

  it('that have run out cannot be ordered', async () => {
    const rfq = await rfqOf(id);
    await quote(id, quoteBody(rfq, cheap, ['1', '1'], { date: addDays(today, -9), validUntil: addDays(today, -1) }));
    const now = await rfqOf(id);
    expect(quoteOf(now, cheap)).toMatchObject({ expired: true, lowest: false });
    expect(await company.try('post', `rfqs/${id}/order`, { quoteId: quoteOf(now, cheap).id, date: today, reason: null })).toBe('quote_expired');
  });

  it('are not shown to someone who may not see costs', async () => {
    const roles = await company.get<{ code: string; permissions: string[]; rowVersion: number }[]>('roles');
    const field = roles.find((role) => role.code === 'field');
    await company.send('put', 'roles', { code: 'field', permissions: ['rfqs.view'], rowVersion: field?.rowVersion });
    const viewer = await addMember(company.owner, company.id, ['field']);
    expect((await rfqOf(id, viewer)).suppliers.map((s) => s.quote)).toEqual([null, null]);
  });

  it('wait for approval as a large order does, and are checked again then', async () => {
    const { id: large } = await company.send<{ id: string }>('post', 'rfqs', rfqBody());
    const rfq = await rfqOf(large);
    await quote(large, quoteBody(rfq, cheap, ['20000', '5']));
    const chosen = quoteOf(await rfqOf(large), cheap);
    const made = await company.send<{ status: string; approvalId: string }>(
      'post', `rfqs/${large}/order`, { quoteId: chosen.id, date: today, reason: null }, buyer,
    );
    expect(made.status).toBe('waiting');
    // A newer answer comes in before the manager looks.
    await quote(large, quoteBody(rfq, cheap, ['21000', '5']));
    const decision = { decision: 'approve', note: null };
    expect(await company.try('post', `approvals/${made.approvalId}/decision`, decision)).toBe('validation_failed');
  });
});

describe('sending a request to a supplier', () => {
  it('queues one email a day, with what is asked and no price', async () => {
    const mail = new MailServer();
    await mail.start();
    try {
      const { id } = await company.send<{ id: string }>('post', 'rfqs', rfqBody({ notes: 'Fresh stock only' }));
      expect(await company.try('post', `rfqs/${id}/send`, { partyId: dear })).toBe('no_supplier_email');
      await company.send('post', `rfqs/${id}/send`, { partyId: cheap });
      expect(await company.try('post', `rfqs/${id}/send`, { partyId: cheap })).toBe('sent_today');
      await withTenant(company.id, { userId: company.owner.userId }, async (tx) => {
        const row = await tx.rfqSupplier.findFirstOrThrow({ where: { rfqId: id, partyId: cheap } });
        await sendRfqMessage(tx, company.id, { rfqSupplierId: row.id, language: 'en' });
      });
      expect((await rfqOf(id)).suppliers.find((s) => s.partyId === cheap)?.emailState).toBe('sent');
      expect(mail.inbox).toHaveLength(1);
      expect(mail.inbox[0]).toContain('cheap@example.test');
      expect(mail.inbox[0]).toContain('Sugar: 2 BOX');
      expect(mail.inbox[0]).toContain('Fresh stock only');
    } finally {
      await mail.stop();
    }
  });

  it('can be printed for one supplier', async () => {
    const { id } = await company.send<{ id: string }>('post', 'rfqs', rfqBody());
    const res = await company.owner.get(`/companies/${company.id}/rfqs/${id}/pdf?partyId=${cheap}&language=hi`).buffer(true).expect(200);
    expect(res.headers['content-type']).toBe('application/pdf');
  });
});
