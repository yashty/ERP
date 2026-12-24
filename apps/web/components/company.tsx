'use client';
import type { Company, Permission } from '@erp/shared';
import { createContext, use } from 'react';

/** The menu. The server checks the same permissions again on every request. */
export const NAV = [
  { key: 'users', permission: 'users.view' },
  { key: 'series', permission: 'series.view' },
  { key: 'audit', permission: 'audit.view' },
] as const satisfies { key: string; permission: Permission }[];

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
