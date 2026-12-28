import { randomUUID } from 'node:crypto';
import { daysInMonth, REPORTS, todayInIndia } from '@erp/shared';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { routes } from '../../src/app.ts';
import { withTenant } from '../../src/kernel/db.ts';
import { issueNumber } from '../../src/kernel/numbering.ts';
import { runImport } from '../../src/modules/masters/index.ts';
import { makeExport } from '../../src/modules/reporting/exports.ts';
import { redis } from '../../src/kernel/redis.ts';
import { MONTH, PERSON } from '../payroll-helpers.ts';
import { fullExport } from '../../src/modules/reporting/full-export.ts';
import { billText } from '../fake-bill-reader.ts';
import { addMember, asTenant, Company, errorCode, Person, Seller } from '../helpers.ts';
import { asBuffer, makeExcel, readSheetOrEmpty, unzipAll, upload } from '../excel-helpers.ts';

let alice: Person;
let bob: Person;
let companyA: string;
let companyB: string;
let excel: Buffer;
/** Ids that belong to company B, by path parameter. */
let idsOfB: Record<string, string>;

const first = <T>(rows: T[]): T => {
  const row = rows[0];
  if (row === undefined) throw new Error('Expected a row');
  return row;
};

const NIL = '00000000-0000-0000-0000-000000000000';
const PLACE = { line1: null, city: null, stateCode: null, pincode: null };
const ITEM = {
  name: 'Taken over', sku: null, barcode: null, kind: 'stocked', hsnCode: null, groupId: null, unitId: NIL,
  packs: [], mrp: null, salePrice: null, trackBatch: false, trackExpiry: false, isActive: true,
};
const PARTY = {
  name: 'Taken over', isCustomer: true, isSupplier: false, gstTreatment: 'unregistered', gstin: null,
  contactName: null, phone: null, email: null, priceListId: null, addresses: [], isActive: true,
};
const WAREHOUSE = { name: 'Taken over', ...PLACE, isDefault: false, isActive: true };
const UNIT = { code: 'EVIL', name: 'Evil', decimals: 0, isActive: true };
const DETAILS = { legalName: 'Taken over', gstScheme: null, gstin: null, phone: null, email: null, ...PLACE, line2: null };
const C = '/companies/{companyId}';
const TODAY = todayInIndia();
const LAST = new Date(Date.UTC(Number(TODAY.slice(0, 4)), Number(TODAY.slice(5, 7)) - 1, 0)).toISOString().slice(0, 10);
const DATES = `from=${TODAY.slice(0, 8)}01&to=${TODAY}`;
const SETTLE = [{ openItemId: NIL, amount: '1' }];
/** Query values for the endpoints that need them. */
const QUERIES: Record<string, string> = {
  [`get ${C}/parties`]: '?kind=customer&status=all',
  [`get ${C}/parties/export`]: '?kind=customer&status=all',
  [`get ${C}/search`]: '?q=secret',
  [`get ${C}/imports/template`]: '?kind=items',
  [`post ${C}/imports`]: '?kind=items&fileName=a.xlsx',
  [`get ${C}/journals`]: `?${DATES}`,
  [`get ${C}/ledger`]: `?${DATES}&partyId=${NIL}`,
  [`get ${C}/ledger/export`]: `?${DATES}&partyId=${NIL}`,
  [`get ${C}/profit-and-loss`]: `?${DATES}`,
  [`get ${C}/profit-and-loss/export`]: `?${DATES}`,
  [`get ${C}/balance-sheet`]: `?asOf=${TODAY}`,
  [`get ${C}/balance-sheet/export`]: `?asOf=${TODAY}`,
  [`get ${C}/reports/{report}`]: `?${DATES}`,
  [`get ${C}/reports/{report}/export`]: `?${DATES}`,
  [`get ${C}/parties/{partyId}/statement/pdf`]: `?${DATES}`,
  [`get ${C}/trial-balance`]: `?${DATES}`,
  [`get ${C}/trial-balance/export`]: `?${DATES}`,
  [`get ${C}/dues`]: '?side=receivable',
  [`get ${C}/dues/export`]: '?side=receivable',
  [`get ${C}/vouchers`]: '?kind=receipt',
  [`get ${C}/cheques`]: '?direction=received&show=all',
  [`get ${C}/rfqs/{rfqId}/pdf`]: `?partyId=${NIL}`,
  [`get ${C}/unbilled`]: `?partyId=${NIL}`,
  [`get ${C}/unbilled-work`]: `?partyId=${NIL}`,
  [`get ${C}/job-work/export`]: `?${DATES}`,
  [`get ${C}/uninvoiced`]: `?partyId=${NIL}`,
  [`get ${C}/pick-lists/waiting`]: `?warehouseId=${NIL}`,
  [`get ${C}/recipes/{recipeId}/need`]: `?warehouseId=${NIL}&unitId=${NIL}&quantity=1`,
  [`get ${C}/sale-price`]: `?itemId=${NIL}`,
  [`get ${C}/sales-orders`]: '?kind=order',
  [`get ${C}/gst-month`]: `?month=${TODAY.slice(0, 7)}`,
  [`get ${C}/gst-month/export`]: `?month=${TODAY.slice(0, 7)}`,
  [`get ${C}/attendance`]: `?month=${MONTH}`,
  [`get ${C}/attendance/sheet`]: `?month=${MONTH}`,
  [`get ${C}/payroll-dues/pf-file`]: `?month=${MONTH}`,
  [`get ${C}/payroll-dues/esi-file`]: `?month=${MONTH}`,
};

const GOODS = { itemId: NIL, unitId: NIL, quantity: '1' };
const SALE = { date: TODAY, partyId: NIL, warehouseId: NIL, orderId: null, reference: null, lines: [{ ...GOODS, price: '1' }] };
const INVOICE = { ...SALE, dueDate: TODAY, notes: null, shipTo: null, sentToAnother: false };
const SCHEME = {
  name: 'Taken over', itemId: NIL, buyQuantity: '1', freeItemId: NIL, freeQuantity: '1', discount: null, priceListId: null,
  validFrom: TODAY, validTo: null, isActive: true,
};
const SALESPERSON = { name: 'Taken over', phone: null, userId: null, commission: '0', isActive: true };
const CANCEL = { date: TODAY, reason: 'Taken over' };
const UPLOADS: Record<string, string | undefined> = {
  [`post ${C}/bank-statements`]: `bank-statements?accountId=${NIL}&fileName=a.xlsx`,
  [`post ${C}/bill-photos`]: 'bill-photos',
  [`post ${C}/attendance/upload`]: `attendance/upload?month=${MONTH}&fileName=a.xlsx`,
};

