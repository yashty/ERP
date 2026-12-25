import type { GstMonth, ImportJob, ImportKind, ReportResult } from '@erp/shared';
import { describe, expect, it } from 'vitest';
import { handlers } from '../../src/handlers.ts';
import { withTenant } from '../../src/kernel/db.ts';
import { processEvent } from '../../src/kernel/jobs.ts';
import { redis } from '../../src/kernel/redis.ts';
import { recordsThatDiffer } from '../../src/modules/accounting/reports.ts';
import { makeExcel, upload } from '../excel-helpers.ts';
import { asTenant, Company, Seller } from '../helpers.ts';

/**
 * A rehearsal of docs/pilot.md. A company moves in from Excel lists as an old program writes them, works for a month,
 * and its books are compared with `Old`: a second, much simpler set of books, kept here in whole paise and with none of
 * the program's own arithmetic. It plays the system that the pilot company goes on using beside ours.
 */
const TODAY = Seller.TODAY;
const [y = 0, m = 0] = TODAY.split('-').map(Number);
const FIRST = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 10);
const MONTH = FIRST.slice(0, 7);
const LAST = new Date(Date.UTC(y, m - 1, 0)).toISOString().slice(0, 10);
const DAYS = Number(LAST.slice(8));
const day = (n: number) => `${MONTH}-${String(n).padStart(2, '0')}`;
const BEFORE = new Date(Date.UTC(y, m - 2, -20)).toISOString().slice(0, 10);
const indian = (date: string) => date.split('-').reverse().join('/');

/** Half away from zero, for whole numbers. */
const share = (value: number, part: number, whole: number) => Math.floor((2 * value * part + whole) / (2 * whole));
const rupees = (paise: number) => `${paise < 0 ? '-' : ''}${Math.floor(Math.abs(paise) / 100)}.${String(Math.abs(paise) % 100).padStart(2, '0')}`;

/** Always the same month, so that a failure can be repeated. */
let seed = 20_261;
const chance = (below: number) => {
  seed = (seed * 48_271) % 2_147_483_647;
  return seed % below;
};
const pick = <T>(list: T[]): T => list[chance(list.length)] as T;

class Old {
  accounts: Record<string, number> = {};
  dues: Record<string, number> = {};
  stock: Record<string, { quantity: number; value: number }> = {};
  post(entry: Record<string, number>) {
    expect(Object.values(entry).reduce((a, b) => a + b, 0)).toBe(0);
    for (const [name, amount] of Object.entries(entry)) this.accounts[name] = (this.accounts[name] ?? 0) + amount;
  }
  owes(name: string, amount: number) {
    this.dues[name] = (this.dues[name] ?? 0) + amount;
  }
  /** What the goods that leave had cost, by the average so far. The last one takes what is left. */
  take(item: string, quantity: number): number {
    const card = this.stock[item];
    if (!card) throw new Error(item);
    const cost = quantity === card.quantity ? card.value : share(card.value, quantity, card.quantity);
    card.quantity -= quantity;
    card.value -= cost;
    return cost;
  }
  put(item: string, quantity: number, value: number) {
    const card = (this.stock[item] ??= { quantity: 0, value: 0 });
    card.quantity += quantity;
    card.value += value;
  }
}

const ITEMS = Array.from({ length: 12 }, (_, n) => ({
  name: `${['Assam tea', 'Toor dal', 'Basmati rice', 'Sugar'][n % 4]} ${n + 1}`, quantity: 200 + n * 37, cost: 4_050 + n * 733, price: 6_199 + n * 917, rate: [10, 20][n % 2] as number,
}));
const CUSTOMERS = Array.from({ length: 10 }, (_, n) => ({ name: `${['Ganesh', 'Asha', 'Noor'][n % 3]} Stores ${n + 1}`, state: n % 4 === 3 ? '24' : '27', due: n % 2 ? 0 : 125_050 + n * 10_033 }));
const SUPPLIERS = [{ name: 'Bharat Mills', due: 4_500_075 }, { name: 'Shakti Foods', due: 0 }];
const BANK = 25_000_000;
const CASH = 1_234_550;

