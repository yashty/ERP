import { PAYROLL_TYPES, payrollRulesSchema, type PayrollChoices, type PayrollRules, type PayrollSetting, type PayrollSettingInput, todayInIndia } from '@erp/shared';
import { type Ctx, toDate } from '../../kernel/context.ts';
import { assertPaid } from '../../kernel/entitlements.ts';
import { AppError } from '../../kernel/errors.ts';
import { ensureSeries } from '../../kernel/numbering.ts';
import { ensureAccounts } from '../accounting/index.ts';
import { stale } from '../masters/index.ts';

/** The confirmed rates for a month, or nothing. No rate is ever filled in by the program. */
async function findRules({ tx }: Pick<Ctx, 'tx'>, month: string): Promise<PayrollRules | null> {
  const row = await tx.payrollRuleSet.findFirst({ where: { effectiveFrom: { lte: toDate(month) } }, orderBy: { effectiveFrom: 'desc' } });
  return row ? payrollRulesSchema.parse(row.rules) : null;
}
export async function rulesFor(ctx: Pick<Ctx, 'tx'>, month: string): Promise<PayrollRules> {
  const rules = await findRules(ctx, month);
  if (!rules) throw new AppError('payroll_rules_missing', 'No confirmed rates for salaries are loaded');
  return rules;
}
/** The rates that a stored pay run was made with. */
export async function rulesByCode({ tx }: Pick<Ctx, 'tx'>, code: string): Promise<PayrollRules> {
  return payrollRulesSchema.parse((await tx.payrollRuleSet.findUniqueOrThrow({ where: { code } })).rules);
}

const thisMonth = () => `${todayInIndia().slice(0, 8)}01`;

/** Off until someone switches it on, so a company that pays elsewhere sees none of it. */
export async function payrollSetting(ctx: Ctx): Promise<PayrollSetting> {
  const { tx, tenantId } = ctx;
  const row = await tx.payrollSetting.findUnique({ where: { tenantId } });
  const rules = await findRules(ctx, thisMonth());
  return {
    on: row?.isOn ?? false,
    pf: row?.pf ?? false,
    pfCode: row?.pfCode ?? null,
    esi: row?.esi ?? false,
    esiCode: row?.esiCode ?? null,
    professionalTax: row?.professionalTax ?? false,
    rowVersion: row?.rowVersion ?? 0,
    rules: rules && { code: rules.code, fictional: rules.fictional, confirmedBy: rules.confirmedBy, confirmedOn: rules.confirmedOn },
  };
}

export async function changePayrollSetting(ctx: Ctx, input: PayrollSettingInput): Promise<PayrollSetting> {
  const { tx, tenantId, actor } = ctx;
  const { on, rowVersion, ...rest } = input;
  if (on) {
    await assertPaid(tx, tenantId, 'payroll');
    for (const type of PAYROLL_TYPES) await ensureSeries(tx, { tenantId, userId: actor.userId }, type);
    await ensureAccounts(ctx, [
      { role: 'salaries', name: 'Salaries from pay runs', category: 'indirect_expense' },
      { role: 'employer_contributions', name: "Employer's PF and ESI", category: 'indirect_expense' },
      { role: 'salaries_payable', name: 'Salaries payable', category: 'current_liability' },
      { role: 'pf_payable', name: 'PF payable', category: 'current_liability' },
      { role: 'esi_payable', name: 'ESI payable', category: 'current_liability' },
      { role: 'professional_tax_payable', name: 'Professional tax payable', category: 'current_liability' },
      { role: 'salary_tax_payable', name: 'TDS on salaries payable', category: 'current_liability' },
      { role: 'staff_advances', name: 'Staff advances', category: 'current_asset' },
    ]);
  } else if ((await tx.payRun.count({ where: { tenantId, status: { in: ['draft', 'waiting'] } } })) > 0) {
    throw new AppError('payroll_open', 'Finish or cancel the open pay runs first');
  }
  const data = { isOn: on, ...rest };
  if (rowVersion === 0) await tx.payrollSetting.create({ data: { ...data, tenantId, createdBy: actor.userId } });
  else {
    const { count } = await tx.payrollSetting.updateMany({ where: { tenantId, rowVersion }, data: { ...data, rowVersion: { increment: 1 } } });
    if (count === 0) throw stale();
  }
  return payrollSetting(ctx);
}

export async function assertOn({ tx, tenantId }: Ctx) {
  const row = await tx.payrollSetting.findUnique({ where: { tenantId } });
  if (!row?.isOn) throw new AppError('payroll_off', 'Salaries are switched off in the company settings');
  return row;
}

export async function payrollChoices({ tx, tenantId }: Ctx): Promise<PayrollChoices> {
  const byName = { orderBy: { name: 'asc' } } as const;
  const [warehouses, salespeople, accounts] = [
    await tx.warehouse.findMany({ where: { tenantId, isActive: true, isTransit: false, jobWorkerId: null }, ...byName }),
    await tx.salesperson.findMany({ where: { tenantId, isActive: true }, ...byName }),
    await tx.account.findMany({ where: { tenantId, isActive: true, moneyKind: { not: null } }, ...byName }),
  ];
  const short = ({ id, name }: { id: string; name: string }) => ({ id, name });
  return {
    warehouses: warehouses.map(short),
    salespeople: salespeople.map(short),
    moneyAccounts: accounts.map((account) => ({ ...short(account), kind: account.moneyKind as 'cash' | 'bank' })),
  };
}
