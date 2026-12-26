'use client';
import { Money, todayInIndia, financialYearOf } from '@erp/shared';
import { useLocale, useTranslations } from 'next-intl';

/** "1234567.5" becomes "12,34,567.50". Works on text, so no paise are lost. */
export function rupees(amount: string): string {
  const [, sign = '', whole = '0', paise = ''] = /^(-?)(\d+)(?:\.(\d+))?$/.exec(amount) ?? [];
  const head = whole.slice(0, -3).replaceAll(/\B(?=(\d\d)+$)/g, ',');
  return `${sign}${head ? `${head},` : ''}${whole.slice(-3)}.${paise.padEnd(2, '0')}`;
}

export function useFormat() {
  const t = useTranslations('reports');
  // India's order of day and month, whatever the browser is set to.
  const locale = useLocale() === 'hi' ? 'hi-IN' : 'en-IN';
  const show = (value: Date, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, options).format(value);
  const zone = { timeZone: 'Asia/Kolkata' };
  const at = (date: string) => new Date(`${date}T00:00:00Z`);
  return {
    date: (date: string) => show(at(date), { dateStyle: 'medium', timeZone: 'UTC' }),
    month: (date: string) => show(at(date), { month: 'long', year: 'numeric', timeZone: 'UTC' }),
    moment: (time: string) => show(new Date(time), { dateStyle: 'medium', timeStyle: 'short', ...zone }),
    /** The Indian date of a moment. */
    day: (time: string) => show(new Date(time), { dateStyle: 'medium', ...zone }),
    /** "1,200.00 Dr". Accountants read the side, not a minus sign. */
    balance: (amount: string) => {
      const money = Money.of(amount);
      if (money.isZero()) return '0.00';
      return amount.startsWith('-')
        ? t('cr', { amount: rupees(money.negate().toString()) })
        : t('dr', { amount: rupees(amount) });
    },
  };
}

/** Typed text as money; zero while it is empty or not a number yet. */
export function moneyOf(text: string): Money {
  return /^\d{1,13}(\.\d{1,2})?$/.test(text.trim()) ? Money.of(text.trim()) : Money.ZERO;
}

const monthStart = (date: string) => `${date.slice(0, 8)}01`;
function dayBefore(date: string): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() - 1);
  return value.toISOString().slice(0, 10);
}
export type Preset = 'thisMonth' | 'lastMonth' | 'thisYear' | 'lastYear';
export function presetRange(preset: Preset): { from: string; to: string } {
  const today = todayInIndia();
  const year = financialYearOf(today);
  switch (preset) {
    case 'thisMonth':
      return { from: monthStart(today), to: today };
    case 'lastMonth': {
      const to = dayBefore(monthStart(today));
      return { from: monthStart(to), to };
    }
    case 'thisYear':
      return { from: `${year}-04-01`, to: today };
    case 'lastYear':
      return { from: `${year - 1}-04-01`, to: `${year}-03-31` };
  }
}