const REGISTRATION = { gstin: '07ABCDE1234F2Z4', line1: 'Taken over', line2: null, city: null, pincode: null };
/** Valid bodies, so a request fails because of isolation and not validation. */
const AGREEMENT = {
  date: TODAY, partyId: NIL, validFrom: TODAY, validTo: TODAY, reference: null, notes: null, lines: [{ ...GOODS, price: '1' }],
};
const RECIPE = {
  kind: 'make', name: 'Mine now', itemId: NIL, unitId: NIL, quantity: '1', workRate: null, notes: null,
  lines: [{ role: 'material', itemId: '00000000-0000-4000-8000-000000000001', unitId: NIL, quantity: '1' }],
};
const MAKE = { date: TODAY, warehouseId: NIL, recipeId: NIL, unitId: NIL, quantity: '1', notes: null };
const BODIES: Record<string, object> = {
  [`post ${C}/collections/{collectionId}/accept`]: { date: TODAY, moneyAccountId: NIL },
  [`post ${C}/collections/{collectionId}/refuse`]: { reason: 'Taken over' },
  [`post ${C}/field/collections`]: { id: NIL, partyId: NIL, mode: 'cash', amount: '1', reference: null, bankName: null, chequeNumber: null, chequeDate: null, notes: null },
  'put /companies/{companyId}': { name: 'Taken over', rowVersion: 1 },
  'put /companies/{companyId}/members/{memberId}': { roles: ['sales'] },
  'post /companies/{companyId}/invitations': { email: 'x@example.test', roles: ['owner'] },
  'post /companies/{companyId}/number-series': {
    documentType: 'journal',
    prefix: 'EVIL',
    padWidth: 4,
    isDefault: false,
  },
  'put /companies/{companyId}/number-series/{seriesId}': {
    prefix: 'EVIL',
    padWidth: 4,
    isDefault: true,
    isActive: true,
    rowVersion: 1,
  },
  [`put ${C}/details`]: { ...DETAILS, rowVersion: 1 },
  [`post ${C}/gst-registrations`]: REGISTRATION,
  [`put ${C}/gst-registrations/{registrationId}`]: { ...REGISTRATION, isActive: false, rowVersion: 1 },
  [`post ${C}/units`]: UNIT,
  [`put ${C}/bill-reader`]: { isEnabled: false, rowVersion: 1 },
  [`post ${C}/bill-photos/{photoId}/names`]: { partyId: NIL, itemId: NIL, line: 0 },
  [`put ${C}/units/{unitId}`]: { ...UNIT, rowVersion: 1 },
  [`post ${C}/item-groups`]: { name: 'Taken over' },
  [`put ${C}/item-groups/{groupId}`]: { name: 'Taken over', rowVersion: 1 },
  [`post ${C}/warehouses`]: WAREHOUSE,
  [`put ${C}/warehouses/{warehouseId}`]: { ...WAREHOUSE, rowVersion: 1 },
  [`post ${C}/price-lists`]: { name: 'Taken over', isActive: true },
  [`put ${C}/price-lists/{priceListId}`]: { name: 'Taken over', isActive: true, rowVersion: 1 },
  [`put ${C}/price-lists/{priceListId}/prices/{itemId}`]: { price: '1' },
  [`post ${C}/routes`]: { name: 'Taken over', isActive: true },
  [`put ${C}/routes/{routeId}`]: { name: 'Taken over', isActive: true, rowVersion: 1 },
  [`post ${C}/salespeople`]: SALESPERSON,
  [`put ${C}/salespeople/{salespersonId}`]: { ...SALESPERSON, rowVersion: 1 },
  [`post ${C}/schemes`]: SCHEME,
  [`put ${C}/schemes/{schemeId}`]: { ...SCHEME, rowVersion: 1 },
  [`post ${C}/schemes/apply`]: { partyId: NIL, date: TODAY, lines: [GOODS] },
  [`post ${C}/items`]: ITEM,
  [`put ${C}/items/{itemId}`]: { ...ITEM, rowVersion: 1 },
  [`post ${C}/parties`]: PARTY,
  [`put ${C}/parties/{partyId}`]: { ...PARTY, rowVersion: 1 },
  [`put ${C}/imports/{importId}/mapping`]: { mapping: { name: 0, unit: 1 }, updateExisting: true },
  [`put ${C}/imports/{importId}/rows/{rowNumber}`]: { values: { name: 'Taken over' }, skip: false },
  [`post ${C}/accounts`]: { name: 'Taken over', category: 'indirect_expense', moneyKind: null },
  [`put ${C}/accounts/{accountId}`]: { name: 'Taken over', category: 'cash_bank', moneyKind: 'bank', isActive: true, rowVersion: 1 },
  [`post ${C}/journals`]: { date: TODAY, narration: null, lines: [{ accountId: NIL, debit: '1' }, { accountId: NIL, credit: '1' }] },
  [`post ${C}/journals/{journalId}/cancel`]: { date: TODAY, reason: 'Taken over' },
  [`post ${C}/vouchers`]: {
    kind: 'receipt', date: TODAY, moneyAccountId: NIL, partyId: NIL, accountId: null, mode: 'cash', reference: null,
    amount: '1', narration: null,
  },
  [`post ${C}/cheques`]: { direction: 'received', partyId: NIL, bankName: null, notes: null, cheques: [{ number: '000001', date: TODAY, amount: '1' }] },
  [`post ${C}/cheques/{chequeId}/return`]: { reason: 'Taken over' },
  [`post ${C}/advances/allocate`]: { date: TODAY, advanceId: NIL, settlements: SETTLE },
  [`post ${C}/set-offs`]: { date: TODAY, partyId: NIL, theyOwe: SETTLE, weOwe: SETTLE, reason: null },
  [`post ${C}/supplier-credits`]: {
    date: TODAY, partyId: NIL, billId: null, reason: 'discount', supplierNumber: null, supplierDate: null, notes: null, amount: '1',
  },
  [`post ${C}/supplier-credits/{creditId}/cancel`]: CANCEL,
  [`post ${C}/self-invoices/{selfInvoiceId}/irn`]: { irn: null, date: null },
  [`put ${C}/small-suppliers/{partyId}`]: { size: 'micro', udyamNumber: null, agreedDays: null },
  [`post ${C}/dispatches`]: { date: TODAY, invoiceIds: [NIL], vehicle: null },
  [`put ${C}/dispatches/{dispatchId}`]: { vehicle: 'Taken over' },
  [`put ${C}/dispatches/{dispatchId}/invoices/{invoiceId}`]: { outcome: 'delivered', date: TODAY, note: 'Taken over' },
  [`post ${C}/sales-agreements`]: AGREEMENT,
  [`post ${C}/purchase-agreements`]: AGREEMENT,
  [`post ${C}/quality-checks/{checkId}/results`]: { passed: '1', rejected: '0', note: null },
  [`post ${C}/purchase-orders/{orderId}/direct-delivery`]: { date: TODAY, reference: null, lines: [{ orderLineId: NIL, quantity: '1', batch: null }] },
  [`post ${C}/serials/opening`]: { itemId: NIL, serials: ['X'] },
  [`put ${C}/serials/{recordType}/{recordId}`]: { itemId: NIL, serials: ['X'] },
  [`post ${C}/claims`]: { partyId: NIL, kind: 'other', date: TODAY, amount: '1', details: 'Taken over' },
  [`post ${C}/claims/{claimId}/entries`]: { kind: 'received', date: TODAY, amount: '1', reference: null },
  [`post ${C}/gst-credit-back`]: { documentId: NIL, date: TODAY },
  [`post ${C}/freight-charges`]: { date: TODAY, sourceLineId: NIL, receiptId: NIL, billId: null, amount: '1', notes: null },
  [`post ${C}/freight-charges/{chargeId}/cancel`]: { date: TODAY, reason: 'Undo it' },
  [`post ${C}/self-invoices`]: { date: TODAY, billId: NIL, lines: [{ lineId: NIL, hsnCode: '9965', gstRate: '10' }] },
  [`post ${C}/old-returns`]: {
    date: TODAY, partyId: NIL, warehouseId: NIL, oldInvoiceNumber: null, oldInvoiceDate: null, withGst: false, notes: null, lines: [{ ...GOODS, price: '1' }],
  },
  [`post ${C}/write-offs`]: { date: TODAY, partyId: NIL, settlements: SETTLE, reason: 'Taken over' },
  [`put ${C}/opening/start`]: { booksFrom: '2020-04-01', rowVersion: 1 },
  [`post ${C}/opening`]: { lines: [{ accountId: NIL, debit: '1' }], bills: [] },
  [`put ${C}/parties/{partyId}/bank`]: { holderName: 'Taken over', ifsc: 'EVIL0000001', accountNumber: '123456789' },
  [`put ${C}/periods/{periodId}`]: { status: 'soft_closed', reason: null, rowVersion: 1 },
  [`post ${C}/bank-matches`]: { statementLineId: NIL, journalLineIds: [NIL] },
  [`post ${C}/approvals/{approvalId}/decision`]: { decision: 'approve', note: null },
  [`put ${C}/approval-limits`]: { trigger: 'payment_amount', enabled: false, threshold: '1', rowVersion: 0 },
  [`put ${C}/stock/{itemId}/reorder`]: { rule: { level: '5', orderQuantity: '10' } },
  [`put ${C}/stock/{itemId}/warehouse-level`]: { warehouseId: NIL, rule: { minimum: '5', fillTo: '10' } },
  [`post ${C}/warehouses/{warehouseId}/shelves`]: { codes: ['EVIL'] },
  [`put ${C}/shelves/{shelfId}`]: { code: 'EVIL', isActive: true, rowVersion: 1 },
  [`post ${C}/warehouses/{warehouseId}/shelf-moves`]: { lines: [{ itemId: NIL, batchId: null, fromShelfId: null, toShelfId: randomUUID(), quantity: '1' }] },
  [`put ${C}/production-settings`]: { on: false, rowVersion: 1 },
  [`post ${C}/recipes`]: RECIPE,
  [`put ${C}/recipes/{recipeId}`]: { ...RECIPE, isActive: true, rowVersion: 1 },
  [`post ${C}/production-entries`]: MAKE,
  [`post ${C}/production-entries/{entryId}/cancel`]: { date: TODAY, reason: 'Mine now' },
  [`post ${C}/production-orders`]: MAKE,
  [`put ${C}/production-orders/{productionOrderId}`]: { ...MAKE, rowVersion: 1 },
  [`post ${C}/production-orders/{productionOrderId}/entries`]: { date: TODAY, used: [{ itemId: NIL, quantity: '1' }] },
  [`post ${C}/job-work-challans`]: { date: TODAY, partyId: NIL, warehouseId: NIL, lines: [{ ...GOODS, price: '1' }] },
  [`post ${C}/job-work-challans/{challanId}/cancel`]: { date: TODAY, reason: 'Mine now' },
  [`post ${C}/job-work-returns`]: { date: TODAY, warehouseId: NIL, lines: [{ challanLineId: NIL, quantity: '1' }] },
  [`post ${C}/job-work-returns/{jobReturnId}/cancel`]: { date: TODAY, reason: 'Mine now' },
  [`put ${C}/payroll-settings`]: { on: false, pf: false, pfCode: null, esi: false, esiCode: null, professionalTax: false, rowVersion: 1 },
  [`post ${C}/employees`]: { ...PERSON, code: 'EVIL', name: 'Taken over', warehouseId: NIL },
  [`put ${C}/employees/{employeeId}`]: { ...PERSON, code: 'EVIL', name: 'Taken over', warehouseId: NIL, leftOn: null, rowVersion: 1 },
  [`post ${C}/employees/{employeeId}/salaries`]: { from: '2030-01-01', parts: [{ kind: 'basic', amount: '1' }] },
  [`post ${C}/employees/{employeeId}/leave`]: { date: TODAY, days: '1', note: null },
  [`post ${C}/employees/{employeeId}/advances`]: { date: TODAY, amount: '1', instalment: '1', firstMonth: MONTH, moneyAccountId: null },
  [`put ${C}/staff-advances/{advanceId}`]: { instalment: '1', firstMonth: MONTH },
  [`post ${C}/staff-advances/{advanceId}/return`]: { date: TODAY, amount: '1', moneyAccountId: NIL },
  [`put ${C}/attendance`]: { month: MONTH, rows: [{ employeeId: NIL, marks: 'A'.repeat(daysInMonth(MONTH)), rowVersion: 1 }] },
  [`post ${C}/pay-runs`]: { month: MONTH, kind: 'month' },
  [`put ${C}/pay-runs/{payRunId}/extras`]: { employeeId: NIL, lines: [], rowVersion: 1 },
  [`post ${C}/pay-runs/{payRunId}/commission`]: { from: MONTH, to: TODAY, rowVersion: 1 },
  [`post ${C}/pay-runs/{payRunId}/send`]: { date: TODAY, rowVersion: 1 },
  [`post ${C}/pay-runs/{payRunId}/decision`]: { decision: 'approve' },
  [`post ${C}/pay-runs/{payRunId}/cancel`]: CANCEL,
  [`post ${C}/pay-runs/{payRunId}/payments`]: { date: TODAY, moneyAccountId: NIL, payslipIds: [NIL] },
  [`post ${C}/staff-payments`]: { office: 'pf', amount: '1', date: TODAY, moneyAccountId: NIL },
  [`post ${C}/staff-payments/{staffPaymentId}/cancel`]: CANCEL,
  [`post ${C}/pick-lists`]: { warehouseId: NIL, orderIds: [NIL] },
  [`post ${C}/pick-lists/{pickListId}/picks`]: { lines: [{ lineId: NIL, add: '1' }] },
  [`post ${C}/pick-lists/{pickListId}/finish`]: { short: [] },
  [`put ${C}/pick-lists/{pickListId}/orders/{salesOrderId}/boxes`]: { boxes: [], rowVersion: 1 },
  [`put ${C}/stock-settings`]: { allowNegativeStock: true, rowVersion: 1 },
  [`post ${C}/transfers`]: { date: TODAY, fromWarehouseId: NIL, toWarehouseId: randomUUID(), received: true, notes: null, lines: [GOODS] },
  [`post ${C}/transfers/{transferId}/receive`]: { date: TODAY },
  [`post ${C}/transfers/{transferId}/cancel`]: CANCEL,
  [`post ${C}/adjustments`]: { date: TODAY, warehouseId: NIL, reason: 'lost', notes: null, lines: [GOODS] },
  [`post ${C}/adjustments/{adjustmentId}/cancel`]: CANCEL,
  [`post ${C}/counts`]: { date: TODAY, warehouseId: NIL, groupId: null, notes: null },
  [`put ${C}/counts/{countId}`]: { lines: [{ lineNo: 1, counted: '0' }] },
  [`post ${C}/requisitions`]: { date: TODAY, warehouseId: NIL, neededBy: null, notes: null, lines: [GOODS] },
  [`post ${C}/requisitions/{requisitionId}/cancel`]: {},
  [`post ${C}/rfqs`]: { date: TODAY, requisitionId: null, warehouseId: NIL, replyBy: null, notes: null, supplierIds: [NIL], lines: [GOODS] },
  [`post ${C}/rfqs/{rfqId}/cancel`]: {},
  [`post ${C}/rfqs/{rfqId}/link`]: { partyId: NIL },
  [`post ${C}/rfqs/{rfqId}/link/off`]: { partyId: NIL },
  [`post ${C}/rfqs/{rfqId}/quotes`]: {
    partyId: NIL, date: TODAY, reference: null, validUntil: null, deliveryDays: null, paymentTerms: null, notes: null, lines: [{ rfqLineId: NIL, price: '1' }],
  },
  [`post ${C}/rfqs/{rfqId}/order`]: { quoteId: NIL, date: TODAY, reason: null },
  [`post ${C}/rfqs/{rfqId}/send`]: { partyId: NIL },
  [`post ${C}/purchase-orders`]: { date: TODAY, partyId: NIL, warehouseId: NIL, expectedDate: null, notes: null, lines: [{ ...GOODS, price: '1' }] },
  [`post ${C}/goods-receipts`]: {
    date: TODAY, partyId: NIL, warehouseId: NIL, orderId: null, reference: null, notes: null,
    lines: [{ ...GOODS, orderLineId: null, batch: null, price: '1' }],
  },
  [`post ${C}/goods-receipts/{receiptId}/cancel`]: CANCEL,
  [`post ${C}/bills`]: {
    date: TODAY, partyId: NIL, supplierNumber: 'EVIL', billDate: TODAY, dueDate: TODAY, warehouseId: null, notes: null, total: '1',
    lines: [{ kind: 'receipt', receiptLineId: NIL, quantity: '1', price: '1' }],
  },
  [`post ${C}/bills/{billId}/cancel`]: CANCEL,
  [`post ${C}/purchase-returns`]: { date: TODAY, receiptId: null, billId: NIL, reason: 'Taken over', lines: [{ lineId: NIL, quantity: '1' }] },
  [`post ${C}/purchase-returns/{returnId}/cancel`]: CANCEL,
  [`put ${C}/sales-settings`]: { roundTotal: true, overdueDays: null, terms: 'Taken over', bankDetails: null, eInvoice: false, rowVersion: 1 },
  [`post ${C}/sales-orders`]: { kind: 'order', date: TODAY, partyId: NIL, warehouseId: NIL, dueDate: null, reference: null, notes: null, lines: SALE.lines },
  [`post ${C}/deliveries`]: { ...SALE, reason: 'Taken over' },
  [`post ${C}/deliveries/{deliveryId}/cancel`]: CANCEL,
  [`post ${C}/invoices/preview`]: INVOICE,
  [`post ${C}/invoices`]: INVOICE,
  [`post ${C}/invoices/{invoiceId}/cancel`]: CANCEL,
  [`post ${C}/invoices/{invoiceId}/e-way-bill`]: { distanceKm: 1, vehicleNumber: 'EVIL1', transporterId: null },
  [`post ${C}/sales-notes`]: {
    kind: 'credit', reason: 'price', invoiceId: NIL, date: TODAY, withGst: false, warehouseId: null, notes: null, lines: [{ lineId: NIL, amount: '1' }],
  },
  [`put ${C}/gst-rates`]: { itemIds: [NIL], from: TODAY, treatment: 'exempt', gstRate: '0', cessRate: '0' },
  [`post ${C}/gst-setoffs`]: { month: '2020-05' },
  [`post ${C}/gst-setoffs/{setoffId}/cancel`]: CANCEL,
  [`post ${C}/tax-payments`]: { date: TODAY, moneyAccountId: NIL, reference: null, gst: '1', reverseCharge: '0', tds: '0', interest: '0' },
  [`post ${C}/tax-payments/{paymentId}/cancel`]: CANCEL,
  [`post ${C}/gst-credit/accept`]: { date: TODAY, documents: [{ documentId: NIL, lineId: null, note: 'Taken over' }] },
  [`post ${C}/gst-credit/{documentId}/undo`]: CANCEL,
  [`post ${C}/e-documents/{eDocumentId}/cancel`]: { reason: 'Taken over' },
  [`post ${C}/billing/subscribe`]: { planCode: 'test-basic', users: 1 },
  [`put ${C}/billing/plan`]: { planCode: 'test-basic', users: 1, rowVersion: 1 },
  [`post ${C}/support-access`]: { reason: 'Secret', hours: 4 },
  [`put ${C}/setup`]: { hidden: true },
  [`post ${C}/exports`]: { kind: 'full' },
  [`post ${C}/parties/{partyId}/statement/link`]: { from: TODAY, to: TODAY },
  [`post ${C}/field/price`]: { partyId: NIL, lines: [GOODS] },
  [`post ${C}/field/orders`]: { partyId: NIL, notes: null, lines: [GOODS] },
  [`put ${C}/reminder-settings`]: {
    isEnabled: true, byEmail: true, byWhatsapp: false, afterDays: 1, everyDays: 1, minimum: '0', language: 'en', rowVersion: 0,
  },
  [`post ${C}/parties/{partyId}/reminders`]: { channel: 'email' },
  [`put ${C}/roles`]: { code: 'sales', permissions: ['audit.view'], rowVersion: 1 },
};

