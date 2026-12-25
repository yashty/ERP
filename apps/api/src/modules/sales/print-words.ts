/** Words on printed documents, and amounts written out. */
export const PRINT_LANGUAGES = ['en', 'hi'] as const;
export type PrintLanguage = (typeof PRINT_LANGUAGES)[number];

const en = {
  tax_invoice: 'Tax invoice',
  bill_of_supply: 'Bill of supply',
  invoice: 'Invoice',
  credit_note: 'Credit note',
  debit_note: 'Debit note',
  quotation: 'Quotation',
  request: 'Order request',
  order: 'Sales order',
  test: 'TEST ONLY. Made with made-up GST rules. Not a valid tax document.',
  cancelled: 'CANCELLED',
  billTo: 'Bill to',
  shipTo: 'Ship to',
  gstin: 'GSTIN',
  phone: 'Phone',
  number: 'Number',
  date: 'Date',
  dueDate: 'Pay by',
  validUntil: 'Valid until',
  wantedBy: 'Wanted by',
  reference: 'Reference',
  place: 'Place of supply',
  againstInvoice: 'For invoice',
  item: 'Item',
  hsn: 'HSN',
  batch: 'Batch',
  quantity: 'Qty',
  price: 'Price',
  discount: 'Disc. %',
  free: 'Free',
  amount: 'Amount',
  gst: 'GST %',
  goods: 'Value of goods',
  charges: 'Freight and packing',
  cgst: 'CGST',
  sgst: 'SGST',
  igst: 'IGST',
  cess: 'Cess',
  roundOff: 'Round off',
  total: 'Total',
  words: 'In words',
  notes: 'Notes',
  terms: 'Terms',
  bank: 'Pay to',
  signature: 'Authorised signatory',
  eInvoice: 'E-invoice number (IRN)',
  eWayBill: 'E-way bill number',
  state: 'State',
  statement: 'Statement of account',
  opening: 'Opening balance',
  closing: 'Balance to pay',
  credit: 'Balance in your favour',
  entry: 'Entry',
  charged: 'Billed',
  received: 'Received',
  balance: 'Balance',
  receipt: 'Payment received',
  payment: 'Payment made',
  other: 'Adjustment',
  bill: 'Purchase from you',
};
export type PrintWords = typeof en;
const hi: PrintWords = {
  tax_invoice: 'टैक्स इनवॉइस',
  bill_of_supply: 'बिल ऑफ़ सप्लाई',
  invoice: 'बिल',
  credit_note: 'क्रेडिट नोट',
  debit_note: 'डेबिट नोट',
  quotation: 'कोटेशन',
  request: 'ऑर्डर का अनुरोध',
  order: 'बिक्री ऑर्डर',
  test: 'केवल जाँच के लिए। GST के नियम काल्पनिक हैं। यह मान्य टैक्स दस्तावेज़ नहीं है।',
  cancelled: 'रद्द',
  billTo: 'ग्राहक',
  shipTo: 'माल यहाँ भेजें',
  gstin: 'GSTIN',
  phone: 'फ़ोन',
  number: 'नंबर',
  date: 'तारीख',
  dueDate: 'भुगतान की तारीख',
  validUntil: 'मान्य तारीख',
  wantedBy: 'कब तक चाहिए',
  reference: 'संदर्भ',
  place: 'सप्लाई का राज्य',
  againstInvoice: 'इस बिल के लिए',
  item: 'आइटम',
  hsn: 'HSN',
  batch: 'बैच',
  quantity: 'मात्रा',
  price: 'दाम',
  discount: 'छूट %',
  free: 'मुफ़्त',
  amount: 'रकम',
  gst: 'GST %',
  goods: 'माल का मूल्य',
  charges: 'भाड़ा और पैकिंग',
  cgst: 'CGST',
  sgst: 'SGST',
  igst: 'IGST',
  cess: 'सेस',
  roundOff: 'राउंड ऑफ़',
  total: 'कुल',
  words: 'शब्दों में',
  notes: 'नोट',
  terms: 'शर्तें',
  bank: 'यहाँ भुगतान करें',
  signature: 'अधिकृत हस्ताक्षर',
  eInvoice: 'ई-इनवॉइस नंबर (IRN)',
  eWayBill: 'ई-वे बिल नंबर',
  state: 'राज्य',
  statement: 'खाते का विवरण',
  opening: 'शुरुआती बाकी',
  closing: 'कुल बाकी',
  credit: 'आपके जमा',
  entry: 'विवरण',
  charged: 'बिल',
  received: 'प्राप्त',
  balance: 'बाकी',
  receipt: 'भुगतान मिला',
  payment: 'भुगतान किया',
  other: 'समायोजन',
  bill: 'आपसे खरीद',
};
export const WORDS: Record<PrintLanguage, PrintWords> = { en, hi };

const ONES = [
  '', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen',
  'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen',
];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

function numberInWords(n: number): string {
  if (n < 20) return ONES[n] ?? '';
  if (n < 100) return [TENS[Math.floor(n / 10)], ONES[n % 10]].filter(Boolean).join('-');
  for (const [size, name] of [[10_000_000, 'crore'], [100_000, 'lakh'], [1000, 'thousand'], [100, 'hundred']] as const) {
    if (n >= size) return [numberInWords(Math.floor(n / size)), name, numberInWords(n % size)].filter(Boolean).join(' ');
  }
  return '';
}

/** "1250.50" is "Rupees one thousand two hundred fifty and fifty paise only". */
export function rupeesInWords(amount: string): string {
  const [rupees = '0', paise = '00'] = amount.replace('-', '').split('.');
  const whole = numberInWords(Number(rupees)) || 'zero';
  return `Rupees ${whole}${Number(paise) > 0 ? ` and ${numberInWords(Number(paise))} paise` : ''} only`;
}
