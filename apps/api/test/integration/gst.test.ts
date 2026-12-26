import type { EDocument, GstMonth, InputMatch } from '@erp/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { handlers } from '../../src/handlers.ts';
import { processEvent } from '../../src/kernel/jobs.ts';
import { asBuffer, makeExcel, readSheetOrEmpty, upload } from '../excel-helpers.ts';
import { asTenant, type Company, Seller } from '../helpers.ts';

const { TODAY } = Seller;
/** The month before this one, which can be closed. */
const LAST = new Date(Date.UTC(Number(TODAY.slice(0, 4)), Number(TODAY.slice(5, 7)) - 1, 0)).toISOString().slice(0, 10);
const MONTH = LAST.slice(0, 7);
const zero = { cgst: '0.00', sgst: '0.00', igst: '0.00', cess: '0.00' };
const line = (item: { itemId: string; unitId: string }, quantity: string, price: string) => ({ itemId: item.itemId, unitId: item.unitId, quantity, price });

const SUPPLIER = '27SUPPL1234K1Z9';
const HEADERS = ['GSTIN of supplier', 'Trade/Legal name', 'Invoice number', 'Invoice Date', 'Taxable Value', 'Integrated Tax', 'Central Tax', 'State/UT Tax', 'Cess'];

async function importPortal(company: Company, rows: (string | number)[][]): Promise<void> {
  const res = await upload(company.owner, company.id, 'gstr2b', await makeExcel([HEADERS, ...rows]));
  const job = res.body as { id: string; status: string; mapping: object };
  expect(res.status).toBe(201);
  expect(await company.send('put', `imports/${job.id}/mapping`, { mapping: job.mapping, updateExisting: false })).toMatchObject({ status: 'review' });
  await company.send('post', `imports/${job.id}/confirm`);
  await runJobs(company, 'import.confirmed');
}
/** Runs the newest job of a kind, as the worker would. */
async function runJobs(company: Company, type: string): Promise<string> {
  const [event] = await asTenant<{ id: string }>(company.id, null, 'SELECT id FROM outbox_event WHERE type = $1 ORDER BY created_at DESC LIMIT 1', [type]);
  return processEvent(handlers, { tenantId: company.id, eventId: event?.id ?? '' });
}

