import { type ReportResult, todayInIndia } from '@erp/shared';
import { describe, expect, it } from 'vitest';
import { Seller } from '../helpers.ts';

/** Orders whose goods did not move by the day that was agreed. */

const TODAY = todayInIndia();
const later = new Date(Date.parse(TODAY) + 3 * 86_400_000).toISOString().slice(0, 10);

describe('late orders', () => {
  it('lists what is still to come, from the day after it was due, until the order is closed', async () => {
    const seller = await Seller.create();
    const { company } = seller;
    const tea = await seller.goods('Tea', '100', '50');
    const customer = await seller.customer('Asha Stores');
    const supplier = await company.party('Bharat Mills', 'supplier', {});
    const item = { itemId: tea.itemId, unitId: tea.unitId, price: '60' };
    const sale = await company.send<{ id: string }>('post', 'sales-orders', {
      kind: 'order', date: TODAY, dueDate: TODAY, partyId: customer, warehouseId: seller.warehouse, reference: null, notes: null,
      lines: [{ ...item, quantity: '10' }],
    });
    await company.send('post', 'purchase-orders', {
      date: TODAY, expectedDate: TODAY, partyId: supplier, warehouseId: seller.warehouse, notes: null, lines: [{ ...item, quantity: '7' }],
    });
    await seller.invoice(customer, [{ ...item, quantity: '4', orderLineId: (await company.get<{ lines: { id: string }[] }>(`sales-orders/${sale.id}`)).lines[0]?.id }], { orderId: sale.id });
    const run = (key: string, to: string) => company.get<ReportResult>(`reports/${key}?to=${to}`);
    const column = (result: ReportResult, key: string) => result.rows.map((row) => row.cells[result.columns.findIndex((c) => c.key === key)]);
    // Due today is not late yet.
    expect((await run('late_to_customers', TODAY)).count).toBe(0);
    expect((await run('late_from_suppliers', TODAY)).count).toBe(0);
    const toThem = await run('late_to_customers', later);
    expect([column(toThem, 'quantity'), column(toThem, 'daysLate')]).toEqual([['6'], ['3']]);
    expect(column(await run('late_from_suppliers', later), 'quantity')).toEqual(['7']);
    await company.send('post', `sales-orders/${sale.id}/close`);
    expect((await run('late_to_customers', later)).count).toBe(0);
  });
});
