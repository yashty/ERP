'use client';
import type { Company, CompanyPart, Permission } from '@erp/shared';
import { createContext, use } from 'react';

/**
 * The menu: sections, and the pages in each. The server checks the same permissions again on
 * every request.
 */
export const NAV = [
  { section: 'home', pages: [{ key: 'home', permission: null }] },
  {
    section: 'sales',
    pages: [
      { key: 'invoices', group: 'billing', permission: 'invoices.view' },
      { key: 'sales-notes', group: 'billing', label: 'salesNotes', permission: 'credit_notes.view' },
      { key: 'sales-orders', group: 'orders', label: 'salesOrders', permission: 'sales_orders.view' },
      { key: 'quotations', group: 'orders', permission: 'sales_orders.view' },
      { key: 'order-requests', group: 'orders', label: 'orderRequests', permission: 'sales_orders.view' },
      { key: 'field', group: 'orders', permission: 'field.order' },
      { key: 'sales-agreements', group: 'orders', label: 'salesAgreements', permission: 'sales_orders.view' },
      { key: 'deliveries', group: 'delivery', permission: 'deliveries.view' },
      { key: 'trips', group: 'delivery', label: 'trips', permission: 'deliveries.view' },
      { key: 'customers', group: 'customers', permission: 'customers.view' },
      { key: 'salespeople', group: 'customers', permission: 'salespeople.manage' },
      { key: 'receipts', group: 'money', permission: 'receipts.view' },
      { key: 'collections', group: 'money', permission: 'receipts.view' },
      { key: 'cheques-received', group: 'money', label: 'chequesReceived', permission: 'receipts.view' },
      { key: 'customer-dues', group: 'money', label: 'customerDues', permission: 'receipts.view' },
      { key: 'reminders', group: 'money', permission: 'receipts.view' },
    ],
  },
  {
    section: 'purchases',
    pages: [
      { key: 'suppliers', group: 'suppliers', permission: 'suppliers.view' },
      { key: 'small-suppliers', group: 'suppliers', label: 'smallSuppliers', permission: 'payments.view' },
      { key: 'reorder', group: 'ordering', permission: 'purchase_orders.view' },
      { key: 'requisitions', group: 'ordering', permission: 'requisitions.view' },
      { key: 'rfqs', group: 'ordering', permission: 'rfqs.view' },
      { key: 'purchase-agreements', group: 'ordering', label: 'purchaseAgreements', permission: 'purchase_orders.view' },
      { key: 'purchase-orders', group: 'ordering', label: 'purchaseOrders', permission: 'purchase_orders.view' },
      { key: 'goods-receipts', group: 'receiving', label: 'goodsReceipts', permission: 'goods_receipts.view' },
      { key: 'bills', group: 'receiving', permission: 'bills.view' },
      { key: 'self-invoices', group: 'receiving', label: 'selfInvoices', permission: 'bills.view' },
      { key: 'freight-charges', group: 'receiving', label: 'freightCharges', permission: 'bills.view' },
      { key: 'purchase-returns', group: 'returns', label: 'purchaseReturns', permission: 'purchase_returns.view' },
      { key: 'supplier-credits', group: 'returns', label: 'supplierCredits', permission: 'bills.view' },
      { key: 'claims', group: 'returns', label: 'claims', permission: 'bills.view' },
      { key: 'payments', group: 'money', permission: 'payments.view' },
      { key: 'cheques-issued', group: 'money', label: 'chequesIssued', permission: 'payments.view' },
      { key: 'supplier-dues', group: 'money', label: 'supplierDues', permission: 'payments.view' },
    ],
  },
  {
    section: 'stock',
    pages: [
      { key: 'stock', group: 'goods', permission: 'stock.view' },
      { key: 'items', group: 'goods', permission: 'items.view' },
      { key: 'serials', group: 'goods', permission: 'stock.view' },
      { key: 'expiring', group: 'goods', permission: 'stock.view' },
      { key: 'shelves', group: 'warehouse', permission: 'stock.view' },
      { key: 'picking', group: 'warehouse', permission: 'picking.view' },
      { key: 'quality-checks', group: 'warehouse', label: 'qualityChecks', permission: 'stock.view' },
      { key: 'stock-transfers', group: 'changes', label: 'stockTransfers', permission: 'stock.view' },
      { key: 'adjustments', group: 'changes', permission: 'stock.view' },
      { key: 'counts', group: 'changes', permission: 'stock.view' },
      { key: 'price-lists', group: 'setup', label: 'priceLists', permission: 'items.view' },
      { key: 'schemes', group: 'setup', permission: 'items.view' },
      { key: 'warehouses', group: 'setup', permission: 'items.view' },
      { key: 'units', group: 'setup', permission: 'items.view' },
    ],
  },
  {
    section: 'production',
    pages: [
      { key: 'make', permission: 'production.view', part: 'production' },
      { key: 'production-orders', label: 'productionOrders', permission: 'production.view', part: 'production' },
      { key: 'job-work', label: 'jobWork', permission: 'production.view', part: 'production' },
      { key: 'recipes', permission: 'production.view', part: 'production' },
      { key: 'trace', permission: 'production.view', part: 'production' },
    ],
  },
  {
    section: 'payroll',
    pages: [
      { key: 'staff', permission: 'payroll.view', part: 'payroll' },
      { key: 'attendance', permission: 'payroll.view', part: 'payroll' },
      { key: 'payroll', permission: 'payroll.view', part: 'payroll' },
      { key: 'payroll-dues', label: 'payrollDues', permission: 'payroll.view', part: 'payroll' },
    ],
  },
  {
    section: 'accounts',
    pages: [
      { key: 'day-book', label: 'dayBook', permission: 'accounts.view' },
      { key: 'ledger', permission: 'accounts.view' },
      { key: 'trial-balance', label: 'trialBalance', permission: 'accounts.view' },
      { key: 'profit-loss', label: 'profitLoss', permission: 'accounts.view' },
      { key: 'balance-sheet', label: 'balanceSheet', permission: 'accounts.view' },
      { key: 'transfers', permission: 'accounts.view' },
      { key: 'bank', permission: 'accounts.view' },
      { key: 'chart', permission: 'accounts.view' },
      { key: 'opening', permission: 'accounts.view' },
      { key: 'periods', permission: 'accounts.view' },
    ],
  },
  {
    section: 'gst',
    pages: [
      { key: 'gst-month', label: 'gstMonth', permission: 'gst.view' },
      { key: 'gst-credit', label: 'gstCredit', permission: 'gst.view' },
      { key: 'tax-payments', label: 'taxPayments', permission: 'gst.view' },
      { key: 'gst-rates', label: 'gstRates', permission: 'items.view' },
      { key: 'e-documents', label: 'eDocuments', permission: 'gst.view' },
    ],
  },
  {
    section: 'reports',
    pages: [
      { key: 'reports', permission: null },
      { key: 'exports', permission: 'data.export' },
    ],
  },
  { section: 'approvals', pages: [{ key: 'approvals', permission: null }] },
  {
    section: 'settings',
    pages: [
      { key: 'company', permission: 'company.view' },
      { key: 'billing', permission: 'billing.view' },
      { key: 'users', permission: 'users.view' },
      { key: 'roles', permission: 'users.view' },
      { key: 'limits', permission: 'company.view' },
      { key: 'sales-settings', label: 'salesSettings', permission: 'company.view' },
      { key: 'series', permission: 'series.view' },
      { key: 'import', permission: 'imports.view' },
      { key: 'support', permission: 'support.view' },
      { key: 'audit', permission: 'audit.view' },
    ],
  },
] as const satisfies { section: string; pages: NavItem[] }[];

interface NavItem {
  /** The last part of the address. */
  key: string;
  label?: string;
  /** A heading in the menu, for sections with many pages. Pages of a group stand together. */
  group?: string;
  /** `null`: every member may open it. */
  permission: Permission | null;
  /** Hidden until the company switches this part on. */
  part?: CompanyPart;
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
