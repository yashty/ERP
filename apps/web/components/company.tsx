'use client';
import type { Company, Permission } from '@erp/shared';
import { createContext, use } from 'react';

/** The menu. The server checks the same permissions again on every request. */
export const NAV = [
  { key: 'customers', permission: 'customers.view' },
  { key: 'suppliers', permission: 'suppliers.view' },
  { key: 'items', permission: 'items.view' },
  { key: 'import', permission: 'imports.view' },
] as const satisfies NavItem[];
/** Shown together under "Settings". */
export const SETTINGS_NAV = [
  { key: 'company', permission: 'company.view' },
  { key: 'warehouses', permission: 'items.view' },
  { key: 'units', permission: 'items.view' },
  { key: 'price-lists', label: 'priceLists', permission: 'items.view' },
  { key: 'users', permission: 'users.view' },
  { key: 'series', permission: 'series.view' },
  { key: 'audit', permission: 'audit.view' },
] as const satisfies NavItem[];

interface NavItem {
  /** The last part of the address. */
  key: string;
  label?: string;
  permission: Permission;
}

interface Value {
  company: Company;
  can: (permission: Permission) => boolean;
  /** API path of this company. */
  path: string;
}
export const CompanyContext = createContext<Value | null>(null);

export function useCompany(): Value {
  const value = use(CompanyContext);
  if (!value) throw new Error('useCompany needs the company layout');
  return value;
}
