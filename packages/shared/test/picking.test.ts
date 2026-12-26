import { describe, expect, it } from 'vitest';
import { readScan, sameCode } from '../src/index.ts';

const line = (id: string, more: object = {}) => ({ id, sku: null, barcode: '8901234567890', batch: null, shelf: 'A-1', left: '1', ...more });

describe('readScan', () => {
  it('finds the item by barcode or code, at the shelf the person stands at', () => {
    const lines = [line('1'), line('2', { shelf: 'B-1' }), line('3', { barcode: null, sku: 'TEA-5' })];
    expect(readScan(' 8901234567890 ', lines)).toMatchObject({ is: 'line', line: { id: '1' } });
    expect(readScan('8901234567890', lines, 'B-1')).toMatchObject({ is: 'line', line: { id: '2' } });
    expect(readScan('tea-5', lines, 'B-1')).toMatchObject({ is: 'line', line: { id: '3' } });
    expect(readScan('b-1', lines)).toEqual({ is: 'shelf', shelf: 'B-1' });
  });
  it('refuses what is not wanted', () => {
    expect(readScan('999', [line('1')])).toEqual({ is: 'unknown' });
    expect(readScan('8901234567890', [line('1', { left: '0' })])).toEqual({ is: 'enough' });
  });
  it('tells batches apart', () => {
    const lines = [line('1', { batch: 'B1' }), line('2', { batch: 'B2' })];
    expect(readScan('8901234567890/b2', lines)).toMatchObject({ is: 'line', line: { id: '2' } });
    expect(readScan('8901234567890/B3', lines)).toEqual({ is: 'wrong_batch' });
    // The code of the maker says nothing about the batch.
    expect(readScan('8901234567890', lines)).toMatchObject({ is: 'batch', line: { id: '1' } });
  });
});

it('a UPC code is the same with and without its zero, and short numbers are not', () => {
  expect(sameCode('012345678905', '0012345678905')).toBe(true);
  expect(sameCode('0123', '123')).toBe(false);
});