/** Someone with PF and ESI who was paid for the last month, with one of every kind of record. */
async function paidStaff(company: Company, approver: Person, name: string) {
  const { rowVersion } = await company.get<{ rowVersion: number }>('payroll-settings');
  await company.send('put', 'payroll-settings', { on: true, pf: true, pfCode: name, esi: true, esiCode: null, professionalTax: false, rowVersion });
  const { warehouses, moneyAccounts } = await company.get<{ warehouses: { id: string }[]; moneyAccounts: { id: string }[] }>('payroll-choices');
  const { id: employeeId } = await company.send<{ id: string }>('post', 'employees', {
    ...PERSON, code: 'E1', name, warehouseId: warehouses[0]?.id, pf: 'ceiling', uan: '100200300400', esi: 'covered', esiNumber: '3100112233', payBy: 'bank',
    bank: { holderName: name, ifsc: 'HDFC0001234', accountNumber: '50100012345678' },
  });
  const { id: salaryId } = await company.send<{ id: string }>('post', `employees/${employeeId}/salaries`, { from: '2020-01-01', parts: [{ kind: 'basic', amount: '10000' }] });
  await company.send('post', `employees/${employeeId}/leave`, { date: TODAY, days: '5', note: name });
  await company.send('post', `employees/${employeeId}/advances`, { date: TODAY, amount: '100', instalment: '100', firstMonth: MONTH, moneyAccountId: moneyAccounts[0]?.id, reference: name });
  await company.send('put', 'attendance', { month: MONTH, rows: [{ employeeId, marks: 'P'.repeat(daysInMonth(MONTH)), rowVersion: 0 }] });
  const { id: payRunId } = await company.send<{ id: string }>('post', 'pay-runs', { month: MONTH, kind: 'month' });
  await company.send('put', `pay-runs/${payRunId}/extras`, { employeeId, lines: [{ kind: 'bonus', name, amount: '1' }], rowVersion: 1 });
  await company.send('post', `pay-runs/${payRunId}/send`, { date: TODAY, rowVersion: 2 });
  await company.send('post', `pay-runs/${payRunId}/decision`, { decision: 'approve' }, approver);
  const { advances } = await company.get<{ advances: { id: string; paymentId: string }[] }>(`employees/${employeeId}`);
  return { employeeId, salaryId, payRunId, advanceId: advances[0]?.id ?? '', staffPaymentId: advances[0]?.paymentId ?? '' };
}