describe('a month of the pilot', () => {
  it('moves in from Excel, and at the end agrees with the old books to the paisa', async () => {
    const company = await Company.create();
    const unlimited = setInterval(() => void redis.del(`rate:user:${company.owner.userId}`), 200);
    try {
      const actor = { userId: company.owner.userId };
      const old = new Old();
      const at = <T>(path: string) => company.get<T>(path);

      // Day 1 ------------------------------------------------------------------------------------
      const details = await at<{ rowVersion: number }>('details');
      await company.send('put', 'details', {
        legalName: 'Pune Traders', gstScheme: 'regular', gstin: '27ABCDE1234F1Z5', phone: null, email: null,
        line1: '1 Yard', line2: null, city: 'Pune', stateCode: '27', pincode: '411001', rowVersion: details.rowVersion,
      });
      const { rowVersion } = await at<{ rowVersion: number }>('opening');
      await company.send('put', 'opening/start', { booksFrom: FIRST, rowVersion });
      const bringIn = async (kind: ImportKind, rows: unknown[][]) => {
        const file = await makeExcel(rows as never);
        const { id, mapping } = (await upload(company.owner, company.id, kind, file).expect(201)).body as ImportJob;
        const job = await company.send<ImportJob>('put', `imports/${id}/mapping`, { mapping, updateExisting: false });
        expect([kind, job.counts]).toMatchObject([kind, { create: rows.length - 1, error: 0 }]);
        await company.send('post', `imports/${id}/confirm`);
        const [event] = await asTenant<{ id: string }>(company.id, null, `SELECT id FROM outbox_event WHERE type = 'import.confirmed' ORDER BY created_at DESC LIMIT 1`);
        await processEvent(handlers, { tenantId: company.id, eventId: event?.id ?? '' });
        expect((await at<ImportJob>(`imports/${id}`)).status).toBe('done');
      };
      await bringIn('customers', [
        ['Party Name', 'GSTIN/UIN', 'State', 'Address line 1', 'City', 'PIN code'],
        ...CUSTOMERS.map((c, n) => [c.name, `${c.state}PQRS${String.fromCodePoint(65 + n)}5678K1Z1`, c.state === '27' ? 'Maharashtra' : 'Gujarat', '1 Road', 'City', '411001']),
      ]);
      await bringIn('suppliers', [['Ledger Name', 'State'], ...SUPPLIERS.map((s) => [s.name, 'Maharashtra'])]);
      await bringIn('items', [['Stock Item', 'UOM', 'HSN Code', 'Rate'], ...ITEMS.map((i) => [i.name, 'Nos', '1006', `₹${rupees(i.price)}`])]);
      await bringIn('opening_stock', [['Item', 'Quantity', 'Cost per unit'], ...ITEMS.map((i) => [i.name, i.quantity, Number(rupees(i.cost))])]);
      const dues = (list: { name: string; due: number }[]) => [['Party', 'Bill No', 'Date', 'Pending amount'], ...list.filter((p) => p.due > 0).map((p, n) => [p.name, `OLD/${n}`, indian(BEFORE), Number(rupees(p.due))])];
      await bringIn('customer_dues', dues(CUSTOMERS));
      await bringIn('supplier_dues', dues(SUPPLIERS));

      const ids = (list: { id: string; name: string }[]) => Object.fromEntries(list.map((one) => [one.name, one.id]));
      const items = (await at<{ items: { id: string; name: string; unitId: string }[] }>('items?status=all')).items;
      const parties = { ...ids((await at<{ items: { id: string; name: string }[] }>('parties?kind=customer')).items), ...ids((await at<{ items: { id: string; name: string }[] }>('parties?kind=supplier')).items) };
      const goods = (name: string) => {
        const item = items.find((one) => one.name === name);
        return { itemId: item?.id, unitId: item?.unitId };
      };
      for (const rate of [10, 20]) {
        await company.send('put', 'gst-rates', { itemIds: ITEMS.filter((i) => i.rate === rate).map((i) => goods(i.name).itemId), from: FIRST, treatment: 'taxable', gstRate: String(rate), cessRate: '0' });
      }
      const accounts = await company.accounts();
      await company.send('post', 'opening', {
        bills: [], lines: [{ accountId: accounts.bank, debit: rupees(BANK) }, { accountId: accounts.cash, debit: rupees(CASH) }],
      });
      for (const item of ITEMS) old.put(item.name, item.quantity, item.quantity * item.cost);
      for (const { name, due } of CUSTOMERS) old.owes(name, due);
      for (const { name, due } of SUPPLIERS) old.owes(name, -due);
      const receivable = CUSTOMERS.reduce((sum, c) => sum + c.due, 0);
      const payable = SUPPLIERS.reduce((sum, s) => sum + s.due, 0);
      const inventory = ITEMS.reduce((sum, i) => sum + i.quantity * i.cost, 0);
      // The old balance sheet says that the rest is the owner's.
      const capital = receivable + inventory + BANK + CASH - payable;
      expect(await at('opening')).toMatchObject({ difference: rupees(-capital) });
      await company.send('post', 'opening', { bills: [], lines: [{ accountId: accounts.capital, credit: rupees(capital) }] });
      expect(await at('opening')).toMatchObject({ difference: '0.00' });
      old.post({ receivable, inventory, bank: BANK, cash: CASH, payable: -payable, capital: -capital });

      // The old names against ours, and one list to compare them with.
      const NAMES: Record<string, string[]> = {
        // Money that is not set against a bill waits as an advance. The old program knows only what someone owes.
        receivable: ['receivables', 'customer_advances'], payable: ['payables', 'supplier_advances'], inventory: ['inventory'], bank: ['bank'], cash: ['cash'], capital: ['capital'],
        rent: ['Rent'], sales: ['sales'], returns: ['sales_returns'], cogs: ['cost_of_goods_sold'], gst: ['output_igst', 'output_cgst', 'output_sgst'], rounding: ['round_off'],
      };
      const compare = async (when: string) => {
        const { rows } = await at<{ rows: { accountId: string; account: string; closing: string }[] }>(`trial-balance?from=${FIRST}&to=${LAST}`);
        const paise = (text: string) => Number(text.replace('.', ''));
        const ours = Object.entries(NAMES).map(([name, roles]) => {
          const mine = new Set(roles.map((role) => accounts[role]));
          expect([name, [...mine].includes(undefined)]).toEqual([name, false]);
          return [name, rows.filter((r) => mine.has(r.accountId)).reduce((sum, r) => sum + paise(r.closing), 0)];
        });
        expect([when, Object.fromEntries(ours)]).toEqual([when, Object.fromEntries(Object.keys(NAMES).map((name) => [name, old.accounts[name] ?? 0]))]);
        // Nothing may sit in an account that the old books do not have.
        const known = new Set(Object.values(NAMES).flat().map((role) => accounts[role]));
        expect([when, rows.filter((r) => !known.has(r.accountId) && r.closing !== '0.00')]).toEqual([when, []]);
        const report = async (key: string, query: string) => {
          const { columns, rows: found } = await at<ReportResult>(`reports/${key}?${query}`);
          return found.map((row) => Object.fromEntries(columns.map((column, i) => [column.key, row.cells[i]])));
        };
        const value = await report('stock_value', `from=${FIRST}&to=${LAST}`);
        expect([when, Object.fromEntries(value.map((r) => [r.item, [Number(r.quantity), r.value]]))]).toEqual([
          when, Object.fromEntries(Object.entries(old.stock).filter(([, c]) => c.quantity > 0).map(([name, c]) => [name, [c.quantity, rupees(c.value)]])),
        ]);
        const owed = (await Promise.all(['receivable', 'payable'].map((side) => at<{ rows: { name: string; total: string; advance: string }[] }>(`dues?side=${side}`))))
          .flatMap(({ rows: list }, n) => list.map((r) => [r.name, rupees((n ? -1 : 1) * Math.round((Number(r.total) - Number(r.advance)) * 100))]));
        expect([when, Object.fromEntries(owed.filter(([, amount]) => amount !== '0.00'))]).toEqual([
          when, Object.fromEntries(Object.entries(old.dues).filter(([, amount]) => amount !== 0).map(([name, amount]) => [name, rupees(amount)])),
        ]);
      };
      await compare('day 1');

      // The month ---------------------------------------------------------------------------------
      const warehouse = await company.warehouse();
      /** The invoices, with their first line, because that one may come back. */
      const sold: { id: string; customer: string; near: boolean; first: { item: string; quantity: number; net: number; gst: number; cost: number } }[] = [];
      let bills = 0;
      const tax = (value: number, rate: number, near: boolean) => (near ? 2 * share(value, rate, 200) : share(value, rate, 100));
      const settle = async (kind: 'receipt' | 'payment', party: string, date: string, amount: number, by: 'bank' | 'cash') => {
        await company.send('post', 'vouchers', {
          kind, date, moneyAccountId: accounts[by], partyId: parties[party], accountId: null, mode: by === 'bank' ? 'upi' : 'cash', reference: null, amount: rupees(amount), narration: null,
          discount: '0', tds: '0', settlements: [],
        });
        const sign = kind === 'receipt' ? 1 : -1;
        old.post({ [by]: sign * amount, [kind === 'receipt' ? 'receivable' : 'payable']: -sign * amount });
        old.owes(party, -sign * amount);
      };
      const output = { near: 0, far: 0 };
      for (let n = 1; n <= DAYS; n++) {
        const date = day(n);
        for (let i = 0; i < 2; i++) {
          const customer = pick(CUSTOMERS);
          const near = customer.state === '27';
          const lines = [...new Set([pick(ITEMS), pick(ITEMS), pick(ITEMS)])].map((item) => ({ item, quantity: 1 + chance(9), percent: pick([0, 0, 5, 12]) }));
          const { id } = await company.send<{ id: string }>('post', 'invoices', {
            date, dueDate: date, partyId: parties[customer.name], warehouseId: warehouse, orderId: null, reference: null, notes: null, shipTo: null, sentToAnother: false, charges: '0',
            lines: lines.map((l) => ({ ...goods(l.item.name), quantity: String(l.quantity), price: rupees(l.item.price), discount: String(l.percent) })),
          });
          let value = 0;
          let gst = 0;
          let cost = 0;
          const done = lines.map(({ item, quantity, percent }) => {
            const net = share(quantity * item.price, 100 - percent, 100);
            const line = { item: item.name, quantity, net, gst: tax(net, item.rate, near), cost: old.take(item.name, quantity) };
            value += net;
            gst += line.gst;
            cost += line.cost;
            return line;
          });
          const total = share(value + gst, 1, 100) * 100;
          old.post({ receivable: total, sales: -value, gst: -gst, rounding: value + gst - total });
          old.post({ cogs: cost, inventory: -cost });
          old.owes(customer.name, total);
          output[near ? 'near' : 'far'] += gst;
          const [first] = done;
          if (first) sold.push({ id, customer: customer.name, near, first });
        }
        if (n % 4 === 0) {
          const supplier = pick(SUPPLIERS);
          const item = pick(ITEMS);
          const quantity = 20 + chance(60);
          const price = item.cost + chance(400) - 200;
          const value = quantity * price;
          await company.send('post', 'bills', {
            date, partyId: parties[supplier.name], supplierNumber: `S/${++bills}`, billDate: date, dueDate: date, warehouseId: warehouse, notes: null,
            lines: [{ kind: 'goods', ...goods(item.name), quantity: String(quantity), price: rupees(price), batch: null }], total: rupees(value),
          });
          old.put(item.name, quantity, value);
          old.post({ inventory: value, payable: -value });
          old.owes(supplier.name, -value);
        }
        if (n % 3 === 0) await settle('receipt', pick(sold).customer, date, 50_000 + chance(90_000), pick(['bank', 'cash']));
        if (n % 9 === 0) await settle('payment', pick(SUPPLIERS).name, date, 150_000 + chance(900_000), 'bank');
        if (n === 10 || n === 20) {
          // A wrong invoice is cancelled the same day. Its goods come back at the cost they left with.
          const customer = CUSTOMERS[0] as (typeof CUSTOMERS)[number];
          const item = pick(ITEMS);
          const { id } = await company.send<{ id: string }>('post', 'invoices', {
            date, dueDate: date, partyId: parties[customer.name], warehouseId: warehouse, orderId: null, reference: null, notes: null, shipTo: null, sentToAnother: false, charges: '0',
            lines: [{ ...goods(item.name), quantity: '7', price: '99', discount: '0' }],
          });
          await company.send('post', `invoices/${id}/cancel`, { date, reason: 'Wrong customer' });
          // The first line of the last invoice comes back whole, and goes on the shelf at the cost it left with.
          const last = sold.at(-1);
          if (!last) throw new Error('Nothing was sold');
          const { lines } = await at<{ lines: { id: string }[] }>(`invoices/${last.id}`);
          const { item: name, quantity, net, gst, cost } = last.first;
          await company.send('post', 'sales-notes', {
            kind: 'credit', reason: 'return', invoiceId: last.id, date, withGst: true, warehouseId: warehouse, notes: null, lines: [{ lineId: lines[0]?.id, quantity: String(quantity), restock: true }],
          });
          const total = share(net + gst, 1, 100) * 100;
          old.post({ returns: net, gst, receivable: -total, rounding: total - net - gst });
          old.post({ inventory: cost, cogs: -cost });
          old.put(name, quantity, cost);
          old.owes(last.customer, -total);
          output[last.near ? 'near' : 'far'] -= gst;
        }
        if (n === 5) {
          await company.send('post', 'journals', { date, narration: 'Rent', lines: [{ accountId: accounts.Rent, debit: '15000' }, { accountId: accounts.bank, credit: '15000' }] });
          old.post({ rent: 1_500_000, bank: -1_500_000 });
        }
        if (n % 7 === 0) await compare(`day ${n}`);
      }

      // The end of the month -------------------------------------------------------------------------
      await compare('end of the month');
      const { sales = 0, returns = 0 } = old.accounts;
      const gst = await at<GstMonth>(`gst-month?month=${MONTH}`);
      expect(gst.outward).toMatchObject({ taxable: rupees(-sales - returns), igst: rupees(output.far), cgst: rupees(output.near / 2), sgst: rupees(output.near / 2) });
      const differ = await withTenant(company.id, actor, (tx) => recordsThatDiffer({ tx, tenantId: company.id, actor, permissions: new Set() }));
      expect(differ).toBe(0);
    } finally {
      clearInterval(unlimited);
    }
  }, 120_000);
});