describe('a month of GST', () => {
  let seller: Seller;
  let company: Company;
  let supplier: string;
  const bill = (number: string, taxable: string, half: string, more: object = {}) =>
    company.send<{ id: string }>('post', 'bills', {
      date: LAST, partyId: supplier, supplierNumber: number, billDate: LAST, dueDate: TODAY, warehouseId: seller.warehouse, notes: null,
      lines: [{ kind: 'goods', ...stuff, quantity: '1', price: taxable, batch: null }], cgst: half, sgst: half,
      total: String(Number(taxable) + 2 * Number(half)), ...more,
    });
  let stuff: { itemId: string; unitId: string };
  const month = () => company.get<GstMonth>(`gst-month?month=${MONTH}`);
  const matches = async (show = 'open') => (await company.get<{ items: InputMatch[] }>(`gst-credit?show=${show}`)).items;

  beforeAll(async () => {
    seller = await Seller.create();
    ({ company } = seller);
    const { itemId, unitId } = await seller.goods('Stuff', '0', '0', { hsnCode: '1234' });
    stuff = { itemId, unitId };
    supplier = await company.party('Supply House', 'supplier', { gstTreatment: 'registered', gstin: SUPPLIER });
    await seller.stock(stuff, '100', '10', null, LAST);
  });

  it('lists sales the way the returns need them, without cancelled ones', async () => {
    const dates = { date: LAST, dueDate: TODAY };
    const near = await seller.registered('Near Shop');
    const sold = await seller.invoice(near, [line(stuff, '10', '100')], dates);
    await seller.invoice(await seller.customer('Walk in'), [line(stuff, '1', '50')], dates);
    const wrong = await seller.invoice(near, [line(stuff, '5', '100')], dates);
    await company.send('post', `invoices/${wrong.id}/cancel`, { date: LAST, reason: 'Wrong' });
    const lineId = (await company.get<{ lines: { id: string }[] }>(`invoices/${sold.id}`)).lines[0]?.id;
    await seller.note(sold.id, 'return', [{ lineId, quantity: '2' }], { date: LAST });
    const data = await month();
    expect(data.registered).toMatchObject([
      { kind: 'sales_invoice', name: 'Near Shop', rate: '20', taxable: '1000.00', cgst: '100.00', total: '1200.00' },
      { kind: 'credit_note', taxable: '-200.00', cgst: '-20.00', total: '-240.00' },
    ]);
    expect(data.unregistered).toEqual([{ place: '27', rate: '20', taxable: '50.00', ...zero, cgst: '5.00', sgst: '5.00' }]);
    expect(data.hsn).toMatchObject([{ registered: true, hsn: '1234', unit: 'PCS', quantity: '8', taxable: '800.00' }, { registered: false, quantity: '1' }]);
    expect(data.numbers).toMatchObject([{ kind: 'credit_note', count: 1 }, { kind: 'sales_invoice', count: 3, cancelled: 1 }]);
    expect(data.outward).toMatchObject({ taxable: '850.00', cgst: '85.00', sgst: '85.00' });
    const file = await company.owner.get(`/companies/${company.id}/gst-month/export?month=${MONTH}`).buffer(true).parse(asBuffer).expect(200);
    expect((await readSheetOrEmpty(file.body as Buffer)).rows).toHaveLength(2);
  });

  it('takes credit only for purchases that match the supplier data, or that someone answers for', async () => {
    const same = await bill('SH/001', '300', '30');
    await bill('SH/002', '100', '10');
    await bill('SH/003', '100', '10');
    await importPortal(company, [
      [SUPPLIER, 'Supply House', 'sh-001', LAST, 300, 0, 30, 30, 0],
      [SUPPLIER, 'Supply House', 'SH/002', LAST, 90, 0, 9, 9, 0],
      ['27OTHER1234K1Z9', 'Unknown Seller', 'X1', LAST, 10, 0, 1, 1, 0],
    ]);
    const open = await matches();
    expect(Object.fromEntries(open.map((m) => [m.number, m.match]))).toEqual({ 'SH/001': 'same', 'SH/002': 'differs', 'SH/003': 'only_books', X1: 'only_portal' });
    const pick = (number: string) => {
      const found = open.find((m) => m.number === number);
      return { documentId: found?.documentId, lineId: found?.lineId ?? null };
    };
    const accept = (documents: object[]) => company.try('post', 'gst-credit/accept', { date: LAST, documents });
    expect(await accept([pick('SH/001'), pick('SH/002')])).toBe('validation_failed');
    expect(await accept([pick('SH/001')])).toBe('ok');
    expect(await accept([pick('SH/001')])).toBe('conflict');
    expect(await accept([{ ...pick('SH/003'), note: 'Supplier filed late, checked by phone' }])).toBe('ok');
    expect(await company.try('post', `bills/${same.id}/cancel`, { date: LAST, reason: 'Wrong' })).toBe('has_later_documents');
    expect((await month()).accepted).toMatchObject({ taxable: '400.00', cgst: '40.00' });
    expect((await month()).waiting).toMatchObject({ taxable: '100.00', cgst: '10.00' });
    // The same portal file again brings nothing new.
    const again = await upload(company.owner, company.id, 'gstr2b', await makeExcel([HEADERS, [SUPPLIER, 'Supply House', 'SH-001', LAST, 300, 0, 30, 30, 0]]));
    expect(again.status).toBe(201);
    await company.send('post', `gst-credit/${pick('SH/003').documentId}/undo`, { date: LAST, reason: 'Mistake' });
    expect((await matches()).map((m) => m.number)).toContain('SH/003');
  });

  it('sets credit against tax once a month, and records the payment', async () => {
    expect((await month()).setoff).toEqual({
      done: null, owed: { ...zero, cgst: '85.00', sgst: '85.00' }, credit: { ...zero, cgst: '30.00', sgst: '30.00' }, toPay: { ...zero, cgst: '55.00', sgst: '55.00' },
    });
    expect(await company.try('post', 'gst-setoffs', { month: TODAY.slice(0, 7) })).toBe('validation_failed');
    const both = await Promise.all([1, 2].map(() => company.try('post', 'gst-setoffs', { month: MONTH })));
    expect(both.sort()).toEqual(['conflict', 'ok']);
    expect((await month()).setoff.done).not.toBeNull();
    expect(await company.get('tax-dues')).toEqual({ gst: '110.00', reverseCharge: '0.00', tds: '0.00' });
    const { bank } = await company.accounts();
    const pay = (gst: string) => company.try('post', 'tax-payments', { date: TODAY, moneyAccountId: bank, reference: 'CPIN 1', gst, reverseCharge: '0', tds: '0', interest: '3' });
    expect(await pay('110.01')).toBe('validation_failed');
    expect((await Promise.all([pay('110'), pay('110')])).sort()).toEqual(['ok', 'validation_failed']);
    const [payment] = await company.get<{ id: string; number: string }[]>('tax-payments');
    await company.send('post', `tax-payments/${payment?.id}/cancel`, { date: TODAY, reason: 'Bounced' });
    expect(await company.get('tax-dues')).toMatchObject({ gst: '110.00' });
    const id = (await month()).setoff.done?.id;
    await company.send('post', `gst-setoffs/${id}/cancel`, { date: TODAY, reason: 'Redo' });
    expect(await company.get('tax-dues')).toMatchObject({ gst: '0.00' });
  });
});

