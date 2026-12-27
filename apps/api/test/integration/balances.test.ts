import { randomUUID } from 'node:crypto';
import { todayInIndia } from '@erp/shared';
import * as fc from 'fast-check';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import type { PrintLanguage } from '../../src/kernel/print-words.ts';
import { withTenant } from '../../src/kernel/db.ts';
import { recordsThatDiffer } from '../../src/modules/accounting/reports.ts';
import { voucherHtml } from '../../src/modules/accounting/voucher-print.ts';
import { type PurchasePaper, purchaseHtml } from '../../src/modules/procurement/print.ts';
import { printedHtml } from '../../src/modules/sales/print.ts';
import { addMember, app, asTenant, type Company, ownerDb, type Person, Seller } from '../helpers.ts';

/** Papers for suppliers and customers, credits without goods, old returns, set-off and self-invoices. */

const TODAY = todayInIndia();
const YEARS = ['2020-04-01', '2039-03-31'] as const;
/** The books begin this month, so everything before was sold in another system. */
const BOOKS = `${TODAY.slice(0, 7)}-01`;
const BEFORE = new Date(Date.parse(BOOKS) - 86_400_000).toISOString().slice(0, 10);
type Made = { id: string; number: string; status?: string; approvalId?: string };
type Open = { id: string; side: string; outstanding: string; reference: string | null }[];

class Trader {
  company!: Company;
  warehouse = '';
  supplier = '';
  private bills = 0;
  static async create(seller?: Seller): Promise<Trader> {
    const trader = new Trader();
    trader.company = (seller ?? (await Seller.create())).company;
    trader.warehouse = await trader.company.warehouse();
    trader.supplier = await trader.company.party('Bharat Mills', 'supplier', { gstTreatment: 'registered', gstin: '27PQRST5678K1Z1' });
    return trader;
  }
  billBody = (lines: object[], total: string, more: object = {}) => ({
    date: TODAY, partyId: this.supplier, supplierNumber: `B/${++this.bills}`, billDate: TODAY, dueDate: TODAY,
    warehouseId: this.warehouse, notes: null, lines, total, ...more,
  });
  bill = (lines: object[], total: string, more: object = {}) => this.company.send<Made>('post', 'bills', this.billBody(lines, total, more));
  creditBody = (more: object) => ({
    date: TODAY, partyId: this.supplier, billId: null, reason: 'discount', supplierNumber: null, supplierDate: null, notes: null, amount: null, ...more,
  });
  credit = (more: object) => this.company.send<Made>('post', 'supplier-credits', this.creditBody(more));
  tryCredit = (more: object) => this.company.try('post', 'supplier-credits', this.creditBody(more));
  open = (partyId = this.supplier) => this.company.get<Open>(`parties/${partyId}/open-items`);
  balances = () => this.company.balances(...YEARS);
  cancel = (path: string) => this.company.try('post', `${path}/cancel`, { date: TODAY, reason: 'Undo it' });
  card = (itemId: string) => this.company.get<{ quantity: string; value: string }>(`stock/${itemId}`);
  private read = <T>(permissions: string[], work: (ctx: Parameters<typeof purchaseHtml>[0]) => Promise<T>) =>
    withTenant(this.company.id, { userId: this.company.owner.userId }, (tx) =>
      work({ tx, tenantId: this.company.id, actor: { userId: this.company.owner.userId }, permissions: new Set(permissions) as never }));
  paper = async (type: PurchasePaper, id: string, permissions = ['costs.view'], language: PrintLanguage = 'en') =>
    (await this.read(permissions, (ctx) => purchaseHtml(ctx, type, id, language))).html;
  slip = async (id: string, language: PrintLanguage = 'en') =>
    (await this.read(['receipts.view', 'payments.view'], (ctx) => voucherHtml(ctx, id, language))).html;
  note = async (id: string) => (await this.read([], (ctx) => printedHtml(ctx, 'sales_note', id, 'en'))).html;
  async agrees() {
    const { id, owner } = this.company;
    expect(await withTenant(id, { userId: owner.userId }, (tx) =>
      recordsThatDiffer({ tx, tenantId: id, actor: { userId: owner.userId }, permissions: new Set() }))).toBe(0);
  }
}