const TABLES = [
  'tenant',
  'role',
  'membership',
  'membership_role',
  'invitation',
  'number_series',
  'number_counter',
  'document_number',
  'audit_event',
  'outbox_event',
  'idempotency_key',
  'company_profile',
  'gst_registration',
  'warehouse',
  'unit',
  'item_group',
  'item',
  'item_pack',
  'price_list',
  'price_list_line',
  'scheme',
  'route',
  'salesperson',
  'party',
  'party_address',
  'import_job',
  'import_row',
  'approval_limit',
  'approval_request',
  'notification',
  'account',
  'account_role',
  'accounting_setting',
  'accounting_period',
  'journal',
  'journal_line',
  'open_item',
  'settlement',
  'money_voucher',
  'post_dated_cheque',
  'party_bank',
  'bank_statement',
  'bank_statement_line',
  'bank_match',
  'inventory_setting',
  'batch',
  'stock_movement',
  'item_cost',
  'stock_position',
  'stock_transfer',
  'stock_transfer_line',
  'stock_count',
  'stock_count_line',
  'stock_adjustment',
  'stock_adjustment_line',
  'reorder_rule',
  'shelf',
  'shelf_movement',
  'shelf_position',
  'warehouse_level',
  'pick_list',
  'pick_line',
  'production_setting',
  'payroll_setting',
  'employee',
  'salary_structure',
  'attendance',
  'leave_entry',
  'staff_advance',
  'staff_payment',
  'pay_run',
  'payroll_extra',
  'payslip',
  'payslip_line',
  'recipe',
  'recipe_version',
  'recipe_line',
  'production_order',
  'production_order_line',
  'production_entry',
  'production_entry_line',
  'job_work_challan',
  'job_work_challan_line',
  'job_work_return',
  'job_work_return_line',
  'job_work_use',
  'package',
  'package_line',
  'purchase_order',
  'purchase_order_line',
  'goods_receipt',
  'goods_receipt_line',
  'supplier_bill',
  'supplier_bill_line',
  'purchase_return',
  'purchase_return_line',
  'supplier_credit',
  'supplier_credit_line',
  'freight_charge',
  'freight_charge_line',
  'itc_reversal',
  'agreement',
  'agreement_line',
  'quality_check',
  'quality_entry',
  'serial_event',
  'claim',
  'claim_entry',
  'dispatch',
  'dispatch_invoice',
  'document_file',
  'document_file_content',
  'self_invoice',
  'self_invoice_line',
  'item_tax_rate',
  'sales_setting',
  'sales_order',
  'sales_order_line',
  'delivery',
  'delivery_line',
  'sales_invoice',
  'sales_invoice_line',
  'sales_note',
  'sales_note_line',
  'share_link',
  'order_link',
  'reminder_setting',
  'payment_reminder',
  'bill_reader_setting',
  'bill_photo',
  'supplier_item_name',
  'tax_entry',
  'gstr2b_line',
  'input_document',
  'gst_setoff',
  'tax_payment',
  'e_document',
  'export_job',
  'export_file',
  'subscription',
  'billing_event',
  'support_access',
  'support_visit',
];

async function snapshot(tenantId: string, userId: string): Promise<string> {
  const parts = await Promise.all(
    TABLES.map((table) =>
      asTenant<{ rows: string }>(
        tenantId,
        userId,
        `SELECT coalesce(string_agg(t::text, '|' ORDER BY t::text), '') AS rows FROM ${table} t`,
      ),
    ),
  );
  return JSON.stringify(parts);
}

