'use client';
import type { Company, Permission } from '@erp/shared';
import { createContext, use } from 'react';

/**
 * The menu: sections, and the pages in each. The server checks the same permissions again on
 * every request.
 */
export const NAV = [
  {
    section: 'sales',
    pages: [
      { key: 'customers', permission: 'customers.view' },
      { key: 'receipts', permission: 'receipts.view' },
      { key: 'customer-dues', label: 'customerDues', permission: 'receipts.view' },
    ],
  },
  {
    section: 'purchases',
    pages: [
      { key: 'suppliers', permission: 'suppliers.view' },
      { key: 'payments', permission: 'payments.view' },
      { key: 'supplier-dues', label: 'supplierDues', permission: 'payments.view' },
    ],
  },
  {
    section: 'stock',
    pages: [
      { key: 'items', permission: 'items.view' },
      { key: 'price-lists', label: 'priceLists', permission: 'items.view' },
      { key: 'warehouses', permission: 'items.view' },
      { key: 'units', permission: 'items.view' },
    ],
  },
  {
    section: 'accounts',
    pages: [
      { key: 'day-book', label: 'dayBook', permission: 'accounts.view' },
      { key: 'ledger', permission: 'accounts.view' },
      { key: 'trial-balance', label: 'trialBalance', permission: 'accounts.view' },
      { key: 'transfers', permission: 'accounts.view' },
      { key: 'bank', permission: 'accounts.view' },
      { key: 'chart', permission: 'accounts.view' },
      { key: 'opening', permission: 'accounts.view' },
      { key: 'periods', permission: 'accounts.view' },
    ],
  },
  { section: 'approvals', pages: [{ key: 'approvals', permission: null }] },
  {
    section: 'settings',
    pages: [
      { key: 'company', permission: 'company.view' },
      { key: 'users', permission: 'users.view' },
      { key: 'roles', permission: 'users.view' },
      { key: 'limits', permission: 'company.view' },
      { key: 'series', permission: 'series.view' },
      { key: 'import', permission: 'imports.view' },
      { key: 'audit', permission: 'audit.view' },
    ],
  },
] as const satisfies { section: string; pages: NavItem[] }[];

interface NavItem {
  /** The last part of the address. */
  key: string;
  label?: string;
  /** `null`: every member may open it. */
  permission: Permission | null;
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