describe('papers for suppliers, and for money', () => {
  let trader: Trader;
  let tea: { itemId: string; unitId: string; boxId: string };
  let clerk: Person;
  let pay: (kind: 'receipt' | 'payment', partyId: string, amount: string, more?: object) => Promise<Made>;

  beforeAll(async () => {
    trader = await Trader.create();
    tea = await trader.company.item('Tea <b>', { hsnCode: '0902' });
    clerk = await addMember(trader.company.owner, trader.company.id, ['warehouse']);
    const accounts = await trader.company.accounts();
    pay = (kind, partyId, amount, more = {}) =>
      trader.company.send<Made>('post', 'vouchers', {
        kind, date: TODAY, moneyAccountId: accounts.bank, partyId, accountId: null, mode: 'bank_transfer', reference: 'UTR 77', amount, narration: null, ...more,
      });
  });

  it('a purchase order prints with prices, and without them for people who may not see costs', async () => {
    const order = await trader.company.send<Made>('post', 'purchase-orders', {
      date: TODAY, partyId: trader.supplier, warehouseId: trader.warehouse, expectedDate: TODAY, notes: 'Pack well',
      lines: [{ itemId: tea.itemId, unitId: tea.boxId, quantity: '3', price: '1234.5', discount: '0' }],
    });
    const html = await trader.paper('purchase_order', order.id);
    for (const text of ['Purchase order', order.number, 'Bharat Mills', '27PQRST5678K1Z1', 'Pune Traders', 'Deliver to', '3 BOX', '3,703.50', 'Pack well', 'Tea &#60;b&#62;']) {
      expect(html).toContain(text);
    }
    const plain = await trader.paper('purchase_order', order.id, []);
    expect(plain).toContain('3 BOX');
    expect(plain).not.toMatch(/1,234|3,703/);
    expect(await trader.paper('purchase_order', order.id, ['costs.view'], 'hi')).toContain('खरीद ऑर्डर');
    const pdf = await trader.company.owner.get(`/companies/${trader.company.id}/purchase-orders/${order.id}/pdf`).expect(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    // The supplier always gets prices, so somebody who does not see them cannot send it.
    expect(await trader.company.try('post', `purchase-orders/${order.id}/link`, {}, clerk)).toBe('forbidden');
    const { url } = await trader.company.send<{ url: string }>('post', `purchase-orders/${order.id}/link`);
    const opened = await request(app).get(new URL(url).pathname);
    expect([opened.status, opened.headers['content-type']]).toEqual([200, 'application/pdf']);
    await trader.company.send('post', `purchase-orders/${order.id}/cancel`);
    expect(await trader.paper('purchase_order', order.id)).toContain('CANCELLED');
  });

  it('goods sent back print as a debit note against the bill of the supplier', async () => {
    const bill = await trader.bill([{ kind: 'goods', itemId: tea.itemId, unitId: tea.unitId, quantity: '10', price: '100', batch: null }], '1200', { cgst: '100', sgst: '100', supplierNumber: 'BM-55' });
    const { lines } = await trader.company.get<{ lines: { id: string }[] }>(`bills/${bill.id}`);
    const back = await trader.company.send<Made>('post', 'purchase-returns', {
      date: TODAY, receiptId: null, billId: bill.id, reason: 'Damp', lines: [{ lineId: lines[0]?.id, quantity: '2' }], cgst: '20', sgst: '20',
    });
    const html = await trader.paper('purchase_return', back.id);
    for (const text of ['Debit note', 'BM-55', 'Damp', '200.00', '240.00', 'two hundred forty', 'send us your credit note']) expect(html).toContain(text);
    expect(await trader.paper('purchase_return', back.id, [])).not.toContain('240.00');
    const { url } = await trader.company.send<{ url: string }>('post', `purchase-returns/${back.id}/link`);
    expect((await request(app).get(new URL(url).pathname)).status).toBe(200);
  });

  it('money received prints as a receipt, and money paid as a slip that names the bills', async () => {
    const customer = await trader.company.party('Asha Stores');
    const receipt = await pay('receipt', customer, '1500', { mode: 'cheque', reference: '004411' });
    const html = await trader.slip(receipt.id);
    for (const text of ['Receipt', receipt.number, 'Asha Stores', 'Cheque', '004411', 'Advance', '1,500.00', 'one thousand five hundred', 'cheque being cleared']) {
      expect(html).toContain(text);
    }
    const [due] = (await trader.open()).filter((item) => item.side === 'payable');
    const paid = await pay('payment', trader.supplier, '900', { discount: '60', settlements: [{ openItemId: due?.id, amount: '960' }] });
    const slip = await trader.slip(paid.id);
    for (const text of ['Payment advice', 'BM-55', '960.00', '-60.00', '900.00', 'UTR 77']) expect(slip).toContain(text);
    expect(slip).not.toContain('Advance');
    expect(await trader.slip(paid.id, 'hi')).toContain('भुगतान की सूचना');
    const { items } = await trader.company.get<{ items: { id: string; journalId: string }[] }>('vouchers?kind=payment');
    await trader.company.send('post', `journals/${items.find((v) => v.id === paid.id)?.journalId}/cancel`, { date: TODAY, reason: 'Undo it' });
    expect(await trader.slip(paid.id)).toContain('CANCELLED');
    const { url } = await trader.company.send<{ url: string }>('post', `vouchers/${receipt.id}/link`);
    expect((await request(app).get(new URL(url).pathname)).status).toBe(200);
  });

  it('a person sees and sends only their own side of the money', async () => {
    const sales = await addMember(trader.company.owner, trader.company.id, ['sales']);
    const buyer = await addMember(trader.company.owner, trader.company.id, ['purchase']);
    const vouchers = async (kind: string) => (await trader.company.get<{ items: { id: string }[] }>(`vouchers?kind=${kind}`)).items[0]?.id;
    const [received, paid] = [await vouchers('receipt'), await vouchers('payment')];
    const status = async (who: Person, id: string | undefined) => (await who.get(`/companies/${trader.company.id}/vouchers/${id}/pdf`)).status;
    for (const who of [sales, buyer]) {
      const may = (await who.get(`/companies/${trader.company.id}`)).body as { permissions: string[] };
      expect(await status(who, received)).toBe(may.permissions.includes('receipts.view') ? 200 : 403);
      expect(await status(who, paid)).toBe(may.permissions.includes('payments.view') ? 200 : 403);
    }
    expect(await trader.company.try('get', `vouchers/${randomUUID()}/pdf`)).toBe('not_found');
  });
});

describe('a supplier takes money off without goods', () => {
  let trader: Trader;
  let tea: { itemId: string; unitId: string; boxId: string };
  const goods = (quantity: string, price: string) => ({ kind: 'goods', itemId: tea.itemId, unitId: tea.unitId, quantity, price, batch: null });
  const lineOf = async (billId: string, i = 0) => (await trader.company.get<{ lines: { id: string; creditable: string }[] }>(`bills/${billId}`)).lines[i];

  beforeAll(async () => {
    trader = await Trader.create();
    const seller = await Seller.of(trader.company);
    tea = await seller.goods('Tea', '0', '0');
  });

  it('a price difference lowers the cost of what is in stock, the bill and the GST credit', async () => {
    const bill = await trader.bill([goods('10', '100')], '1200', { cgst: '100', sgst: '100' });
    const line = await lineOf(bill.id);
    const price = (amount: string, more: object = {}) => ({
      billId: bill.id, reason: 'price', supplierNumber: `CN-${amount}`, supplierDate: TODAY, lines: [{ lineId: line?.id, amount }], ...more,
    });
    expect(await trader.tryCredit(price('1000.01'))).toBe('quantity_left');
    expect(await trader.tryCredit(price('100', { cgst: '100.01' }))).toBe('validation_failed');
    // GST changes only with a credit note of the supplier.
    expect(await trader.tryCredit(price('100', { cgst: '10', sgst: '10', supplierNumber: null, supplierDate: null }))).toBe('validation_failed');
    const made = await trader.credit(price('100', { cgst: '10', sgst: '10' }));
    expect(made.number).toMatch(/^SC/);
    expect(await trader.card(tea.itemId)).toMatchObject({ quantity: '10', value: '900.00' });
    expect(await trader.balances()).toEqual({
      Inventory: '900.00', 'Trade payables': '-1080.00', 'CGST credit awaiting 2B': '90.00', 'SGST credit awaiting 2B': '90.00',
    });
    expect(await trader.tryCredit(price('100'))).toBe('duplicate_credit');
    expect(await lineOf(bill.id)).toMatchObject({ creditable: '900.00' });
    // What goes back now is worth the new price.
    const back = await trader.company.send<Made>('post', 'purchase-returns', {
      date: TODAY, receiptId: null, billId: bill.id, reason: 'Damp', lines: [{ lineId: line?.id, quantity: '4' }], cgst: '36', sgst: '36',
    });
    expect((await trader.balances())['Trade payables']).toBe('-648.00');
    expect(await trader.cancel(`bills/${bill.id}`)).toBe('has_later_documents');
    const waiting = await trader.company.get<{ items: { sourceType: string }[] }>('gst-credit?show=open');
    expect(waiting.items.map((row) => row.sourceType).sort()).toEqual(['purchase_return', 'supplier_bill', 'supplier_credit']);
    await trader.agrees();
    const html = await trader.paper('supplier_credit', made.id);
    for (const text of ['Debit note', 'CN-100', 'Tea (Price difference)', '120.00']) expect(html).toContain(text);
    expect(html).not.toContain('send us your credit note');
    expect(await trader.cancel(`purchase-returns/${back.id}`)).toBe('ok');
    expect(await trader.cancel(`supplier-credits/${made.id}`)).toBe('ok');
    expect(await trader.cancel(`supplier-credits/${made.id}`)).toBe('already_reversed');
    expect(await trader.card(tea.itemId)).toMatchObject({ quantity: '10', value: '1000.00' });
    expect(await trader.cancel(`bills/${bill.id}`)).toBe('ok');
    expect(await trader.balances()).toEqual({});
    await trader.agrees();
  });

  it('a discount for the year is income, and becomes money the supplier owes', async () => {
    const made = await trader.credit({ amount: '500', reason: 'scheme', notes: 'Diwali target' });
    expect(await trader.balances()).toMatchObject({ 'Discount received': '-500.00', 'Advances to suppliers': '500.00' });
    expect((await trader.open()).filter((item) => item.side === 'supplier_advance')).toMatchObject([{ side: 'supplier_advance', outstanding: '500.00' }]);
    expect(await trader.paper('supplier_credit', made.id)).toContain('send us your credit note');
    const report = await trader.company.get<{ rows: { taxable: string }[] }>(`reports/purchases_by_supplier?from=${BOOKS}&to=${TODAY}`);
    expect(JSON.stringify(report.rows)).toContain('-500');
    const bill = await trader.bill([goods('1', '100')], '120', { cgst: '10', sgst: '10' });
    const [advance, due] = await Promise.all(['supplier_advance', 'payable'].map(async (side) => (await trader.open()).find((item) => item.side === side)));
    await trader.company.send('post', 'advances/allocate', { date: TODAY, advanceId: advance?.id, settlements: [{ openItemId: due?.id, amount: '120' }] });
    // Used money cannot be taken back.
    expect(await trader.cancel(`supplier-credits/${made.id}`)).not.toBe('ok');
    expect(await trader.tryCredit({ billId: bill.id, amount: '100.01' })).toBe('quantity_left');
    // The bill is paid, so this is owed to us too.
    await trader.credit({ billId: bill.id, amount: '40' });
    expect((await trader.open()).reduce((sum, item) => sum + Number(item.outstanding), 0)).toBe(420);
    await trader.agrees();
  });

  it('GST that was never taken as credit lowers the cost instead', async () => {
    const other = await Trader.create();
    const item = await other.company.item('Oil');
    const bill = await other.bill([{ kind: 'goods', itemId: item.itemId, unitId: item.unitId, quantity: '10', price: '100', batch: null }], '1200', { cgst: '100', sgst: '100', creditAllowed: false });
    expect(await other.card(item.itemId)).toMatchObject({ value: '1200.00' });
    const { lines } = await other.company.get<{ lines: { id: string }[] }>(`bills/${bill.id}`);
    await other.credit({ billId: bill.id, reason: 'price', supplierNumber: 'C1', supplierDate: TODAY, lines: [{ lineId: lines[0]?.id, amount: '100' }], cgst: '10', sgst: '10' });
    expect(await other.balances()).toEqual({ Inventory: '1080.00', 'Trade payables': '-1080.00' });
    expect((await other.company.get<{ items: object[] }>('gst-credit?show=open')).items).toEqual([]);
  });

  it('goods that go back after a discount are worth what is still charged for them', async () => {
    const bill = await trader.bill([goods('10', '100'), goods('10', '100')], '2000');
    const { lines } = await trader.company.get<{ lines: { id: string }[] }>(`bills/${bill.id}`);
    const back = (line: number, quantity: string) =>
      trader.company.send<Made>('post', 'purchase-returns', { date: TODAY, receiptId: null, billId: bill.id, reason: 'Damp', lines: [{ lineId: lines[line]?.id, quantity }] });
    const worth = async (id: string) => (await trader.company.get<{ total: string }>(`purchase-returns/${id}`)).total;
    await trader.credit({ billId: bill.id, amount: '200' });
    expect(await worth((await back(0, '5')).id)).toBe('450.00');
    expect(await worth((await back(0, '5')).id)).toBe('450.00');
    // A second discount, for what is left.
    await trader.credit({ billId: bill.id, amount: '900' });
    expect(await worth((await back(1, '10')).id)).toBe('0.00');
    await trader.agrees();
  });

  it('two people at once cannot take off more than was billed', async () => {
    const bill = await trader.bill([goods('1', '100')], '100');
    const line = await lineOf(bill.id);
    const both = await Promise.all([1, 2].map(() => trader.tryCredit({ billId: bill.id, reason: 'price', lines: [{ lineId: line?.id, amount: '60' }] })));
    expect(both.sort()).toEqual(['ok', 'quantity_left']);
  });

  it('the database itself refuses to change or remove a credit', async () => {
    const { id, owner } = trader.company;
    await expect(asTenant(id, owner.userId, 'UPDATE supplier_credit SET total = 1')).rejects.toThrow(/permission denied/);
    await expect(asTenant(id, owner.userId, 'DELETE FROM supplier_credit')).rejects.toThrow(/permission denied/);
    await expect(ownerDb.query(`UPDATE supplier_credit SET total = total + 1 WHERE tenant_id = '${id}'`)).resolves.toMatchObject({ rowCount: 0 });
  });
});

describe('credits, returns and cancelling in any order', () => {
  it('never take more than was billed, and always leave the books and the stock in step', async () => {
    const trader = await Trader.create();
    const item = await trader.company.item('Any');
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 9 }),
        fc.array(fc.record({ what: fc.constantFrom('price', 'discount', 'return', 'cancel'), size: fc.integer({ min: 1, max: 60 }) }), { minLength: 2, maxLength: 6 }),
        async (quantity, steps) => {
          const before = Number((await trader.balances())['Trade payables'] ?? 0);
          const price = '33.33';
          const goods = { kind: 'goods', itemId: item.itemId, unitId: item.unitId, quantity: String(quantity), price, batch: null };
          const value = (quantity * 33.33).toFixed(2);
          const bill = await trader.bill([goods], value);
          const lineId = (await trader.company.get<{ lines: { id: string }[] }>(`bills/${bill.id}`)).lines[0]?.id;
          const made: string[] = [];
          for (const { what, size } of steps) {
            const last = made.at(-1);
            if (what === 'cancel') {
              if (last && (await trader.cancel(last)) === 'ok') made.pop();
              continue;
            }
            const amount = `${size}.01`;
            const res =
              what === 'return'
                ? await trader.company.owner.send('post', `/companies/${trader.company.id}/purchase-returns`, {
                    date: TODAY, receiptId: null, billId: bill.id, reason: 'Any', lines: [{ lineId, quantity: String((size % quantity) + 1) }],
                  })
                : await trader.company.owner.send('post', `/companies/${trader.company.id}/supplier-credits`,
                    trader.creditBody({ billId: bill.id, reason: what, ...(what === 'price' ? { lines: [{ lineId, amount }] } : { amount }) }));
            const body = res.body as Made & { error?: { code: string } };
            expect(['quantity_left', undefined]).toContain(body.error?.code);
            if (body.id) made.push(`${what === 'return' ? 'purchase-returns' : 'supplier-credits'}/${body.id}`);
          }
          const [row] = await asTenant<{ taken: string }>(trader.company.id, trader.company.owner.userId,
            `SELECT ((SELECT coalesce(sum(goods_total), 0) FROM supplier_credit WHERE bill_id = '${bill.id}' AND NOT is_cancelled)
              + (SELECT coalesce(sum(goods_total), 0) FROM purchase_return WHERE bill_id = '${bill.id}' AND NOT is_cancelled))::text AS taken`);
          expect(Number(row?.taken)).toBeLessThanOrEqual(Number(value));
          const after = Number((await trader.balances())['Trade payables'] ?? 0);
          expect((before - after).toFixed(2)).toBe((Number(value) - Number(row?.taken)).toFixed(2));
          await trader.agrees();
        },
      ),
      { numRuns: 12 },
    );
  });
});

