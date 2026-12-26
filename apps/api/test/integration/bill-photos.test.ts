import { type BillPhoto, type BillPhotoList, type BillReader, type PhotoLine } from '@erp/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { handlers } from '../../src/handlers.ts';
import { cleanUp } from '../../src/kernel/clean-up.ts';
import { config } from '../../src/kernel/config.ts';
import { withTenant } from '../../src/kernel/db.ts';
import { processEvent } from '../../src/kernel/jobs.ts';
import { asBuffer, upload } from '../excel-helpers.ts';
import { billText, FakeBillReader } from '../fake-bill-reader.ts';
import { addMember, asTenant, type Company, errorCode, Seller } from '../helpers.ts';

const { TODAY } = Seller;
const reader = new FakeBillReader(4513, 'test-reader-key');
const before = { ...config };
beforeAll(async () => {
  await reader.start();
  Object.assign(config, { BILL_READER: 'anthropic', BILL_READER_API_URL: 'http://127.0.0.1:4513', BILL_READER_KEY: 'test-reader-key', BILL_READER_MODEL: 'test-model' });
});
afterAll(async () => {
  Object.assign(config, before);
  await reader.stop();
});

const PHOTO = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(500, 7)]);
let seller: Seller;
let company: Company;
beforeEach(async () => {
  Object.assign(config, { BILL_READER_MONTHLY_LIMIT: 200 });
  reader.asked.length = 0;
  reader.answer = {};
  seller = await Seller.create();
  company = seller.company;
});

const agree = (isEnabled = true, rowVersion = 0) => company.send<BillReader>('put', 'bill-reader', { isEnabled, rowVersion });
const send = (file = PHOTO, who = company.owner, type = 'image/jpeg') => upload(who, company.id, 'items', file, undefined, 'bill-photos', type);
const work = async () => {
  const events = await asTenant<{ id: string }>(company.id, null, `SELECT id FROM outbox_event WHERE type = 'bill_photo.read' AND completed_at IS NULL`);
  for (const event of events) await processEvent(handlers, { tenantId: company.id, eventId: event.id });
};
const add = async () => ((await send().expect(201)).body as { id: string }).id;
const readAs = async (bill: Parameters<typeof billText>[0]): Promise<BillPhoto> => {
  reader.answer = { text: JSON.stringify(billText(bill)) };
  const id = await add();
  await work();
  return company.get<BillPhoto>(`bill-photos/${id}`);
};

describe('the owner decides', () => {
  it('sends nothing until the owner agrees, and nothing after they change their mind', async () => {
    expect(await company.get('bill-reader')).toMatchObject({ isConnected: true, isEnabled: false, used: 0, rowVersion: 0 });
    expect(errorCode(await send())).toBe('bill_reader_off');
    const accountant = await addMember(company.owner, company.id, ['accountant']);
    expect(await company.try('put', 'bill-reader', { isEnabled: true, rowVersion: 0 }, accountant)).toBe('forbidden');
    await agree();
    expect(await company.try('put', 'bill-reader', { isEnabled: false, rowVersion: 0 })).toBe('stale_version');
    expect((await send(PHOTO, accountant)).status).toBe(201);
    await agree(false, 1);
    await work();
    expect(reader.asked).toHaveLength(0);
    expect(await company.get('bill-photos')).toMatchObject([{ state: 'failed', problem: 'switched_off' }]);
  });

  it('is not offered on a server without a reading service', async () => {
    Object.assign(config, { BILL_READER: 'none' });
    try {
      expect(await company.get('bill-reader')).toMatchObject({ isConnected: false, isEnabled: false });
      expect(await company.try('put', 'bill-reader', { isEnabled: true, rowVersion: 0 })).toBe('service_down');
    } finally {
      Object.assign(config, { BILL_READER: 'anthropic' });
    }
  });

  it('keeps to photos, to the limit of the month, and to people who enter bills', async () => {
    await agree();
    expect(errorCode(await send(Buffer.alloc(500, 1)))).toBe('file_not_photo');
    expect(errorCode(await send(PHOTO, company.owner, 'application/pdf'))).toBe('file_not_photo');
    expect(errorCode(await send(Buffer.concat([PHOTO, Buffer.alloc(5 * 1024 * 1024)])))).toBe('file_too_big');
    expect(errorCode(await send(PHOTO, await addMember(company.owner, company.id, ['sales'])))).toBe('forbidden');
    Object.assign(config, { BILL_READER_MONTHLY_LIMIT: 2 });
    const tries = await Promise.all([send(), send(), send(), send()]);
    expect(tries.map((res) => errorCode(res) ?? 'ok').sort()).toEqual(['ok', 'ok', 'photo_limit', 'photo_limit']);
    // Erasing one does not give it back: it was paid for.
    const [photo] = await company.get<BillPhotoList>('bill-photos');
    await company.send('delete', `bill-photos/${photo?.id}`);
    expect(errorCode(await send())).toBe('photo_limit');
  });
});

