import { Money, type StateCode, STATE_NAMES, type Voucher } from '@erp/shared';
import { type Ctx, need } from '../../kernel/context.ts';
import { notFound } from '../../kernel/errors.ts';
import { paperFile, type Sheet, sheetHtml } from '../../kernel/print-sheet.ts';
import { type PrintLanguage, type PrintWords, WORDS } from '../../kernel/print-words.ts';
import { onShared, type PaperReader } from '../../kernel/share-links.ts';
import { printDay, showAmount } from '../../kernel/show.ts';
import { ownAddress, partyAddress } from '../masters/index.ts';
import { listVouchers } from './vouchers.ts';

/** The receipt a customer gets for money, and the slip a supplier gets with a payment. */

/** A part of a payment that is for a bill whose GST the buyer pays to the government. */
export interface ReversePart {
  billId: string;
  description: string;
  taxable: Money;
  /** As text, because one bill can have several. */
  rate: string;
  tax: Money;
  placeOfSupply: string | null;
}
type ReverseCharge = (ctx: PaperReader, paid: readonly { billId: string; amount: Money }[]) => Promise<ReversePart[]>;
let reverseChargeOf: ReverseCharge = () => Promise.resolve([]);
/** Purchases know which bills are under reverse charge. This module may not look into them. */
export function onReverseCharge(read: ReverseCharge): void {
  reverseChargeOf = read;
}

async function settledBills({ tx, tenantId }: PaperReader, journalId: string) {
  const rows = await tx.$queryRaw<{ billId: string; amount: string }[]>`
    SELECT j.source_id AS "billId", s.amount::text FROM settlement s
    JOIN open_item i ON i.tenant_id = s.tenant_id AND i.id = s.open_item_id
    JOIN journal j ON j.tenant_id = i.tenant_id AND j.id = i.journal_id AND j.source_type = 'supplier_bill'
    WHERE s.tenant_id = ${tenantId}::uuid AND s.journal_id = ${journalId}::uuid`;
  return rows.map((row) => ({ billId: row.billId, amount: Money.of(row.amount) }));
}

async function voucherSheet(ctx: PaperReader, voucher: Voucher, language: PrintLanguage): Promise<Sheet> {
  const w = WORDS[language];
  const receipt = voucher.kind === 'receipt';
  const bills = receipt ? [] : await settledBills(ctx, voucher.journalId);
  const reverse = bills.length > 0 ? await reverseChargeOf(ctx, bills) : [];
  const settled = Money.sum(voucher.settled.map((row) => Money.of(row.amount)));
  const cleared = Money.sum([voucher.amount, voucher.discount, voucher.tds].map((amount) => Money.of(amount)));
  const advance = cleared.minus(settled);
  const seller = await ownAddress(ctx, null);
  const minus = (amount: string) => Money.of(amount).negate().toString();
  const table: Pick<Sheet, 'columns' | 'rows'> =
    reverse.length > 0
      ? {
          columns: ['againstBill', 'taxable', 'gst', 'reverseTax'],
          rows: reverse.map((part) => [part.description, showAmount(part.taxable.toString()), part.rate, showAmount(part.tax.toString())]),
        }
      : voucher.partyId
        ? {
            columns: ['againstBill', 'amount'],
            rows: [
              ...voucher.settled.map((row) => [row.reference ?? '', showAmount(row.amount)]),
              ...(advance.isZero() ? [] : [[w.advance, showAmount(advance.toString())]]),
            ],
          }
        : { columns: [], rows: [] };
  const state = reverse[0]?.placeOfSupply as StateCode | null | undefined;
  return {
    title: receipt ? 'receiptVoucher' : reverse.length > 0 ? 'payment_voucher' : 'paymentAdvice',
    marks: voucher.cancelled ? ['cancelled'] : [],
    seller,
    billToLabel: receipt ? 'receivedFrom' : 'paidTo',
    billTo: voucher.partyId
      ? await partyAddress(ctx, voucher.partyId)
      : { name: voucher.name ?? '', gstin: null, lines: [], stateCode: null, phone: null },
    facts: [
      ['number', voucher.number],
      ['date', printDay(voucher.date)],
      ['paidBy', voucher.mode && w[`mode_${voucher.mode}` as keyof PrintWords]],
      ['reference', voucher.reference],
      ['place', state ? `${STATE_NAMES[state]} (${state})` : null],
    ],
    ...table,
    totals: [
      ['settledTotal', cleared.equals(Money.of(voucher.amount)) ? '0' : cleared.toString()],
      ['discountGiven', minus(voucher.discount)],
      ['taxHeld', minus(voucher.tds)],
    ],
    total: voucher.amount,
    totalLabel: receipt ? 'moneyReceived' : 'moneyPaid',
    blocks: [
      ['notes', voucher.narration],
      ['please_note', receipt && voucher.mode === 'cheque' ? w.chequeNote : reverse.length > 0 ? w.payableToGovernment : null],
    ],
    qr: null,
  };
}

export async function voucherHtml(ctx: PaperReader, id: string, language: PrintLanguage) {
  const row = await ctx.tx.moneyVoucher.findUnique({ where: { tenantId_id: { tenantId: ctx.tenantId, id } } });
  // Moving money between our own accounts is nobody else's business.
  if (!row || (row.kind !== 'receipt' && row.kind !== 'payment')) throw notFound();
  const { items } = await listVouchers(ctx, { kind: row.kind, q: '', id });
  const [voucher] = items;
  if (!voucher) throw notFound();
  return { number: voucher.number, html: sheetHtml(await voucherSheet(ctx, voucher, language), language) };
}

export const printedVoucher = async (ctx: PaperReader, id: string, language: PrintLanguage) => paperFile(await voucherHtml(ctx, id, language));

onShared('money_voucher', {
  permissions: ['receipts.view', 'payments.view'],
  // Which of the two is needed depends on the voucher, and is asked when it is read.
  toShare: [],
  file: (ctx, { id }) => printedVoucher(ctx, id, 'en'),
});

/** Sending a receipt or slip is for people who may make one. */
export async function needToShare(ctx: Ctx, id: string): Promise<void> {
  const row = await ctx.tx.moneyVoucher.findUnique({ where: { tenantId_id: { tenantId: ctx.tenantId, id } } });
  if (!row) throw notFound();
  need(ctx, ...(row.kind === 'receipt' ? (['receipts.create', 'receipts.post'] as const) : (['payments.post'] as const)));
}