describe('a party that buys and sells', () => {
  let trader: Trader;
  let both: string;
  let accounts: Record<string, string>;
  const settle = (item: Open[number] | undefined, amount: string) => [{ openItemId: item?.id, amount }];
  const find = async (side: string) => (await trader.open(both)).find((item) => item.side === side);

  beforeAll(async () => {
    trader = await Trader.create();
    const seller = await Seller.of(trader.company);
    both = await trader.company.party('Both Ways', 'both', { addresses: [Seller.HOME] });
    accounts = await trader.company.accounts();
    const item = await seller.goods('Soap', '100', '10');
    await seller.invoice(both, [{ itemId: item.itemId, unitId: item.unitId, quantity: '10', price: '100' }]);
    await trader.bill([{ kind: 'expense', accountId: accounts.Rent, description: 'Godown', amount: '700' }], '700', { partyId: both, warehouseId: null, supplierNumber: 'R1' });
  });

  it('one due clears the other, and no money moves', async () => {
    const [theirs, ours] = [await find('receivable'), await find('payable')];
    const body = { date: TODAY, partyId: both, theyOwe: settle(theirs, '700'), weOwe: settle(ours, '700'), reason: null };
    const before = await trader.balances();
    expect(await trader.company.try('post', 'set-offs', { ...body, weOwe: settle(ours, '600') })).toBe('validation_failed');
    expect(await trader.company.try('post', 'set-offs', { ...body, theyOwe: settle(ours, '700') })).toBe('validation_failed');
    expect(await trader.company.try('post', 'set-offs', { ...body, partyId: trader.supplier })).toBe('validation_failed');
    const twice = await Promise.all([1, 2].map(() => trader.company.try('post', 'set-offs', body)));
    expect(twice.filter((code) => code === 'ok')).toHaveLength(1);
    expect(await trader.open(both)).toMatchObject([{ side: 'receivable', outstanding: '500.00' }]);
    const after = await trader.balances();
    expect(after['Trade payables']).toBeUndefined();
    expect(after['Trade receivables']).toBe('500.00');
    expect(after['Bank account']).toBe(before['Bank account']);
    await trader.agrees();
    const { items } = await trader.company.get<{ items: { id: string; source: string }[] }>(`journals?from=${TODAY}&to=${TODAY}`);
    await trader.company.send('post', `journals/${items.find((j) => j.source === 'set_off')?.id}/cancel`, { date: TODAY, reason: 'Undo it' });
    expect(await trader.open(both)).toHaveLength(2);
    await trader.agrees();
  });

  it('old dues to a supplier are written back as income, never mixed with a loss', async () => {
    const [theirs, ours] = [await find('receivable'), await find('payable')];
    const body = (settlements: object[]) => ({ date: TODAY, partyId: both, settlements, reason: 'Nobody asked for four years' });
    expect(await trader.company.try('post', 'write-offs', body([...settle(theirs, '1'), ...settle(ours, '1')]))).toBe('validation_failed');
    await trader.company.send('post', 'write-offs', body(settle(ours, '700')));
    await trader.company.send('post', 'write-offs', body(settle(theirs, '200')));
    const balances = await trader.balances();
    expect(balances['Old dues written back']).toBe('-700.00');
    expect(balances['Trade payables']).toBeUndefined();
    expect(balances['Bad debts']).toBe('200.00');
    await trader.agrees();
  });

  it('a large one waits for a second person', async () => {
    await addMember(trader.company.owner, trader.company.id, ['owner']);
    await trader.bill([{ kind: 'expense', accountId: accounts.Rent, description: 'Godown', amount: '60000' }], '60000', { partyId: both, warehouseId: null, supplierNumber: 'R2' });
    const ours = await find('payable');
    const made = await trader.company.send<Made>('post', 'write-offs', { date: TODAY, partyId: both, settlements: settle(ours, '60000'), reason: 'Closed long ago' });
    expect(made.status).toBe('waiting');
    expect((await find('payable'))?.outstanding).toBe('60000.00');
  });
});

