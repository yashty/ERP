import { deflateRawSync } from 'node:zlib';
import { gstinCheckDigitFits, isGstin, type ItemInput, itemInputSchema, partyInputSchema, stateOfGstin } from '@erp/shared';
import { describe, expect, it } from 'vitest';
import { guessMapping, readAmount, readHsn, readState, readUnit } from '../../src/modules/masters/columns.ts';
import { assertUnpacksSafely, readSheet, writeSheet } from '../../src/modules/masters/excel.ts';
import { makeExcel } from '../excel-helpers.ts';

/** A zip with one entry whose header lies about its size. */
function zipOf(content: Buffer): Buffer {
  const data = deflateRawSync(content);
  const name = Buffer.from('a.xml');
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(10, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(10, 24);
  central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(30 + name.length + data.length, 16);
  return Buffer.concat([local, name, data, central, name, end]);
}

describe('reading Excel files', () => {
  it('refuses a small file that unpacks to a huge one', () => {
    const bomb = zipOf(Buffer.alloc(60 * 1024 * 1024));
    expect(bomb.length).toBeLessThan(100_000);
    expect(() => assertUnpacksSafely(bomb)).toThrow(/too big/);
    expect(() => assertUnpacksSafely(zipOf(Buffer.alloc(1000)))).not.toThrow();
  });

  it('refuses files that are not Excel', async () => {
    for (const bad of [Buffer.from('Name,Unit\nA,PCS'), Buffer.alloc(0), Buffer.from('PK\x05\x06'), zipOf(Buffer.from('<a/>'))]) {
      await expect(readSheet(bad)).rejects.toThrow(/not an Excel/);
    }
  });

  it('skips title rows and blank rows, and keeps Excel row numbers', async () => {
    const file = await makeExcel([
      ['Sharma Traders'],
      [],
      ['Name', 'Price', 'Date', 'Sum'],
      ['Tea', 0.1 + 0.2, new Date('2026-04-01'), { formula: 'B4*2', result: 12.5 }],
      [],
      [{ richText: [{ text: 'Cof' }, { text: 'fee' }] }, 9876543210],
    ]);
    expect(await readSheet(file)).toEqual({
      headers: ['Name', 'Price', 'Date', 'Sum'],
      rows: [
        { rowNumber: 4, cells: ['Tea', '0.3', '2026-04-01', '12.5'] },
        { rowNumber: 6, cells: ['Coffee', '9876543210'] },
      ],
    });
  });

  it('writes text that looks like a formula as text', async () => {
    const { rows } = await readSheet(await writeSheet('a', ['Name', 'Note'], [['=1+1', '@SUM(A1)']]));
    expect(rows[0]?.cells).toEqual(['=1+1', '@SUM(A1)']);
  });
});

describe('understanding what people write', () => {
  it('matches common column titles', () => {
    expect(guessMapping('customers', ['Sr', 'Party Name', 'GSTIN/UIN', 'Mobile No.', 'Address', 'State Name', 'Pin Code'])).toEqual({
      name: 1, gstin: 2, phone: 3, line1: 4, stateCode: 5, pincode: 6,
    });
    expect(guessMapping('items', ['नाम', 'UOM', 'Rate', 'HSN Code'])).toEqual({ name: 0, unit: 1, salePrice: 2, hsnCode: 3 });
  });

  it('reads amounts, HSN codes, states and units', () => {
    expect(readAmount('₹ 1,00,000.50')).toBe('100000.50');
    expect(readAmount('Rs. 45')).toBe('45');
    expect([readHsn('402'), readHsn('0402'), readHsn('40210'), readHsn('8471 30')]).toEqual(['0402', '0402', '040210', '847130']);
    expect(['Maharashtra', '27', '27-Maharashtra', 'Orissa', '7', 'Tamilnadu', 'Atlantis', '270'].map(readState)).toEqual([
      '27', '27', '27', '21', '07', '33', undefined, undefined,
    ]);
    const units = [{ code: 'PCS', name: 'Pieces' }, { code: 'KG', name: 'Kilogram' }];
    expect(['pcs', 'Nos.', 'kilogram', 'Kgs', 'barrel'].map((u) => readUnit(u, units)?.code)).toEqual(['PCS', 'PCS', 'KG', 'KG', undefined]);
  });

  it('checks a GSTIN', () => {
    expect(isGstin('27AAPFU0939F1ZV')).toBe(true);
    expect(stateOfGstin('27AAPFU0939F1ZV')).toBe('27');
    expect(gstinCheckDigitFits('27AAPFU0939F1ZV')).toBe(true);
    expect(gstinCheckDigitFits('27AAPFU0993F1ZV')).toBe(false);
    for (const bad of ['', '27AAPFU0939F1Z', '99AAPFU0939F1ZV', '27aapfu0939f1zv', '27AAPFU0939F1ZVX']) expect(isGstin(bad)).toBe(false);
  });
});

describe('rules shared by forms and imports', () => {
  const unitId = '01a2a90d-75a2-719b-abbb-f8cd6a466486';
  const item: ItemInput = {
    name: 'Tea', sku: null, barcode: null, kind: 'stocked', hsnCode: null, groupId: null, unitId, packs: [],
    mrp: null, salePrice: '10', trackBatch: false, trackExpiry: false, checkOnArrival: false, trackSerial: false, warrantyMonths: null, isActive: true,
  };
  const bad = (change: object) => itemInputSchema.safeParse({ ...item, ...change }).error?.issues[0]?.path[0];
  it('items', () => {
    expect(itemInputSchema.parse({ ...item, sku: ' tea-1 ', barcode: '  ' })).toMatchObject({ sku: 'TEA-1', barcode: null });
    expect(bad({ trackExpiry: true })).toBe('trackExpiry');
    expect(bad({ kind: 'service', trackBatch: true })).toBe('trackBatch');
    expect(bad({ packs: [{ unitId, quantity: '12' }] })).toBe('packs');
    expect(bad({ hsnCode: '12345' })).toBe('hsnCode');
    for (const price of ['-1', '1e5', '1.23456', 'abc', '1,000']) expect(bad({ salePrice: price })).toBe('salePrice');
    expect(bad({ salePrice: 10 })).toBe('salePrice');
  });
  it('a GSTIN goes with being registered', () => {
    const party = {
      name: 'Asha Stores', isCustomer: true, isSupplier: false, gstTreatment: 'unregistered', gstin: null, contactName: null,
      phone: '+91 98765-43210', email: null, priceListId: null, addresses: [], isActive: true,
    };
    expect(partyInputSchema.parse(party).phone).toBe('+919876543210');
    expect(partyInputSchema.safeParse({ ...party, gstTreatment: 'registered' }).success).toBe(false);
    expect(partyInputSchema.safeParse({ ...party, gstin: '27AAPFU0939F1ZV' }).success).toBe(false);
    expect(partyInputSchema.safeParse({ ...party, isCustomer: false }).success).toBe(false);
  });
});
