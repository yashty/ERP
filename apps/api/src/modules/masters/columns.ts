import {
  IMPORT_COLUMNS,
  isCalendarDate,
  type ImportColumn,
  type ImportKind,
  type ImportMapping,
  STATE_CODES,
  STATE_NAMES,
  type StateCode,
} from '@erp/shared';

/** Column titles in our templates and exports. */
export const TITLES: Record<ImportColumn, string> = {
  partyName: 'Customer or supplier',
  billNumber: 'Bill number',
  billDate: 'Bill date',
  dueDate: 'Due date',
  dueAmount: 'Amount due',
  name: 'Name',
  gstin: 'GSTIN',
  gstTreatment: 'GST type',
  contactName: 'Contact person',
  phone: 'Phone',
  email: 'Email',
  line1: 'Address line 1',
  line2: 'Address line 2',
  city: 'City',
  stateCode: 'State',
  pincode: 'PIN code',
  creditLimit: 'Credit limit',
  creditDays: 'Credit days',
  priceList: 'Price list',
  salesperson: 'Salesperson',
  route: 'Route',
  sku: 'Item code',
  barcode: 'Barcode',
  hsnCode: 'HSN',
  group: 'Group',
  unit: 'Unit',
  packUnit: 'Pack unit',
  packQuantity: 'Pack quantity',
  mrp: 'MRP',
  salePrice: 'Sale price',
  kind: 'Type',
  trackBatch: 'Track batch',
  trackExpiry: 'Track expiry',
  itemName: 'Item',
  warehouse: 'Warehouse',
  batchNumber: 'Batch number',
  expiryDate: 'Expiry date',
  quantity: 'Quantity',
  unitCost: 'Cost per unit',
  supplierGstin: 'GSTIN of supplier',
  supplierName: 'Supplier',
  documentKind: 'Document type',
  taxable: 'Taxable value',
  igst: 'IGST',
  cgst: 'CGST',
  sgst: 'SGST',
  cess: 'Cess',
};

/** Other titles people and Tally use, without spaces or punctuation. */
const ALSO: Partial<Record<ImportColumn, string[]>> = {
  partyName: ['partyname', 'name', 'party', 'customer', 'supplier', 'customername', 'suppliername', 'ledgername', 'नाम'],
  billNumber: ['billno', 'invoiceno', 'invoicenumber', 'refno', 'reference', 'voucherno', 'bill', 'बिलनंबर'],
  billDate: ['date', 'invoicedate', 'refdate', 'तारीख'],
  dueDate: ['dueon', 'duedt'],
  dueAmount: ['amount', 'balance', 'pending', 'pendingamount', 'outstanding', 'closingbalance', 'due', 'बकाया'],
  name: ['partyname', 'customername', 'suppliername', 'ledgername', 'itemname', 'stockitem', 'productname', 'product', 'item', 'party', 'customer', 'supplier', 'description', 'particulars', 'नाम'],
  gstin: ['gstno', 'gstnumber', 'gst', 'gstinuin', 'partygstin'],
  gstTreatment: ['registrationtype', 'gstregistrationtype', 'gsttreatment'],
  contactName: ['contact', 'contactname', 'संपर्क'],
  phone: ['mobile', 'mobileno', 'phoneno', 'phonenumber', 'contactno', 'mobilenumber', 'फ़ोन', 'फोन', 'मोबाइल'],
  email: ['emailid', 'mail', 'ईमेल'],
  line1: ['address', 'address1', 'पता'],
  line2: ['address2', 'area', 'locality'],
  city: ['town', 'station', 'शहर'],
  stateCode: ['statename', 'statecode', 'राज्य'],
  pincode: ['pin', 'zip', 'postalcode', 'पिनकोड'],
  creditLimit: ['limit', 'उधारसीमा'],
  creditDays: ['creditperiod', 'dueindays', 'paymentterms'],
  sku: ['sku', 'code', 'partno', 'partnumber', 'alias', 'productcode'],
  barcode: ['ean', 'upc'],
  hsnCode: ['hsncode', 'hsnsac', 'hsnno'],
  group: ['category', 'stockgroup', 'under', 'brand', 'itemgroup'],
  unit: ['uom', 'units', 'baseunit', 'इकाई'],
  packUnit: ['alternateunit', 'altunit'],
  packQuantity: ['conversion', 'packsize', 'pcsperbox'],
  salePrice: ['price', 'rate', 'sellingprice', 'salesprice', 'saleprice', 'standardprice'],
  kind: ['itemtype'],
  trackBatch: ['batch'],
  trackExpiry: ['expiry'],
  itemName: ['itemname', 'name', 'stockitem', 'productname', 'product', 'itemcode', 'sku', 'particulars', 'आइटम'],
  warehouse: ['godown', 'location', 'store', 'गोदाम'],
  batchNumber: ['batchno', 'batch', 'lotno', 'lot'],
  expiryDate: ['expiry', 'exp', 'expdate', 'expirydt'],
  quantity: ['qty', 'closingqty', 'closingstock', 'stock', 'closingquantity', 'मात्रा'],
  unitCost: ['rate', 'cost', 'costprice', 'purchaserate', 'price', 'unitprice'],
  supplierGstin: ['gstin', 'suppliergstin', 'gstinuin', 'ctin'],
  supplierName: ['tradelegalname', 'tradename', 'legalname', 'name'],
  documentKind: ['type', 'notetype', 'invoicetype'],
  taxable: ['taxablevalue', 'taxableamount'],
  igst: ['integratedtax', 'integratedtaxamount'],
  cgst: ['centraltax', 'centraltaxamount'],
  sgst: ['stateuttax', 'statetax', 'sgstutgst', 'stateuttaxamount'],
  cess: ['cessamount'],
};

