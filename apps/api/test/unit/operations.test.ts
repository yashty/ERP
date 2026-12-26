import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { countError, countJob, countRequest, exporter, watchOutbox } from '../../src/kernel/metrics.ts';
import { scrub } from '../../src/kernel/report-error.ts';
import { reminderFor } from '../../src/modules/billing/reminders.ts';

it('every alert uses a number that the programs really give', async () => {
  countRequest('/companies/{companyId}', 'GET', 200, 12);
  countJob('done', 5);
  countError('api');
  watchOutbox(() => Promise.resolve({ oldestSeconds: 7, failed: 2 }));
  const server = createServer((req, res) => exporter.getMetricsRequestHandler(req, res));
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const text = await (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/metrics`)).text();
  server.close();
  expect(text).toContain('le="0.5"');
  expect(text).toMatch(/erp_outbox_oldest_seconds(\{[^}]*\})? 7/);
  const rules = readFileSync(new URL('../../../../infra/monitoring/alerts.yml', import.meta.url), 'utf8');
  const used = new Set(rules.match(/erp_[a-z_]+/g));
  // The backup is measured where the database runs.
  used.delete('erp_backup_last_success_seconds');
  expect(used.size).toBeGreaterThan(4);
  for (const name of used) expect(text).toMatch(new RegExp(`^${name}[ {]`, 'm'));
});

it('an error report holds nothing a customer typed', () => {
  const report = scrub({
    type: undefined,
    message: 'Secret',
    user: { email: 'Secret' },
    request: { url: 'Secret', data: 'Secret' },
    breadcrumbs: [{ message: 'Secret' }],
    extra: { body: 'Secret' },
    tags: { requestId: 'r1' },
    exception: {
      values: [{ type: 'PrismaError', value: 'Secret', stacktrace: { frames: [{ filename: 'a.ts', lineno: 3, vars: { x: 'Secret' }, context_line: 'Secret' }] } }],
    },
  });
  expect(JSON.stringify(report)).not.toContain('Secret');
  expect(report).toMatchObject({ tags: { requestId: 'r1' }, exception: { values: [{ type: 'PrismaError', stacktrace: { frames: [{ filename: 'a.ts', lineno: 3 }] } }] } });
});

describe('reminders to pay', () => {
  const day = (n: number) => new Date(Date.UTC(2026, 3, 1, 9) + n * 24 * 60 * 60 * 1000);
  /** What a company hears, on which day, when the daily job runs at some time of the day. */
  const heard = (row: { trialEndsAt: Date; paidUntil: Date | null; live: boolean }, hour = 0.3) =>
    Array.from({ length: 80 }, (_, n) => [n, reminderFor(row, day(n + hour))] as const).filter(([, type]) => type);

  it('come once each: before the trial ends, when payment is late, and when changes stop', () => {
    const trial = { trialEndsAt: day(14), paidUntil: null, live: false };
    for (const hour of [0, 0.3, 0.9]) expect(heard(trial, hour).map(([, type]) => type)).toEqual(['trial_ending', 'payment_late', 'account_read_only']);
    expect(heard(trial).map(([n]) => n)).toEqual([11, 14, 21]);
    expect(heard({ ...trial, live: true }).map(([n]) => n)).toEqual([14, 21]);
    expect(heard({ ...trial, paidUntil: day(44), live: true }).map(([n]) => n)).toEqual([44, 51]);
  });
});