describe('from the photo to the form', () => {
  it('fills in supplier, items, units and GST, and leaves out what makes no sense', async () => {
    await agree();
    const supplier = await company.party('Bharat Mills', 'supplier', { gstTreatment: 'registered', gstin: '27PQRST5678K1Z1', addresses: [Seller.HOME] });
    const rice = await company.item('Basmati Rice 5kg');
    const { draft, state } = await readAs({
      supplierName: 'M/s Bharat Mills Pvt Ltd', supplierGstin: '27 pqrst5678k1z1', billNumber: ' BM/77 ', billDate: '2026-04-05', dueDate: '2026-02-31',
      cgst: '₹ 1,250.50', sgst: '1250.50', igst: 'NIL', total: '1,00,000.00',
      lines: [
        { name: 'BASMATI  RICE, 5KG', quantity: '2', unit: 'Boxes', price: '1,200.00', discountPercent: '5%', amount: '2280', expiryDate: '2027-03-31' },
        { name: 'Basmati Rice 5kg', quantity: '10', unit: 'BUNDLE', amount: '1005', price: '' },
        { name: 'Mystery', quantity: '-4', unit: 'PCS', price: 'abc' },
      ],
    });
    expect(state).toBe('read');
    expect(draft).toMatchObject({
      supplier: { id: supplier, name: 'Bharat Mills' }, supplierGstin: '27PQRST5678K1Z1', supplierNumber: 'BM/77',
      billDate: '2026-04-05', dueDate: null, cgst: '1250.50', sgst: '1250.50', igst: null, cess: null, charges: null, total: '100000.00',
      lines: [
        { item: { id: rice.itemId }, unitId: rice.boxId, quantity: '2', price: '1200.00', discount: '5', expiryDate: '2027-03-31' },
        { item: { id: rice.itemId }, unitId: null, unit: 'BUNDLE', quantity: '10', price: '100.5' },
        { name: 'Mystery', item: null, quantity: null, price: null },
      ],
    });
    expect(reader.asked[0]).toMatchObject({ model: 'test-model', messages: [{ content: [{ source: { data: PHOTO.toString('base64') } }, {}] }] });
  });

  it('does not take the buyer, a namesake or an unknown for the supplier', async () => {
    await agree();
    await company.party('Same Name', 'supplier', { gstTreatment: 'registered', gstin: '27PQRST5678K1Z1', addresses: [Seller.HOME] });
    await company.party('Only A Customer', 'customer');
    const supplierIn = async (supplierName: string, supplierGstin = '') => (await readAs({ supplierName, supplierGstin })).draft;
    expect(await supplierIn('Nobody', '27ABCDE1234F1Z5')).toMatchObject({ supplier: null, supplierGstin: null });
    expect(await supplierIn('Same Name', '29PQRST5678K1Z7')).toMatchObject({ supplier: null });
    expect(await supplierIn('Only a customer')).toMatchObject({ supplier: null });
    expect(await supplierIn('same name.')).toMatchObject({ supplier: { name: 'Same Name' } });
  });

  it('remembers what each supplier calls an item', async () => {
    await agree();
    const [one, two] = [await company.party('One', 'supplier'), await company.party('Two', 'supplier')];
    const [soap, other] = [await company.item('Lux soap'), await company.item('Other soap')];
    const bill = { supplierName: 'One', lines: [{ name: 'SOAP LX-100', quantity: '3', unit: 'BOX', price: '9' }] };
    const photo = await readAs(bill);
    expect(photo.draft?.lines[0]?.item).toBeNull();
    const name = (itemId: string, more: object = {}) => ({ partyId: one, itemId, line: 0, ...more });
    const path = `bill-photos/${photo.id}/names`;
    expect(await company.send<PhotoLine>('post', path, name(other.itemId))).toMatchObject({ item: { id: other.itemId } });
    expect(await company.send<PhotoLine>('post', path, name(soap.itemId))).toMatchObject({ item: { id: soap.itemId }, unitId: soap.boxId, quantity: '3' });
    expect(await company.try('post', path, name(soap.itemId, { line: 1 }))).toBe('validation_failed');
    expect(await company.try('post', path, name(one))).toBe('validation_failed');
    expect((await readAs(bill)).draft?.lines[0]?.item?.id).toBe(soap.itemId);
    expect((await readAs({ ...bill, supplierName: 'Two' })).draft?.lines[0]?.item).toBeNull();
    // A person chose another supplier than the one that was read.
    expect((await company.get<BillPhoto>(`bill-photos/${photo.id}?partyId=${two}`)).draft?.lines[0]?.item).toBeNull();
  });

  it('changes nothing in the books, and is erased with the photo', async () => {
    await agree();
    const { id } = await readAs({ supplierName: 'Secret Mills', total: '10' });
    expect(await company.get<{ items: unknown[] }>('bills')).toMatchObject({ items: [] });
    const file = await company.owner.get(`/companies/${company.id}/bill-photos/${id}/file`).buffer(true).parse(asBuffer).expect(200);
    expect((file.body as Buffer).equals(PHOTO)).toBe(true);
    await company.send('delete', `bill-photos/${id}`);
    expect(await company.get('bill-photos')).toEqual([]);
    for (const path of [`bill-photos/${id}`, `bill-photos/${id}/file`]) expect(await company.owner.get(`/companies/${company.id}/${path}`).then(errorCode)).toBe('not_found');
    expect(await asTenant(company.id, null, 'SELECT state, image, answer, input_tokens FROM bill_photo')).toEqual([{ state: 'done', image: null, answer: null, input_tokens: 3000 }]);
    // Forgotten ones are erased after 30 days.
    await add();
    const clean = (days: number) => withTenant(company.id, { userId: company.owner.userId }, (tx) => cleanUp(tx, company.id, new Date(Date.parse(TODAY) + days * 86_400_000)));
    await clean(29);
    expect(await company.get('bill-photos')).toHaveLength(1);
    await clean(32);
    expect(await company.get('bill-photos')).toEqual([]);
  });
});