beforeAll(async () => {
  [alice, bob] = await Promise.all([Person.create(), Person.create()]);
  [companyA, companyB] = await Promise.all([alice.createCompany(), bob.createCompany()]);
  await new Company(companyA, alice).send('put', 'production-settings', { on: true, rowVersion: 0 });
  await addMember(bob, companyB, ['accountant']);
  const invited = await bob
    .send('post', `/companies/${companyB}/invitations`, { email: 'c@example.test', roles: ['sales'] })
    .expect(201);
  await withTenant(companyB, { userId: bob.userId }, (tx) =>
    issueNumber(tx, companyB, { type: 'journal', id: randomUUID(), date: TODAY }),
  );
  const made = async (path: string, body: object) =>
    ((await bob.send('post', `/companies/${companyB}/${path}`, body).expect(201)).body as { id: string }).id;
  const units = await asTenant<{ id: string }>(companyB, null, 'SELECT id FROM unit ORDER BY code');
  const unitId = first(units).id;
  const groupId = await made('item-groups', { name: 'Secret group' });
  const itemId = await made('items', {
    ...ITEM, name: 'Secret item', groupId, unitId, packs: [{ unitId: units[1]?.id, quantity: '12' }],
  });
  const priceListId = await made('price-lists', { name: 'Secret prices', isActive: true });
  await bob.send('put', `/companies/${companyB}/price-lists/${priceListId}/prices/${itemId}`, { price: '9' }).expect(200);
  const schemeId = await made('schemes', { ...SCHEME, name: 'Secret scheme', itemId, freeItemId: itemId, priceListId });
  const routeId = await made('routes', { name: 'Secret route', isActive: true });
  const salespersonId = await made('salespeople', { ...SALESPERSON, name: 'Secret seller', userId: bob.userId });
  const partyId = await made('parties', {
    ...PARTY, name: 'Secret customer', priceListId, salespersonId, routeId, addresses: [{ label: 'Main', ...PLACE, line2: null, city: 'Pune' }],
  });
  await bob
    .send('put', `/companies/${companyB}/details`, { ...DETAILS, gstScheme: 'unregistered', rowVersion: 1 })
    .expect(200);
  excel = await makeExcel([['Name', 'Unit'], ['Secret import', 'PCS']]);
  const importId = ((await upload(bob, companyB, 'items', excel).expect(201)).body as { id: string }).id;
  const b = new Company(companyB, bob);
  const accounts = await b.accounts();
  // The month before this one must be open in April too.
  const books = await b.get<{ rowVersion: number }>('opening');
  await b.send('put', 'opening/start', { booksFrom: '2020-04-01', rowVersion: books.rowVersion });
  const receipt = {
    kind: 'receipt', date: TODAY, moneyAccountId: accounts.bank, partyId, accountId: null, mode: 'cash',
    reference: 'Secret', amount: '25', narration: null,
  };
  await b.send('post', 'vouchers', receipt);
  await b.send('post', 'cheques', { direction: 'received', partyId, bankName: 'Secret bank', notes: null, cheques: [{ number: '123456', date: TODAY, amount: '25' }] });
  const cheque = (await b.get<{ items: { id: string }[] }>('cheques?direction=received')).items[0];
  const collectionId = randomUUID();
  await b.send('post', 'field/collections', { id: collectionId, partyId, mode: 'upi', amount: '7', reference: 'Secret', bankName: null, chequeNumber: null, chequeDate: null, notes: 'Secret' });
  const before = await b.get<{ booksFrom: string }>('opening');
  const billDate = `${Number(before.booksFrom.slice(0, 4)) - 1}-12-01`;
  await b.send('post', 'opening', {
    lines: [], bills: [{ partyId, side: 'receivable', reference: 'Secret bill', date: billDate, dueDate: billDate, amount: '40' }],
  });
  const open = await b.get<{ id: string; side: string }[]>(`parties/${partyId}/open-items`);
  await b.send('post', 'advances/allocate', {
    date: TODAY,
    advanceId: open.find((i) => i.side === 'customer_advance')?.id,
    settlements: [{ openItemId: open.find((i) => i.side === 'receivable')?.id, amount: '5' }],
  });
  await b.send('put', 'approval-limits', { trigger: 'journal_amount', enabled: true, threshold: '1', rowVersion: 0 });
  const secondOwner = await addMember(bob, companyB, ['owner']);
  const supplierId = await b.party('Secret supplier', 'supplier');
  // Alone Bob would post this at once, so B has a bank account and a waiting request.
  await b.send('put', 'approval-limits', { trigger: 'supplier_bank', enabled: false, threshold: null, rowVersion: 0 });
  await b.send('put', `parties/${supplierId}/bank`, { holderName: 'Secret', ifsc: 'HDFC0001234', accountNumber: '123456789' });
  const waiting = await b.send<{ approvalId: string }>('post', 'journals', {
    date: TODAY, narration: 'Secret journal',
    lines: [{ accountId: accounts.Rent, debit: '9' }, { accountId: accounts.cash, credit: '9' }],
  });
  await upload(bob, companyB, 'items', await makeExcel([['Date', 'Description', 'Amount'], [TODAY, 'Secret line', '25']]), undefined,
    `bank-statements?accountId=${accounts.bank}&fileName=secret.xlsx`).expect(201);
  const warehouseId = await b.warehouse();
  const goods = await b.item('Secret goods', { trackBatch: true });
  const line = { itemId: goods.itemId, unitId: goods.unitId, quantity: '10' };
  const secret = { number: 'SECRET1', expiryDate: null, mrp: null };
  await b.send('put', `stock/${goods.itemId}/reorder`, { rule: { level: '500', orderQuantity: '10' } });
  const order = await b.send<{ id: string }>('post', 'purchase-orders', {
    date: TODAY, partyId: supplierId, warehouseId, expectedDate: null, notes: 'Secret', lines: [{ ...line, price: '5' }],
  });
  const received = await b.send<{ id: string }>('post', 'goods-receipts', {
    date: TODAY, partyId: supplierId, warehouseId, orderId: null, reference: 'Secret', notes: null,
    lines: [{ ...line, orderLineId: null, batch: secret, price: '5' }],
  });
  const bill = await b.send<{ id: string }>('post', 'bills', {
    date: TODAY, partyId: supplierId, supplierNumber: 'Secret', billDate: TODAY, dueDate: TODAY, warehouseId, notes: null,
    lines: [{ kind: 'goods', ...line, price: '6', batch: secret }], total: '60',
  });
  const { lines: billLines } = await b.get<{ lines: { id: string }[] }>(`bills/${bill.id}`);
  const back = await b.send<{ id: string }>('post', 'purchase-returns', {
    date: TODAY, receiptId: null, billId: bill.id, reason: 'Secret', lines: [{ lineId: billLines[0]?.id, quantity: '1' }],
  });
  const credit = await b.send<{ id: string }>('post', 'supplier-credits', {
    date: TODAY, partyId: supplierId, billId: bill.id, reason: 'price', supplierNumber: 'Secret', supplierDate: TODAY, notes: 'Secret',
    amount: null, lines: [{ lineId: billLines[0]?.id, amount: '1' }],
  });
  const transfer = await b.send<{ id: string }>('post', 'transfers', {
    date: TODAY, fromWarehouseId: warehouseId, toWarehouseId: await b.warehouse('Secret godown'), received: false, notes: null,
    lines: [{ ...line, quantity: '1' }],
  });
  const adjustment = await b.send<{ id: string }>('post', 'adjustments', {
    date: TODAY, warehouseId, reason: 'lost', notes: 'Secret', lines: [{ ...line, quantity: '1' }],
  });
  // B sells with GST, under the made-up rules.
  const s = await Seller.of(b);
  const registration = await b.send<{ id: string }>('post', 'gst-registrations', { ...REGISTRATION, gstin: '07ABCDE1234F1Z5', line1: 'Secret' });
  const buyer = await s.registered('Secret buyer', '27', { salespersonId, routeId });
  await s.rate(goods.itemId);
  const sale = { date: TODAY, partyId: buyer, warehouseId, reference: 'Secret', lines: [{ ...line, quantity: '1', price: '20' }] };
  const setting = await b.get<{ rowVersion: number }>('sales-settings');
  await b.send('put', 'sales-settings', { roundTotal: true, overdueDays: null, terms: 'Secret', bankDetails: null, eInvoice: true, rowVersion: setting.rowVersion });
  const salesOrder = await b.send<{ id: string }>('post', 'sales-orders', { ...sale, kind: 'order', dueDate: null, notes: null });
  // Orders whose day has passed, so the reports of late orders have something to show.
  await b.send('post', 'sales-orders', { ...sale, kind: 'order', date: LAST, dueDate: LAST, notes: null });
  await b.send('post', 'purchase-orders', { date: LAST, partyId: supplierId, warehouseId, expectedDate: LAST, notes: 'Secret', lines: [{ ...line, price: '5' }] });
  const delivery = await b.send<{ id: string }>('post', 'deliveries', { ...sale, orderId: null, reason: 'Secret reason' });
  const rent = await b.item('Secret work', { kind: 'service' });
  await s.rate(rent.itemId);
  const invoice = await s.invoice(buyer, [{ itemId: rent.itemId, unitId: rent.unitId, quantity: '1', price: '500' }], { date: LAST });
  const { lines: sold } = await b.get<{ lines: { id: string }[] }>(`invoices/${invoice.id}`);
  const note = await s.note(invoice.id, 'price', [{ lineId: sold[0]?.id, amount: '5' }]);
  await b.send('post', `invoices/${invoice.id}/link`);
  await b.send('post', `parties/${buyer}/order-link`);
  await b.send('put', 'reminder-settings', { isEnabled: false, byEmail: true, byWhatsapp: false, afterDays: 1, everyDays: 1, minimum: '0', language: 'en', rowVersion: 0 });
  await withTenant(b.id, { userId: b.owner.userId }, (tx) =>
    tx.paymentReminder.create({
      data: { tenantId: b.id, partyId: buyer, channel: 'email', day: new Date(TODAY), sentTo: 'secret@example.test', amount: '1', isAutomatic: true, createdBy: b.owner.userId },
    }));
  await b.send('post', 'bills', {
    date: TODAY, partyId: supplierId, supplierNumber: 'Secret 2', billDate: TODAY, dueDate: TODAY, warehouseId, notes: null,
    lines: [{ kind: 'goods', ...line, quantity: '1', price: '6', batch: secret }], cgst: '1', sgst: '1', total: '8',
  });
  const lorry = await b.send<{ id: string }>('post', 'bills', {
    date: TODAY, partyId: await b.party('Secret lorry', 'supplier'), supplierNumber: 'Secret lorry', billDate: TODAY, dueDate: TODAY, warehouseId: null,
    notes: null, lines: [{ kind: 'expense', accountId: accounts.Rent, description: 'Secret', amount: '100' }], total: '100', reverseCharge: true, igst: '10',
  });
  const [lorryLine] = (await b.get<{ lines: { id: string }[] }>(`bills/${lorry.id}`)).lines;
  const selfInvoice = await b.send<{ id: string }>('post', 'self-invoices', {
    date: TODAY, billId: lorry.id, lines: [{ lineId: lorryLine?.id, hsnCode: '9965', gstRate: '10' }],
  });
  const freight = await b.send<{ id: string }>('post', 'freight-charges', {
    date: TODAY, sourceLineId: lorryLine?.id, receiptId: null, billId: bill.id, amount: '1', notes: 'Secret',
  });
  const setoff = await b.send<{ id: string }>('post', 'gst-setoffs', { month: LAST.slice(0, 7) });
  const payment = await b.send<{ id: string }>('post', 'tax-payments', {
    date: TODAY, moneyAccountId: accounts.bank, reference: 'Secret', gst: '1', reverseCharge: '0', tds: '0', interest: '0',
  });
  const agreement = await b.send<{ id: string }>('post', 'sales-agreements', {
    date: TODAY, partyId: buyer, validFrom: TODAY, validTo: TODAY, reference: 'Secret', notes: 'Secret', lines: [{ ...line, quantity: '1', price: '1' }],
  });
  await b.send('post', 'purchase-agreements', {
    date: TODAY, partyId: supplierId, validFrom: TODAY, validTo: TODAY, reference: 'Secret', notes: 'Secret', lines: [{ ...line, quantity: '1', price: '1' }],
  });
  const perishable = await b.item('Secret fresh', { checkOnArrival: true });
  await b.send('post', 'goods-receipts', {
    date: TODAY, partyId: supplierId, warehouseId, orderId: null, reference: 'Secret', notes: null,
    lines: [{ itemId: perishable.itemId, unitId: perishable.unitId, quantity: '2', price: '1', orderLineId: null, batch: null }],
  });
  const [held] = await b.get<{ id: string }[]>('quality-checks');
  await b.send('post', `quality-checks/${held?.id}/results`, { passed: '1', rejected: '0', note: 'Secret' });
  const numbered = await b.item('Secret radio', { trackSerial: true });
  await b.send('post', 'adjustments', { date: TODAY, warehouseId, reason: 'found', notes: null, lines: [{ itemId: numbered.itemId, unitId: numbered.unitId, quantity: '1', unitCost: '1', batch: null }] });
  await b.send('post', 'serials/opening', { itemId: numbered.itemId, serials: ['SECRET-SERIAL'] });
  const claim = await b.send<{ id: string }>('post', 'claims', { partyId: supplierId, kind: 'damage', date: TODAY, amount: '5', details: 'Secret' });
  await b.send('post', `claims/${claim.id}/entries`, { kind: 'received', date: TODAY, amount: '1', reference: 'Secret' });
  const trip = await b.send<{ id: string }>('post', 'dispatches', { date: TODAY, invoiceIds: [invoice.id], vehicle: 'Secret', driver: 'Secret' });
  // A bill nobody paid for more than 180 days, so that credit was given back.
  const long = new Date(Date.parse(TODAY) - 200 * 86_400_000).toISOString().slice(0, 10);
  const stale = await b.send<{ id: string }>('post', 'bills', {
    date: long, partyId: supplierId, supplierNumber: 'Secret 3', billDate: long, dueDate: long, warehouseId: null, notes: null,
    lines: [{ kind: 'expense', accountId: accounts.Rent, description: 'Secret', amount: '100' }], cgst: '5', sgst: '5', total: '110',
  });
  const unaccepted = (await b.get<{ items: { documentId: string; sourceId: string }[] }>('gst-credit?show=open')).items;
  const documentId = unaccepted.find((row) => row.sourceId === stale.id)?.documentId;
  await b.send('post', 'gst-credit/accept', { date: TODAY, documents: [{ documentId, lineId: null, note: 'Secret' }] });
  await b.send('post', 'gst-credit-back', { documentId, date: TODAY });
  await withTenant(b.id, { userId: b.owner.userId }, async (tx) => {
    const made = await tx.documentFile.create({
      data: { tenantId: b.id, recordType: 'supplier_bill', recordId: stale.id, name: 'Secret.pdf', contentType: 'application/pdf', size: 8, createdBy: b.owner.userId },
    });
    await tx.documentFileContent.create({ data: { fileId: made.id, tenantId: b.id, data: Uint8Array.from(Buffer.from('%PDF-1.4')) } });
  });
  await asTenant(companyB, bob.userId, `INSERT INTO gstr2b_line (id, tenant_id, supplier_gstin, supplier_name, document_kind, document_number, document_date, taxable, created_by)
    VALUES (gen_random_uuid(), $1, '27SECRT1234K1Z9', 'Secret', 'invoice', 'Secret', current_date, 1, $2)`, [companyB, bob.userId]);
  await asTenant(companyB, bob.userId, `INSERT INTO billing_event (id, tenant_id, provider_event_id, type, provider_id, occurred_at, created_by)
    VALUES (gen_random_uuid(), $1, 'Secret', 'subscription.charged', 'Secret', now(), $2)`, [companyB, bob.userId]);
  await b.send('put', 'bill-reader', { isEnabled: false, rowVersion: 0 });
  await asTenant(companyB, bob.userId, `INSERT INTO bill_photo (id, tenant_id, state, image, answer, created_by)
    VALUES (gen_random_uuid(), $1, 'read', 'Secret', $3, $2)`, [companyB, bob.userId, JSON.stringify(billText({ supplierName: 'Secret' }))]);
  await asTenant(companyB, bob.userId, `INSERT INTO supplier_item_name (id, tenant_id, party_id, name, item_id, created_by)
    VALUES (gen_random_uuid(), $1, $3, 'SECRET', $4, $2)`, [companyB, bob.userId, supplierId, goods.itemId]);
  await b.send('post', 'support-access', { reason: 'Secret', hours: 4 });
  await asTenant(companyB, bob.userId, `INSERT INTO support_visit (id, tenant_id, access_id, staff_name, created_by)
    SELECT gen_random_uuid(), $1, id, 'Secret', $2 FROM support_access`, [companyB, bob.userId]);
  await b.send('post', `warehouses/${warehouseId}/shelves`, { codes: ['SECRET-1'] });
  const [shelf] = await b.get<{ id: string }[]>(`warehouses/${warehouseId}/shelves`);
  const [batch] = (await b.get<{ places: { batchId: string }[] }>(`stock/${goods.itemId}`)).places;
  await b.send('post', `warehouses/${warehouseId}/shelf-moves`, {
    lines: [{ itemId: goods.itemId, batchId: batch?.batchId, fromShelfId: null, toShelfId: shelf?.id, quantity: '1' }],
  });
  const picked = await b.send<{ id: string }>('post', 'pick-lists', { warehouseId, orderIds: [salesOrder.id] });
  const [pickLine] = (await b.get<{ lines: { id: string }[] }>(`pick-lists/${picked.id}`)).lines;
  await b.send('post', `pick-lists/${picked.id}/picks`, { lines: [{ lineId: pickLine?.id, add: '1' }] });
  await b.send('post', `pick-lists/${picked.id}/finish`, { short: [{ lineId: pickLine?.id, reason: 'later' }] });
  const { rowVersion } = await b.get<{ rowVersion: number }>(`pick-lists/${picked.id}`);
  await b.send('put', `pick-lists/${picked.id}/orders/${salesOrder.id}/boxes`, { boxes: [[{ lineId: pickLine?.id, quantity: '1' }]], rowVersion });
  await b.send('put', `stock/${goods.itemId}/warehouse-level`, { warehouseId, rule: { minimum: '900', fillTo: '1000' } });
  await b.send('put', 'production-settings', { on: true, rowVersion: 0 });
  const madeItem = await b.item('Secret mix');
  const recipe = await b.send<{ id: string }>('post', 'recipes', {
    kind: 'make', name: 'Secret recipe', itemId: madeItem.itemId, unitId: madeItem.unitId, quantity: '1', workRate: null, notes: 'Secret',
    lines: [{ role: 'material', itemId: goods.itemId, unitId: goods.unitId, quantity: '1' }],
  });
  const work = { date: TODAY, warehouseId, recipeId: recipe.id, unitId: madeItem.unitId, quantity: '1', notes: 'Secret' };
  const productionOrder = await b.send<{ id: string }>('post', 'production-orders', work);
  await b.send('post', `production-orders/${productionOrder.id}/release`);
  const madeGoods = await b.send<{ id: string }>('post', 'production-entries', work);
  const tailor = await b.party('Secret tailor', 'supplier', { addresses: [{ label: 'Main', line1: null, line2: null, city: null, stateCode: '27', pincode: null }] });
  const challan = await b.send<{ id: string }>('post', 'job-work-challans', {
    date: TODAY, partyId: tailor, warehouseId, notes: 'Secret', lines: [{ itemId: goods.itemId, unitId: goods.unitId, quantity: '2', price: '1' }],
  });
  const challanLineId = first((await b.get<{ lines: { lineId: string }[] }>(`job-work-challans/${challan.id}`)).lines).lineId;
  const jobReturn = await b.send<{ id: string }>('post', 'job-work-returns', { date: TODAY, warehouseId, lines: [{ challanLineId, quantity: '1' }] });
  const outside = await b.send<{ id: string }>('post', 'production-orders', { ...work, jobWork: { partyId: tailor, rate: '1', nature: 'Secret' } });
  await b.send('post', `production-orders/${outside.id}/release`);
  await b.send('post', `production-orders/${outside.id}/entries`, { date: TODAY, used: [{ itemId: goods.itemId, quantity: '1' }], close: true, made: { quantity: '1' } });
  const staff = await paidStaff(b, secondOwner, 'Secret person');
  const lineOfSecret = { itemId: goods.itemId, unitId: goods.unitId, quantity: '3' };
  const requisition = await b.send<{ id: string }>('post', 'requisitions', { date: TODAY, warehouseId, neededBy: null, notes: 'Secret', lines: [lineOfSecret] });
  const rfq = await b.send<{ id: string }>('post', 'rfqs', {
    date: TODAY, requisitionId: requisition.id, warehouseId, replyBy: null, notes: 'Secret', supplierIds: [supplierId], lines: [lineOfSecret],
  });
  const [askedLine] = (await b.get<{ lines: { id: string }[] }>(`rfqs/${rfq.id}`)).lines;
  await b.send('post', `rfqs/${rfq.id}/quotes`, {
    partyId: supplierId, date: TODAY, reference: 'Secret', validUntil: null, deliveryDays: 3, paymentTerms: 'Secret', notes: 'Secret',
    lines: [{ rfqLineId: askedLine?.id, price: '4' }],
  });
  const count = await b.send<{ id: string }>('post', 'counts', { date: TODAY, warehouseId, groupId: null, notes: 'Secret' });
  const exported = await b.send<{ id: string }>('post', 'exports', { kind: 'full' });
  await withTenant(companyB, { userId: bob.userId }, (tx) => makeExport(tx, companyB, { exportId: exported.id }, { userId: bob.userId }));
  const pick = async (sql: string) => first(await asTenant<{ id: string }>(companyB, null, sql)).id;
  idsOfB = {
    chequeId: cheque?.id ?? '',
    registrationId: registration.id,
    photoId: await pick('SELECT id FROM bill_photo'),
    claimId: claim.id,
    collectionId,
    checkId: held?.id ?? '',
    agreementId: agreement.id,
    dispatchId: trip.id,
    recordType: 'supplier_bill',
    recordId: await pick('SELECT record_id AS id FROM document_file'),
    fileId: await pick('SELECT id FROM document_file'),
    accessId: await pick('SELECT id FROM support_access'),
    accountId: accounts.bank ?? '',
    journalId: await pick(`SELECT id FROM journal WHERE source_type = 'receipt'`),
    approvalId: waiting.approvalId,
    periodId: await pick('SELECT id FROM accounting_period LIMIT 1'),
    statementLineId: await pick('SELECT id FROM bank_statement_line'),
    unitId,
    groupId,
    itemId,
    priceListId,
    schemeId,
    routeId,
    salespersonId,
    partyId,
    importId,
    requisitionId: requisition.id,
    rfqId: rfq.id,
    orderId: order.id,
    salesOrderId: salesOrder.id,
    deliveryId: delivery.id,
    invoiceId: invoice.id,
    noteId: note.id,
    deliveryLineId: await pick('SELECT id FROM delivery_line'),
    orderLineId: await pick('SELECT id FROM sales_order_line'),
    setoffId: setoff.id,
    paymentId: payment.id,
    documentId: await pick('SELECT id FROM input_document'),
    eDocumentId: await pick('SELECT id FROM e_document LIMIT 1'),
    receiptId: received.id,
    billId: bill.id,
    returnId: back.id,
    creditId: credit.id,
    selfInvoiceId: selfInvoice.id,
    chargeId: freight.id,
    voucherId: await pick(`SELECT id FROM money_voucher WHERE kind = 'receipt' LIMIT 1`),
    transferId: transfer.id,
    adjustmentId: adjustment.id,
    countId: count.id,
    shelfId: shelf?.id ?? '',
    pickListId: picked.id,
    recipeId: recipe.id,
    productionOrderId: productionOrder.id,
    entryId: madeGoods.id,
    ...staff,
    challanId: challan.id,
    jobReturnId: jobReturn.id,
    batchId: batch?.batchId ?? '',
    exportId: exported.id,
    // Not an id: every company has the same reports. What they show is tested below.
    report: 'sales_register',
    // Not an id, but the row exists only in B's import.
    rowNumber: '2',
    warehouseId,
    companyId: companyB,
    invitationId: (invited.body as { id: string }).id,
    memberId: first(
      await asTenant<{ id: string }>(companyB, null, 'SELECT id FROM membership ORDER BY id DESC LIMIT 1'),
    ).id,
    seriesId: first(
      await asTenant<{ id: string }>(companyB, null, `SELECT id FROM number_series WHERE prefix = 'QT'`),
    ).id,
  };
});

