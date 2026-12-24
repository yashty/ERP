import { createHmac } from 'node:crypto';
import { accountState } from '@erp/shared';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/kernel/config.ts';
import { isSigned } from '../../src/modules/billing/razorpay.ts';

const day = (n: number) => new Date(Date.UTC(2026, 3, 1) + n * 24 * 60 * 60 * 1000);

describe('when a company may work', () => {
  const at = (now: number, paid: number | null = null) =>
    accountState({ trialEndsAt: day(14), paidUntil: paid === null ? null : day(paid) }, day(now)).state;

  it('trial, then a week of grace, then read-only', () => {
    expect([0, 13.99, 14, 20.99, 21, 400].map((n) => at(n))).toEqual(['trial', 'trial', 'grace', 'grace', 'read_only', 'read_only']);
  });
  it('paid, then a week of grace, then read-only, until paid again', () => {
    expect([10, 43.99, 44, 51].map((n) => at(n, 44))).toEqual(['active', 'active', 'grace', 'read_only']);
    expect(at(51, 81)).toBe('active');
  });
});

describe('messages from Razorpay', () => {
  it('need the right signature over the same bytes', () => {
    const body = Buffer.from('{"event":"subscription.charged"}');
    const right = createHmac('sha256', 'secret').update(body).digest('hex');
    expect(isSigned(body, right, 'secret')).toBe(true);
    expect(isSigned(Buffer.from('{"event":"subscription.halted"}'), right, 'secret')).toBe(false);
    for (const wrong of [undefined, '', 'x', right.toUpperCase(), right.slice(1)]) expect(isSigned(body, wrong, 'secret')).toBe(false);
    // Without a secret nothing is signed, not even with an empty one.
    expect(isSigned(body, createHmac('sha256', '').update(body).digest('hex'), '')).toBe(false);
  });
  it('the app does not start with billing half set up', () => {
    expect(() => loadConfig({ BILLING_PROVIDER: 'razorpay', RAZORPAY_KEY_ID: 'a', RAZORPAY_KEY_SECRET: 'b' })).toThrow('RAZORPAY_WEBHOOK_SECRET');
  });
});