describe('goods that come back without one of our invoices', () => {
  let seller: Seller;
  let trader: Trader;
  let customer: string;
  let soap: { itemId: string; unitId: string };
  const body = (lines: object[], more: object = {}) => ({
    date: TODAY, partyId: customer, warehouseId: seller.warehouse, oldInvoiceNumber: 'OLD/7', oldInvoiceDate: BEFORE, withGst: true, notes: null, lines, ...more,
  });
  const line = (more: object = {}) => ({ itemId: soap.itemId, unitId: soap.unitId, quantity: '2', price: '100', gstRate: '18', ...more });

  beforeAll(async () => {
    seller = await Seller.create();
    const { rowVersion } = await seller.company.get<{ rowVersion: number }>('opening');
    await seller.company.send('put', 'opening/start', { booksFrom: BOOKS, rowVersion });
    trader = await Trader.create(seller);
    customer = await seller.registered('Kiran Stores');
    soap = await seller.goods('Soap', '10', '60', { hsnCode: '3401' });
  });

  it('gives a credit note at the old rate, puts the goods back, and the money is the customer’s', async () => {
    const before = await trader.balances();
    const made = await seller.company.send<Made>('post', 'old-returns', body([line(), line({ quantity: '1', restock: false })]));
    expect(made.number).toMatch(/^CN/);
    const after = await trader.balances();
    const change = (name: string) => Number(after[name] ?? 0) - Number(before[name] ?? 0);
    expect([change('Sales returns'), change('Output CGST'), change('Output SGST'), change('Advances from customers')].map((n) => n.toFixed(2)))
      .toEqual(['300.00', '27.00', '27.00', '-354.00']);
    // Two of the three are good, and come in at the present average.
    expect(change('Inventory')).toBe(120);
    expect(change('Cost of goods sold')).toBe(-120);
    expect(await trader.card(soap.itemId)).toMatchObject({ quantity: '12', value: '720.00' });
    expect(await seller.company.get(`sales-notes/${made.id}`)).toMatchObject({ invoiceId: null, invoice: 'OLD/7', invoiceDate: BEFORE, total: '354.00' });
    const html = await trader.note(made.id);
    for (const text of ['Credit note', 'OLD/7', '27PQRST5678K1Z1', '354.00', '3401']) expect(html).toContain(text);
    const month = await seller.company.get<{ registered: { number: string; rate: string; taxable: string }[] }>(`gst-month?month=${TODAY.slice(0, 7)}`);
    expect(month.registered).toMatchObject([{ number: made.number, rate: '18', taxable: '-300.00' }]);
    for (const report of ['sales_register', 'sales_by_customer', 'sales_by_item']) {
      const { rows } = await seller.company.get<{ rows: object[] }>(`reports/${report}?from=${BOOKS}&to=${TODAY}`);
      expect(JSON.stringify(rows)).toContain('-300');
    }
    await trader.agrees();
  });

  it('without the old invoice there is no GST in it', async () => {
    const unknown = { oldInvoiceNumber: null, oldInvoiceDate: null };
    expect(await seller.company.try('post', 'old-returns', body([line()], unknown))).toBe('validation_failed');
    const made = await seller.company.send<Made>('post', 'old-returns', body([line({ gstRate: '0' })], { ...unknown, withGst: false }));
    expect(await seller.company.get(`sales-notes/${made.id}`)).toMatchObject({ withGst: false, cgst: '0.00', total: '200.00', invoice: null });
    expect(await trader.note(made.id)).not.toContain('CGST');
  });

  it('refuses what cannot be right', async () => {
    const attempt = (lines: object[], more: object = {}) => seller.company.try('post', 'old-returns', body(lines, more));
    const { number } = await seller.invoice(customer, [{ itemId: soap.itemId, unitId: soap.unitId, quantity: '1', price: '100' }]);
    expect(await attempt([line()], { oldInvoiceNumber: number.toLowerCase() })).toBe('invoice_is_here');
    expect(await attempt([line()], { oldInvoiceDate: BOOKS })).toBe('invoice_not_found');
    expect(await attempt([line()], { oldInvoiceDate: '2020-05-01' })).toBe('too_late_for_gst');
    expect(await attempt([line({ gstRate: '0' })])).toBe('validation_failed');
    // Never bought here, so nobody knows what one is worth.
    const fresh = await seller.goods('Brush', '0', '0');
    const brush = line({ itemId: fresh.itemId, unitId: fresh.unitId });
    expect(await attempt([brush])).toBe('validation_failed');
    expect(await attempt([{ ...brush, cost: '40' }])).toBe('ok');
    expect(await trader.card(fresh.itemId)).toMatchObject({ quantity: '2', value: '80.00' });
    await trader.agrees();
  });

  it('always waits for a second person, whatever the amount', async () => {
    const helper = await addMember(seller.company.owner, seller.company.id, ['owner']);
    const made = await seller.company.send<Made>('post', 'old-returns', body([line({ quantity: '1', price: '1' })]));
    expect(made.status).toBe('waiting');
    expect(await seller.company.try('post', `approvals/${made.approvalId}/decision`, { decision: 'approve', note: null }, helper)).toBe('ok');
  });
});