const companyRoutes = routes.filter((route) => route.scope === 'company');

describe('every company endpoint keeps companies apart', () => {
  // More calls than one person may make in a minute. The limit is not what is tested here.
  beforeEach(() => redis.del(`rate:user:${alice.userId}`));

  it('the generated list covers real endpoints, each with a body where needed', () => {
    expect(companyRoutes.length).toBeGreaterThanOrEqual(12);
    for (const route of companyRoutes) {
      if (route.body) expect(BODIES, `${route.method} ${route.path}`).toHaveProperty([`${route.method} ${route.path}`]);
    }
  });

  for (const route of companyRoutes) {
    const name = `${route.method} ${route.path}`;
    const call = (path: string) =>
      route.method === 'get'
        ? alice.get(path + (QUERIES[name] ?? ''))
        : route.upload?.contentType === '*/*'
          ? alice.send('post', `${path}?name=a.pdf`).set('Content-Type', 'application/pdf').send(excel)
          : route.upload
          ? upload(alice, companyB, 'items', excel, undefined, UPLOADS[name], route.upload.contentType.replace('*', 'jpeg'))
          : alice.send(route.method, path, BODIES[name]);
    const fill = (ids: Record<string, string>) =>
      route.path.replaceAll(/\{(\w+)\}/g, (_match, key: string) => {
        const id = ids[key];
        if (!id) throw new Error(`Add an id for {${key}} to this test`);
        return id;
      });

    it(`${name}: another company looks like it does not exist`, async () => {
      const before = await snapshot(companyB, bob.userId);
      const res = await call(fill(idsOfB));
      expect([res.status, errorCode(res)]).toEqual([404, 'not_found']);
      expect(await snapshot(companyB, bob.userId)).toBe(before);
    });

    if (/\{(?!companyId|report\})\w+\}/.test(route.path)) {
      it(`${name}: ids from another company do not work inside your own`, async () => {
        const before = await snapshot(companyB, bob.userId);
        const res = await call(fill({ ...idsOfB, companyId: companyA }));
        expect([res.status, errorCode(res)]).toEqual([404, 'not_found']);
        expect(await snapshot(companyB, bob.userId)).toBe(before);
      });
    }
  }

  it('answers contain nothing from another company', async () => {
    // The calls above are many; the limit on requests is not what is tested here.
    await redis.del(`rate:user:${alice.userId}`);
    const a = new Company(companyA, alice);
    const ownParty = await a.party('Mine');
    const own = await a.item('Mine');
    await paidStaff(a, await addMember(alice, companyA, ['owner']), 'Mine');
    for (const route of companyRoutes.filter((r) => r.method === 'get' && !/\{(?!companyId)/.test(r.path))) {
      const query = (QUERIES[`get ${route.path}`] ?? '').replace(`itemId=${NIL}`, `itemId=${own.itemId}`).replace(NIL, ownParty);
      const path = route.path.replace('{companyId}', companyA) + query;
      const res = await alice.get(path).buffer(true).expect(200);
      if (route.download) continue; // Files are opened in the next test.
      const ids = Object.entries(idsOfB).filter(([name]) => !['rowNumber', 'report', 'recordType'].includes(name));
      for (const [, id] of ids) expect(JSON.stringify(res.body)).not.toContain(id);
      expect(JSON.stringify(res.body)).not.toContain('Secret');
    }
    const session = await alice.get('/session').expect(200);
    expect(JSON.stringify(session.body)).not.toContain(companyB);
  });
});

