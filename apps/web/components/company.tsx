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
      { key: 'invoices', permission: 'invoices.view' },
      { key: 'sales-agreements', label: 'salesAgreements', permission: 'sales_orders.view' },
      { key: 'sales-orders', label: 'salesOrders', permission: 'sales_orders.view' },
      { key: 'order-requests', label: 'orderRequests', permission: 'sales_orders.view' },
      { key: 'field', permission: 'field.order' },
      { key: 'quotations', permission: 'sales_orders.view' },
      { key: 'trips', label: 'trips', permission: 'deliveries.view' },
      { key: 'deliveries', permission: 'deliveries.view' },
      { key: 'sales-notes', label: 'salesNotes', permission: 'credit_notes.view' },
      { key: 'customers', permission: 'customers.view' },
      { key: 'salespeople', permission: 'salespeople.manage' },
      { key: 'receipts', permission: 'receipts.view' },
      { key: 'collections', permission: 'receipts.view' },
      { key: 'cheques-received', label: 'chequesReceived', permission: 'receipts.view' },
      { key: 'customer-dues', label: 'customerDues', permission: 'receipts.view' },
      { key: 'reminders', permission: 'receipts.view' },
    ],
  },
  {
    section: 'purchases',
    pages: [
      { key: 'suppliers', permission: 'suppliers.view' },
      { key: 'reorder', permission: 'purchase_orders.view' },
      { key: 'requisitions', permission: 'requisitions.view' },
      { key: 'rfqs', permission: 'rfqs.view' },
      { key: 'purchase-agreements', label: 'purchaseAgreements', permission: 'purchase_orders.view' },
      { key: 'purchase-orders', label: 'purchaseOrders', permission: 'purchase_orders.view' },
      { key: 'goods-receipts', label: 'goodsReceipts', permission: 'goods_receipts.view' },
      { key: 'bills', permission: 'bills.view' },
      { key: 'purchase-returns', label: 'purchaseReturns', permission: 'purchase_returns.view' },
      { key: 'supplier-credits', label: 'supplierCredits', permission: 'bills.view' },
      { key: 'claims', label: 'claims', permission: 'bills.view' },
      { key: 'freight-charges', label: 'freightCharges', permission: 'bills.view' },
      { key: 'self-invoices', label: 'selfInvoices', permission: 'bills.view' },
      { key: 'payments', permission: 'payments.view' },
      { key: 'cheques-issued', label: 'chequesIssued', permission: 'payments.view' },
      { key: 'supplier-dues', label: 'supplierDues', permission: 'payments.view' },
      { key: 'small-suppliers', label: 'smallSuppliers', permission: 'payments.view' },
    ],
  },
  {
    section: 'stock',
    pages: [
      { key: 'stock', permission: 'stock.view' },
      { key: 'items', permission: 'items.view' },
      { key: 'serials', permission: 'stock.view' },
      { key: 'quality-checks', label: 'qualityChecks', permission: 'stock.view' },
      { key: 'shelves', permission: 'stock.view' },
      { key: 'picking', permission: 'picking.view' },
      { key: 'stock-transfers', label: 'stockTransfers', permission: 'stock.view' },
      { key: 'adjustments', permission: 'stock.view' },
      { key: 'counts', permission: 'stock.view' },
      { key: 'expiring', permission: 'stock.view' },
      { key: 'price-lists', label: 'priceLists', permission: 'items.view' },
      { key: 'schemes', permission: 'items.view' },
      { key: 'warehouses', permission: 'items.view' },
      { key: 'units', permission: 'items.view' },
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
