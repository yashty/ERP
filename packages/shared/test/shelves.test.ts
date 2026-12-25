import { describe, expect, it } from 'vitest';
import { readShelfCodes } from '../src/index.ts';

describe('readShelfCodes', () => {
  it('reads names and rows of names', () => {
    expect(readShelfCodes('a-08 to a-11, B-1\nRack 2')).toEqual(['A-08', 'A-09', 'A-10', 'A-11', 'B-1', 'RACK 2']);
    expect(readShelfCodes('A-02-1 से A-02-3')).toEqual(['A-02-1', 'A-02-2', 'A-02-3']);
    expect(readShelfCodes('A-1, a-1')).toEqual(['A-1']);
    // A dash is part of a name, not a row.
    expect(readShelfCodes('A-01-A-03')).toEqual(['A-01-A-03']);
  });
  it('refuses what makes no sense', () => {
    for (const text of ['', ' , ', 'A-01 to B-03', 'A-3 to A-1', 'A to C', 'A-1 to A-2 to A-3', 'A-1 to A-501', '<b>', 'x'.repeat(21)]) {
      expect(readShelfCodes(text), text).toBeNull();
    }
    expect(readShelfCodes('A-1 to A-500')).toHaveLength(500);
  });
});