describe('links and files', () => {
  // One person made a call to every endpoint above, more than anyone may in a minute.
  beforeAll(() => redis.del(`rate:user:${alice.userId}`, `rate:user:${bob.userId}`));

  it('exports hold only your own company', async () => {
    const download = async (who: Person, company: string, path: string) => {
      const res = await who.get(`/companies/${company}/${path}`).buffer(true).parse(asBuffer).expect(200);
      return JSON.stringify((await readSheetOrEmpty(res.body as Buffer)).rows);
    };
    for (const path of [
      'items/export?status=all',
      'parties/export?kind=customer&status=all',
      'dues/export?side=receivable',
      'stock/export',
      `gst-month/export?month=${LAST.slice(0, 7)}`,
      `attendance/sheet?month=${MONTH}`,
      `payroll-dues/esi-file?month=${MONTH}`,
    ]) {
      expect(await download(bob, companyB, path)).toContain('Secret');
      expect(await download(alice, companyA, path)).not.toContain('Secret');
    }
  });

  it('every report, and a full copy, holds only your own company', async () => {
    const run = async (who: Person, company: string, report: string) =>
      JSON.stringify((await who.get(`/companies/${company}/reports/${report}?from=2020-04-01&to=${TODAY}`).expect(200)).body);
    for (const report of REPORTS) {
      if (report !== 'sales_by_month') expect(await run(bob, companyB, report), report).toContain('Secret');
      expect(await run(alice, companyA, report), report).not.toContain('Secret');
    }
    const copy = async (company: string, userId: string) => unzipAll(await withTenant(company, { userId }, (tx) => fullExport(tx, company, { withPayroll: true })));
    expect(await copy(companyB, bob.userId)).toContain('Secret');
    const mine = await copy(companyA, alice.userId);
    expect(mine).toContain(companyA);
    for (const other of ['Secret', companyB, bob.userId]) expect(mine).not.toContain(other);
  });

  it('refuses to link a record to something in another company', async () => {
    const mine = await Company.create(alice);
    const own = first(await asTenant<{ id: string }>(mine.id, null, 'SELECT id FROM unit')).id;
    const { unitId, groupId, priceListId } = idsOfB;
    const a = await Seller.of(mine, 'unregistered');
    const item = await a.goods('My goods', '5', '1', {}, null);
    const sale = { partyId: await a.customer('My buyer'), warehouseId: a.warehouse };
    const goods = { itemId: item.itemId, unitId: item.unitId, quantity: '1', price: '1' };
    for (const [path, body] of [
      ['items', { ...ITEM, unitId }],
      ['items', { ...ITEM, unitId: own, groupId }],
      ['items', { ...ITEM, unitId: own, packs: [{ unitId, quantity: '2' }] }],
      ['parties', { ...PARTY, priceListId }],
      ['invoices', { ...INVOICE, ...sale, partyId: idsOfB.partyId }],
      ['invoices', { ...INVOICE, ...sale, lines: [{ ...goods, itemId: idsOfB.itemId }] }],
      ['invoices', { ...INVOICE, ...sale, lines: [{ ...goods, deliveryLineId: idsOfB.deliveryLineId }] }],
      ['deliveries', { ...SALE, ...sale, reason: 'Take', lines: [{ ...goods, orderLineId: idsOfB.orderLineId }] }],
    ] as const) {
      const res = await alice.send('post', `/companies/${mine.id}/${path}`, body);
      expect([path, res.status, errorCode(res)]).toEqual([path, 400, 'validation_failed']);
    }
  });

  it('an import job named with another company cannot reach its rows', async () => {
    await expect(
      withTenant(companyA, { userId: alice.userId }, (tx) =>
        runImport(tx, companyA, { importId: idsOfB.importId ?? '' }, { userId: alice.userId }),
      ),
    ).rejects.toThrow(/not found/i);
  });
});

