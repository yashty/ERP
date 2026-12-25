import type { ProductionSetting } from '@erp/shared';
import type { Ctx } from '../../kernel/context.ts';
import { assertPaid } from '../../kernel/entitlements.ts';
import { AppError } from '../../kernel/errors.ts';
import { ensureSeries } from '../../kernel/numbering.ts';
import { ensureAccounts } from '../accounting/index.ts';
import { stale } from '../masters/index.ts';

/** Off until someone switches it on, so a trader who makes nothing sees none of it. */
export async function productionSetting({ tx, tenantId }: Ctx): Promise<ProductionSetting> {
  const row = await tx.productionSetting.findUnique({ where: { tenantId } });
  return { on: row?.isOn ?? false, rowVersion: row?.rowVersion ?? 0 };
}

export async function changeProductionSetting(ctx: Ctx, { on, rowVersion }: ProductionSetting): Promise<ProductionSetting> {
  const { tx, tenantId, actor } = ctx;
  if (on) {
    await assertPaid(tx, tenantId, 'production');
    // Made now and not with the first order: that one already holds items, and these locks come before those.
    await ensureSeries(tx, { tenantId, userId: actor.userId }, 'production_order');
    await ensureSeries(tx, { tenantId, userId: actor.userId }, 'production_entry');
    await ensureAccounts(ctx, [
      { role: 'work_in_progress', name: 'Work in progress', category: 'current_asset' },
      { role: 'production_loss', name: 'Production loss', category: 'cost_of_sales' },
      { role: 'production_recovered', name: 'Production cost recovered', category: 'direct_expense' },
    ]);
  } else if ((await tx.productionOrder.count({ where: { tenantId, status: { in: ['released', 'started'] } } })) > 0) {
    throw new AppError('production_open', 'Close or cancel the open production orders first');
  }
  if (rowVersion === 0) {
    // A second person doing this at the same time gets the "changed first" error.
    await tx.productionSetting.create({ data: { tenantId, isOn: on, createdBy: actor.userId } });
  } else {
    const { count } = await tx.productionSetting.updateMany({
      where: { tenantId, rowVersion },
      data: { isOn: on, rowVersion: { increment: 1 } },
    });
    if (count === 0) throw stale();
  }
  return productionSetting(ctx);
}

export async function assertOn(ctx: Ctx): Promise<void> {
  if (!(await productionSetting(ctx)).on) throw new AppError('production_off', 'Making goods is switched off in the company settings');
}