describe('e-invoices and e-way bills', () => {
  let seller: Seller;
  let company: Company;
  let item: { itemId: string; unitId: string };
  const list = (sourceId: string) => company.get<EDocument[]>(`e-documents?sourceId=${sourceId}`);
  beforeAll(async () => {
    seller = await Seller.create();
    ({ company } = seller);
    item = await seller.goods('Goods', '100', '10');
    await company.send('put', 'sales-settings', { roundTotal: true, overdueDays: null, terms: null, bankDetails: null, eInvoice: true, rowVersion: 1 });
  });

  it('are queued with the invoice, accepted by the job, and must be cancelled before the invoice', async () => {
    const { id, number } = await seller.invoice(await seller.registered('Good Buyer'), [line(item, '1', '100')]);
    expect(await list(id)).toMatchObject([{ status: 'waiting', documentNumber: number, isTest: true }]);
    await runJobs(company, 'e_document.submit');
    const [done] = await list(id);
    expect(done).toMatchObject({ status: 'accepted', referenceNumber: expect.stringMatching(/^TEST-/) as string });
    // An e-invoice has no copies for the transporter and the supplier.
    const paper = await company.owner.get(`/companies/${company.id}/invoices/${id}/pdf?copies=all`).buffer(true).parse(asBuffer).expect(200);
    expect((paper.body as Buffer).toString('latin1')).toMatch(/\/Count 1\b/);
    await runJobs(company, 'e_document.submit');
    expect((await list(id))[0]?.acknowledgedAt).toBe(done?.acknowledgedAt);
    const undo = { date: TODAY, reason: 'Undo it' };
    expect(await company.try('post', `invoices/${id}/cancel`, undo)).toBe('e_document_active');
    await company.send('post', `e-documents/${done?.id}/cancel`, { reason: 'please refuse' });
    await runJobs(company, 'e_document.cancel');
    expect((await list(id))[0]).toMatchObject({ status: 'accepted', problem: 'Test provider: too late to cancel' });
    await company.send('post', `e-documents/${done?.id}/cancel`, { reason: 'Order cancelled' });
    await runJobs(company, 'e_document.cancel');
    expect((await list(id))[0]?.status).toBe('cancelled');
    expect(await company.try('post', `invoices/${id}/cancel`, undo)).toBe('ok');
  });

  it('show a refusal and let someone try again, and are not needed for unregistered buyers', async () => {
    const { id } = await seller.invoice(await seller.registered('Refuse Ltd'), [line(item, '1', '100')]);
    await runJobs(company, 'e_document.submit');
    const [bad] = await list(id);
    expect(bad).toMatchObject({ status: 'refused', problem: 'Test provider: this buyer is refused' });
    expect((await company.get<EDocument[]>('e-documents?show=problems')).map((d) => d.id)).toContain(bad?.id);
    await company.send('post', `e-documents/${bad?.id}/retry`);
    expect((await list(id))[0]?.status).toBe('waiting');
    expect(await company.try('post', `e-documents/${bad?.id}/retry`)).toBe('conflict');
    const walkIn = await seller.invoice(await seller.customer('Walk in'), [line(item, '1', '100')]);
    expect(await list(walkIn.id)).toEqual([]);
    await company.send('post', `invoices/${walkIn.id}/e-way-bill`, { distanceKm: 12, vehicleNumber: 'mh 12 ab 1234', transporterId: null });
    await runJobs(company, 'e_document.submit');
    expect(await list(walkIn.id)).toMatchObject([{ kind: 'e_way_bill', status: 'accepted' }]);
  });

  it('a portal that is down leaves the invoice posted and says what is wrong', async () => {
    const { id } = await seller.invoice(await seller.registered('Down Ltd'), [line(item, '1', '100')]);
    await expect(runJobs(company, 'e_document.submit')).rejects.toThrow('does not answer');
    expect(await list(id)).toMatchObject([{ status: 'waiting', stuck: false }]);
    expect(await company.get(`invoices/${id}`)).toMatchObject({ state: 'open' });
  });
});