describe('the database refuses even if the code is wrong', () => {
  it('shows nothing when no company is set', async () => {
    for (const table of TABLES) {
      expect(await asTenant(null, null, `SELECT 1 FROM ${table}`), table).toEqual([]);
    }
    expect(await asTenant(null, null, 'SELECT 1 FROM app_user')).toEqual([]);
    expect(await asTenant(null, null, 'SELECT 1 FROM user_credential')).toEqual([]);
  });

  it('shows no rows of another company, even when asked by id', async () => {
    for (const table of TABLES) {
      const column = table === 'tenant' ? 'id' : 'tenant_id';
      expect(
        await asTenant(companyA, alice.userId, `SELECT 1 FROM ${table} WHERE ${column} = $1`, [companyB]),
        table,
      ).toEqual([]);
      expect(
        await asTenant(companyB, bob.userId, `SELECT 1 FROM ${table} WHERE ${column} = $1`, [companyB]),
        `${table} should have rows, or this test proves nothing`,
      ).not.toEqual([]);
    }
  });

  it('shows colleagues by name, but never their password hash', async () => {
    const colleagues = await asTenant(companyB, bob.userId, 'SELECT 1 FROM app_user');
    expect(colleagues).toHaveLength(3);
    const credentials = await asTenant<{ user_id: string }>(
      companyB,
      bob.userId,
      'SELECT user_id FROM user_credential',
    );
    expect(credentials).toEqual([{ user_id: bob.userId }]);
  });

  it('refuses to insert into, or move rows to, another company', async () => {
    await expect(
      asTenant(
        companyA,
        alice.userId,
        `INSERT INTO number_series (id, tenant_id, document_type, prefix, pad_width, is_default, created_by)
         VALUES (gen_random_uuid(), $1, 'journal', 'EVIL', 4, false, $2)`,
        [companyB, alice.userId],
      ),
    ).rejects.toThrow(/row-level security/);
    await expect(
      asTenant(companyA, alice.userId, `UPDATE number_series SET tenant_id = $1 WHERE prefix = 'QT'`, [companyB]),
    ).rejects.toThrow(/row-level security/);
  });

  it('refuses links to rows of another company', async () => {
    const membership = first(
      await asTenant<{ id: string }>(
        companyA,
        null,
        'SELECT id FROM membership WHERE tenant_id = app_tenant_id()',
      ),
    );
    const role = first(await asTenant<{ id: string }>(companyB, null, `SELECT id FROM role WHERE code = 'owner'`));
    await expect(
      asTenant(companyA, alice.userId, 'INSERT INTO membership_role VALUES ($1, $2, $3)', [
        companyA,
        membership.id,
        role.id,
      ]),
    ).rejects.toThrow(/foreign key/);
  });

  it('forgets the company when the transaction ends', async () => {
    await withTenant(companyA, { userId: alice.userId }, async (tx) => {
      expect(await tx.role.count()).toBeGreaterThan(0);
    });
    const leaked = await Promise.all(
      Array.from({ length: 10 }, () =>
        asTenant<{ t: string | null }>(null, null, 'SELECT app_tenant_id()::text AS t'),
      ),
    );
    expect(leaked.flat().every((row) => row.t === null)).toBe(true);
  });
});