describe('when reading fails', () => {
  const outcome = async (answer: FakeBillReader['answer']) => {
    reader.answer = answer;
    const id = await add();
    await work();
    return (await company.get<BillPhoto>(`bill-photos/${id}`)).problem;
  };

  it('says why, and never shows half a bill', async () => {
    await agree();
    expect(await outcome({ text: JSON.stringify({ ...billText(), isSupplierBill: false }) })).toBe('not_a_bill');
    expect(await outcome({ text: '{"isSupplierBill": true, "lines": [' })).toBe('unreadable');
    expect(await outcome({ text: '{"isSupplierBill": true}' })).toBe('unreadable');
    for (const stop of ['max_tokens', 'refusal', 'schema_enforcement_failed']) expect(await outcome({ stop }), stop).toBe('unreadable');
    expect(await outcome({ status: 401 })).toBe('service');
    expect(await company.get<BillPhotoList>('bill-photos')).toHaveLength(7);
  });

  it('tries again when the service is busy', async () => {
    await agree();
    reader.answer = { status: 529 };
    const id = await add();
    await expect(work()).rejects.toThrow('529');
    expect(await company.get(`bill-photos/${id}`)).toMatchObject({ state: 'waiting', problem: null });
    reader.answer = {};
    await work();
    expect(await company.get(`bill-photos/${id}`)).toMatchObject({ state: 'read' });
    // Asked twice, read once.
    await work();
    expect(reader.asked).toHaveLength(2);
  });
});
