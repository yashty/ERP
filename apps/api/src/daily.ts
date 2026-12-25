import { cleanUp } from './kernel/clean-up.ts';
import { withTenant } from './kernel/db.ts';
import type { Rounds } from './kernel/jobs.ts';
import { remindCustomers } from './modules/accounting/index.ts';
import { remindToPay } from './modules/billing/index.ts';
import { deleteExpired } from './modules/reporting/index.ts';

const SYSTEM = { userId: '00000000-0000-0000-0000-000000000000', requestId: 'daily' };

/** What every company gets once a day. Safe to run twice. */
export const daily: Rounds['daily'] = async (tenantId) => {
  const long = { timeout: 5 * 60_000 };
  await withTenant(tenantId, SYSTEM, (tx) => remindToPay(tx, tenantId), long);
  await withTenant(tenantId, SYSTEM, (tx) => deleteExpired(tx, tenantId), long);
  await withTenant(tenantId, SYSTEM, (tx) => cleanUp(tx, tenantId), long);
};

/** Once a day, at an hour when messages may reach people. Safe to run twice. */
export const morning: Rounds['morning'] = async (tenantId) => {
  await withTenant(tenantId, SYSTEM, (tx) => remindCustomers(tx, tenantId), { timeout: 5 * 60_000 });
};
