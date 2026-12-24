/**
 * Permissions that exist today. Each phase adds its own, following
 * docs/design/04-permissions.md.
 */
export const PERMISSIONS = [
  'company.view',
  'company.manage',
  'users.view',
  'users.manage',
  'series.view',
  'series.manage',
  'audit.view',
  'customers.view',
  'customers.manage',
  'credit.view',
  'credit.manage',
  'suppliers.view',
  'suppliers.manage',
  'items.view',
  'items.manage',
  'imports.view',
  'imports.manage',
  'data.export',
  'accounts.view',
  'accounts.manage',
  'journals.post',
  'journals.approve',
  'receipts.view',
  'receipts.create',
  'receipts.post',
  'payments.view',
  'payments.post',
  'payments.approve',
  'periods.manage',
  'periods.reopen',
  'approvals.view',
  'approvals.manage',
  'supplier_bank.view',
  'supplier_bank.manage',
  'supplier_bank.approve',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const ROLE_CODES = [
  'owner',
  'manager',
  'accountant',
  'sales',
  'purchase',
  'warehouse',
  'auditor',
] as const;
export type RoleCode = (typeof ROLE_CODES)[number];

const ACCOUNTS_VIEW = ['company.view', 'series.view', 'audit.view'] as const;
const MASTERS_VIEW = ['customers.view', 'credit.view', 'suppliers.view', 'items.view', 'imports.view'] as const;

const LEDGER_VIEW = [
  'accounts.view',
  'receipts.view',
  'payments.view',
  'approvals.view',
  'supplier_bank.view',
] as const;

/** Changing this list needs a migration that updates the roles of existing companies. */
export const ROLE_PERMISSIONS: Record<RoleCode, readonly Permission[]> = {
  owner: PERMISSIONS,
  manager: [
    ...ACCOUNTS_VIEW,
    ...MASTERS_VIEW,
    'customers.manage',
    'credit.manage',
    'suppliers.manage',
    'items.manage',
    'imports.manage',
    'data.export',
    ...LEDGER_VIEW,
    'journals.approve',
    'receipts.create',
    'receipts.post',
    'payments.approve',
    'supplier_bank.approve',
  ],
  accountant: [
    ...ACCOUNTS_VIEW,
    ...MASTERS_VIEW,
    'customers.manage',
    'suppliers.manage',
    'imports.manage',
    'data.export',
    ...LEDGER_VIEW,
    'accounts.manage',
    'journals.post',
    'receipts.create',
    'receipts.post',
    'payments.post',
    'periods.manage',
    'supplier_bank.manage',
  ],
  sales: ['customers.view', 'customers.manage', 'credit.view', 'items.view', 'receipts.view', 'receipts.create'],
  purchase: ['suppliers.view', 'suppliers.manage', 'items.view', 'items.manage', 'payments.view'],
  warehouse: ['customers.view', 'suppliers.view', 'items.view'],
  auditor: [...ACCOUNTS_VIEW, 'users.view', ...MASTERS_VIEW, 'data.export', ...LEDGER_VIEW],
};

/** Adds the right to see a thing to every right to change it. */
export function withNeededPermissions(chosen: readonly Permission[]): Permission[] {
  const wanted = new Set<string>(chosen.flatMap((p) => [p, `${p.split('.')[0]}.view`]));
  return PERMISSIONS.filter((p) => wanted.has(p));
}
