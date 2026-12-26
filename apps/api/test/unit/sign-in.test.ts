import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { isListed } from '../../src/kernel/password.ts';
import { checkCode, codeAt, fromBase32, hashRecoveryCode, newRecoveryCodes, newSecret, stepAt, toBase32 } from '../../src/kernel/totp.ts';

describe('codes from an authenticator app', () => {
  // The test values of RFC 6238, appendix B, for SHA-1.
  const secret = toBase32(Buffer.from('12345678901234567890'));
  it.each([
    [59, '94287082'],
    [1111111109, '07081804'],
    [1111111111, '14050471'],
    [1234567890, '89005924'],
    [2000000000, '69279037'],
    [20000000000, '65353130'],
  ])('at %i seconds', (seconds, code) => {
    expect(codeAt(secret, stepAt(new Date(seconds * 1000)), 8)).toBe(code);
  });
  it('base32 goes there and back', () => {
    expect(secret).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(fromBase32(secret).toString()).toBe('12345678901234567890');
    expect(newSecret()).toHaveLength(32);
  });
  it('a code works for a slightly wrong clock, once, and not later', () => {
    const now = new Date('2026-04-01T10:00:00Z');
    const step = stepAt(now);
    expect([-2, -1, 0, 1, 2].map((d) => checkCode(secret, codeAt(secret, step + d), 0, now))).toEqual([null, step - 1, step, step + 1, null]);
    expect(checkCode(secret, codeAt(secret, step), step, now)).toBeNull();
    for (const wrong of ['', '12345', 'abcdef', '1234567']) expect(checkCode(secret, wrong, 0, now)).toBeNull();
  });
  it('recovery codes are different, and forgive spaces and capitals', () => {
    const codes = newRecoveryCodes();
    expect(new Set(codes).size).toBe(8);
    const code = codes[0] ?? '';
    expect(hashRecoveryCode(` ${code.slice(0, 5).toUpperCase()}-${code.slice(5)}`)).toBe(hashRecoveryCode(code));
  });
});

it('finds a leaked password in the answer, and ignores padding', () => {
  const rest = createHash('sha1').update('password').digest('hex').toUpperCase().slice(5);
  expect(isListed(rest, `0018A45C4D1DEF81644B54AB7F969B88D65:1\r\n${rest}:52256179\r\n`)).toBe(true);
  expect(isListed(rest, `${rest}:0\r\n0018A45C4D1DEF81644B54AB7F969B88D65:1`)).toBe(false);
});
