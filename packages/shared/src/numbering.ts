import { financialYearLabel } from './dates.ts';

export const DOCUMENT_TYPES = [
  'quotation',
  'sales_order',
  'delivery',
  'dispatch',
  'sales_invoice',
  'credit_note',
  'debit_note',
  'receipt',
  'purchase_requisition',
  'rfq',
  'purchase_order',
  'goods_receipt',
  'supplier_bill',
  'purchase_return',
  'supplier_credit',
  'claim',
  'sales_agreement',
  'purchase_agreement',
  'freight_charge',
  'self_invoice',
  'payment',
  'contra',
  'journal',
  'stock_transfer',
  'transfer_invoice',
  'stock_adjustment',
  'pick_list',
  'production_order',
  'production_entry',
  'job_work_challan',
  'job_work_return',
  'pay_run',
  'staff_payment',
] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

export const DEFAULT_PREFIXES: Record<DocumentType, string> = {
  quotation: 'QT',
  sales_order: 'SO',
  delivery: 'DC',
  dispatch: 'TRP',
  sales_invoice: 'INV',
  credit_note: 'CN',
  debit_note: 'DN',
  receipt: 'RCT',
  purchase_requisition: 'REQ',
  rfq: 'RFQ',
  purchase_order: 'PO',
  goods_receipt: 'GR',
  supplier_bill: 'BILL',
  purchase_return: 'PR',
  supplier_credit: 'SC',
  freight_charge: 'FC',
  claim: 'CLM',
  sales_agreement: 'SAG',
  purchase_agreement: 'PAG',
  self_invoice: 'SI',
  payment: 'PAY',
  contra: 'CTR',
  journal: 'JV',
  stock_transfer: 'ST',
  transfer_invoice: 'TI',
  stock_adjustment: 'SA',
  pick_list: 'PL',
  production_order: 'MO',
  production_entry: 'PE',
  job_work_challan: 'JW',
  job_work_return: 'JR',
  pay_run: 'SAL',
  staff_payment: 'SP',
};

/** Not every company uses these. They get their series when the part is switched on. */
export const LATER_TYPES: readonly DocumentType[] = ['production_order', 'production_entry', 'job_work_challan', 'job_work_return'];
export const PAYROLL_TYPES: readonly DocumentType[] = ['pay_run', 'staff_payment'];

/** Within a series these may not go back in time. Other entries may be added late. */
export const DATE_ORDERED_TYPES: readonly DocumentType[] = [
  'delivery',
  'sales_invoice',
  'credit_note',
  'debit_note',
  'transfer_invoice',
  'job_work_challan',
  'self_invoice',
];

/**
 * Tax documents. Each further GSTIN numbers its own, with a letter and the state code in front:
 * I07 for invoices of Delhi. The main GSTIN uses the general series.
 */
export const GSTIN_SERIES = { sales_invoice: 'I', credit_note: 'C', debit_note: 'D', transfer_invoice: 'T', self_invoice: 'S' } as const satisfies Partial<
  Record<DocumentType, string>
>;

/** GST limit on document numbers: CGST Rule 46(b), rule T12 in docs/tax-rules.md. */
export const MAX_DOCUMENT_NUMBER_LENGTH = 16;
export const SERIES_PREFIX_PATTERN = /^[A-Z][A-Z0-9-]*$/;

export function formatDocumentNumber(
  series: { prefix: string; padWidth: number },
  financialYear: number,
  number: bigint | number,
): string {
  return [
    series.prefix,
    financialYearLabel(financialYear),
    String(number).padStart(series.padWidth, '0'),
  ].join('/');
}

export function seriesFits(series: { prefix: string; padWidth: number }): boolean {
  return formatDocumentNumber(series, 2026, 1).length <= MAX_DOCUMENT_NUMBER_LENGTH;
}
