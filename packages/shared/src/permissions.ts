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

export const ROLE_PERMISSIONS: Record<RoleCode, readonly Permission[]> = {
  owner: PERMISSIONS,
  manager: ['company.view', 'series.view', 'audit.view'],
  accountant: ['company.view', 'series.view', 'audit.view'],
  sales: [],
  purchase: [],
  warehouse: [],
  auditor: ['company.view', 'users.view', 'series.view', 'audit.view'],
};