describe('purchases under reverse charge', () => {
  let trader: Trader;
  let driver: string;
  let accounts: Record<string, string>;
  let bill: Made;
  const due = () => trader.company.get<{ billId: string; lastDay: string; gst: string; lines: { lineId: string }[] }[]>('self-invoices-due');

  beforeAll(async () => {
    trader = await Trader.create();
    accounts = await trader.company.accounts();
    driver = await trader.company.party('Ramu Transport', 'supplier', { addresses: [{ ...Seller.HOME, line1: '9 Truck Yard' }] });
    const expense = (amount: string, description: string) => ({ kind: 'expense', accountId: accounts.Rent, description, amount });
    bill = await trader.bill(
      [expense('800', 'Lorry hire'), expense('200', 'Loading')], '1000',
      { partyId: driver, warehouseId: null, supplierNumber: 'LR-9', reverseCharge: true, cgst: '90', sgst: '90.01' },
    );
  });

  it('a bill from someone without a GSTIN asks for our own invoice, with a last day', async () => {
    const [row, ...others] = await due();
    expect(others).toEqual([]);
    expect(row).toMatchObject({ billId: bill.id, gst: '180.01', taxable: '1000.00' });
    expect(Date.parse(row?.lastDay ?? '') - Date.parse(TODAY)).toBe(20 * 86_400_000);
  });

  it('the invoice agrees with the GST of the bill to the paisa, and prints what the rules ask for', async () => {
    const [row] = await due();
    const lines = (first: string, second: string) =>
      (row?.lines ?? []).map(({ lineId }, i) => ({ lineId, hsnCode: i === 0 ? '9965' : '9967', gstRate: i === 0 ? first : second }));
    const make = (more: object) => trader.company.try('post', 'self-invoices', { date: TODAY, billId: bill.id, ...more });
    expect(await make({ lines: lines('10', '10') })).toBe('total_differs');
    expect(await make({ lines: lines('18', '18') })).toBe('validation_failed');
    expect(await make({ lines: lines('20', '10').slice(0, 1) })).toBe('validation_failed');
    const made = await trader.company.send<Made>('post', 'self-invoices', { date: TODAY, billId: bill.id, lines: lines('20', '10') });
    expect(made.number).toMatch(/^SI/);
    expect(await due()).toEqual([]);
    expect(await make({ lines: lines('20', '10') })).toBe('self_invoice_not_needed');
    const rows = await asTenant<{ cgst: string; sgst: string }>(trader.company.id, trader.company.owner.userId, 'SELECT sum(cgst)::text AS cgst, sum(sgst)::text AS sgst FROM self_invoice_line');
    expect(rows).toEqual([{ cgst: '90.00', sgst: '90.01' }]);
    const html = await trader.paper('self_invoice', made.id, []);
    for (const text of ['Tax invoice', made.number, 'Ramu Transport', '9 Truck Yard', '27ABCDE1234F1Z5', '9965', 'Lorry hire', '31(3)(f)', 'Maharashtra (27)', '1,180.01', 'Yes']) {
      expect(html).toContain(text);
    }
    const month = await trader.company.get<{ numbers: { kind: string; count: number }[] }>(`gst-month?month=${TODAY.slice(0, 7)}`);
    expect(month.numbers).toMatchObject([{ kind: 'self_invoice', count: 1 }]);
    expect(await trader.cancel(`bills/${bill.id}`)).toBe('has_later_documents');
    // It changes nothing in the books.
    expect((await trader.balances())['Reverse-charge GST payable']).toBe('-180.01');
  });

  it('the payment slip becomes a payment voucher that shows the GST', async () => {
    const [item] = await trader.open(driver);
    const pay = (amount: string) => trader.company.send<Made>('post', 'vouchers', {
      kind: 'payment', date: TODAY, moneyAccountId: accounts.bank, partyId: driver, accountId: null, mode: 'upi', reference: null, amount, narration: null,
      settlements: [{ openItemId: item?.id, amount }],
    });
    const html = await trader.slip((await pay('500')).id);
    for (const text of ['Payment voucher', 'LR-9: Lorry hire, Loading', '500.00', '20, 10', 'Maharashtra (27)', 'pays this GST to the government']) expect(html).toContain(text);
    // Half of 180.01, rounded.
    expect(html).toMatch(/90\.0[01]/);
  });

  it('the number from the portal is written down, printed, and holds the invoice', async () => {
    type Waiting = { id: string }[];
    const [{ id }] = (await trader.company.get<Waiting>('self-invoices-waiting')) as [{ id: string }];
    const reminders = async () => (await trader.company.get<{ selfInvoiceNumbers: number }>('home')).selfInvoiceNumbers;
    // The app does not know the turnover: a company that never made an e-invoice is not nagged.
    expect(await reminders()).toBe(0);
    const irn = 'a1'.repeat(32);
    const write = (body: object) => trader.company.try('post', `self-invoices/${id}/irn`, body);
    expect(await write({ irn: 'abc', date: TODAY })).toBe('validation_failed');
    expect(await write({ irn, date: null })).toBe('validation_failed');
    expect(await write({ irn: irn.toUpperCase(), date: TODAY })).toBe('ok');
    expect(await trader.company.get<Waiting>('self-invoices-waiting')).toEqual([]);
    expect(await trader.paper('self_invoice', id, [])).toContain(irn);
    expect(await trader.company.try('post', `self-invoices/${id}/cancel`)).toBe('e_document_active');
    expect(await write({ irn: null, date: null })).toBe('ok');
    expect(await reminders()).toBe(0);
    expect(await trader.company.get<Waiting>('self-invoices-waiting')).toHaveLength(1);
  });

  it('it can be cancelled and made again, and other bills need none', async () => {
    const { items } = await trader.company.get<{ items: { id: string }[] }>('self-invoices');
    expect(await trader.company.try('post', `self-invoices/${items[0]?.id}/cancel`)).toBe('ok');
    expect(await trader.paper('self_invoice', items[0]?.id ?? '', [])).toContain('CANCELLED');
    expect(await due()).toHaveLength(1);
    const other = await trader.bill([{ kind: 'expense', accountId: accounts.Rent, description: 'Tea', amount: '10' }], '10', { warehouseId: null });
    const { lines } = await trader.company.get<{ lines: { id: string }[] }>(`bills/${other.id}`);
    expect(await trader.company.try('post', 'self-invoices', { date: TODAY, billId: other.id, lines: [{ lineId: lines[0]?.id, hsnCode: '0902', gstRate: '10' }] })).toBe('self_invoice_not_needed');
  });
});
