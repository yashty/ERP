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
  ],
  accountant: [
    ...ACCOUNTS_VIEW,
    ...MASTERS_VIEW,
    'customers.manage',
    'suppliers.manage',
    'imports.manage',
    'data.export',
  ],
  sales: ['customers.view', 'customers.manage', 'credit.view', 'items.view'],
  purchase: ['suppliers.view', 'suppliers.manage', 'items.view', 'items.manage'],
  warehouse: ['customers.view', 'suppliers.view', 'items.view'],
  auditor: [...ACCOUNTS_VIEW, 'users.view', ...MASTERS_VIEW, 'data.export'],
};