const plain = (text: string) => text.toLowerCase().replaceAll(/[^\p{L}\p{M}\p{N}]/gu, '');

export function guessMapping(kind: ImportKind, headers: string[]): ImportMapping {
  const titles = headers.map(plain);
  const mapping: ImportMapping = {};
  const used = new Set<number>();
  // Exact titles first, so "Address line 1" is not lost to a looser match.
  const passes: ((column: ImportColumn) => string[])[] = [
    (column) => [plain(TITLES[column])],
    (column) => (ALSO[column] ?? []).map(plain),
  ];
  for (const names of passes) {
    for (const column of IMPORT_COLUMNS[kind]) {
      if (mapping[column] !== undefined) continue;
      const index = titles.findIndex((title, i) => !used.has(i) && names(column).includes(title));
      if (index >= 0) {
        mapping[column] = index;
        used.add(index);
      }
    }
  }
  return mapping;
}

// Reading what people write in cells. `undefined` means "not understood".

const YES = ['yes', 'y', 'true', '1', 'हाँ', 'हां'];
const NO = ['no', 'n', 'false', '0', 'नहीं'];
export function readYesNo(text: string): boolean | undefined {
  const value = text.trim().toLowerCase();
  return YES.includes(value) ? true : NO.includes(value) ? false : undefined;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** Understands Excel dates, 31/03/2026, 31-3-26 and 31-Mar-2026. The day always comes first. */
export function readDate(text: string): string | undefined {
  const value = text.trim().split(/[ T]\d{1,2}:/)[0]?.trim() ?? '';
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value);
  const local = /^(\d{1,2})[-/. ]([a-z]{3,9}|\d{1,2})[-/. ,]+(\d{2}|\d{4})$/i.exec(value);
  const [year, month, day] = iso ? iso.slice(1) : local ? [local[3], local[2], local[1]] : [];
  if (!year || !month || !day) return undefined;
  const number = /^\d/.test(month) ? Number(month) : MONTHS.indexOf(month.slice(0, 3).toLowerCase()) + 1;
  const two = (n: string | number) => String(n).padStart(2, '0');
  const date = `${year.length === 2 ? `20${year}` : year}-${two(number)}-${two(day)}`;
  return isCalendarDate(date) ? date : undefined;
}

export const readAmount = (text: string) => text.replace(/^(₹|rs\.?|inr)\s*/i, '').replaceAll(/[,\s]/g, '');

/** Excel drops the zero in front of HSN 0402. HSN codes always have an even number of digits. */
export function readHsn(text: string): string {
  const digits = text.replaceAll(/[\s.]/g, '');
  return /^\d+$/.test(digits) && digits.length % 2 === 1 ? `0${digits}` : digits;
}

const STATE_ALIASES: Record<string, StateCode> = {
  orissa: '21',
  uttaranchal: '05',
  pondicherry: '34',
  newdelhi: '07',
  jammukashmir: '01',
  jk: '01',
  andamannicobarislands: '35',
  damananddiu: '26',
  dadraandnagarhaveli: '26',
};
const STATE_BY_NAME = new Map<string, StateCode>([
  ...STATE_CODES.map((code) => [plain(STATE_NAMES[code]), code] as const),
  ...Object.entries(STATE_ALIASES),
]);
/** Understands "Maharashtra", "27", "7" and "27-Maharashtra". */
export function readState(text: string): StateCode | undefined {
  const number = /^\s*(\d{1,2})(?!\d)/.exec(text)?.[1]?.padStart(2, '0');
  return number ? STATE_CODES.find((code) => code === number) : STATE_BY_NAME.get(plain(text));
}

const UNIT_ALIASES: Record<string, string> = {
  NOS: 'PCS', NO: 'PCS', PC: 'PCS', PIECE: 'PCS', PCE: 'PCS', KGS: 'KG', KILO: 'KG', LTRS: 'LTR', LT: 'LTR',
  LITER: 'LTR', LITERS: 'LTR', LITRES: 'LTR', MTRS: 'MTR', METER: 'MTR', METERS: 'MTR', METRES: 'MTR',
  BOXES: 'BOX', CARTONS: 'CTN', PACKET: 'PKT', PACKETS: 'PKT', PKTS: 'PKT', BAGS: 'BAG', DOZEN: 'DOZ', SETS: 'SET',
};
export function readUnit<U extends { code: string; name: string }>(text: string, units: U[]): U | undefined {
  const wanted = text.trim().replace(/\.$/, '').toUpperCase();
  const find = (code: string) => units.find((u) => u.code === code || u.name.toUpperCase() === code);
  return find(wanted) ?? find(UNIT_ALIASES[wanted] ?? '');
}

export function readGstTreatment(text: string): string | undefined {
  const value = plain(text);
  if (['registered', 'regular'].includes(value)) return 'registered';
  if (['unregistered', 'consumer', 'unregisteredconsumer'].includes(value)) return 'unregistered';
  if (value.startsWith('composition')) return 'composition';
  if (value.includes('sez')) return 'sez';
  return undefined;
}

export function readItemKind(text: string): 'stocked' | 'service' | undefined {
  const value = plain(text);
  if (['service', 'services', 'सेवा'].includes(value)) return 'service';
  if (['stocked', 'goods', 'product', 'item', 'सामान'].includes(value)) return 'stocked';
  return undefined;
}
