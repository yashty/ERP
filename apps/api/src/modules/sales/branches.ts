import { GST_PARTS, isOtherState, lineAmount, Money, type PrintAddress, sumOfTax, taxOn } from '@erp/shared';
import { invalid } from '../../kernel/context.ts';
import { AppError } from '../../kernel/errors.ts';
import { issueNumber } from '../../kernel/numbering.ts';
import { type PostLine, postJournalIfAny, reverseJournal } from '../accounting/index.ts';
import { onBranchSupply } from '../inventory/index.ts';
import { sellerAddress } from '../masters/index.ts';
import { assertNoEDocument, cancelInput, cancelOutput, queueEDocument, ratesOn, recordInput, recordOutput, sellerOn } from '../tax/index.ts';
import { partsText, sumParts, unitCodes } from './invoices.ts';
import { assertHsn, getSalesSetting } from './terms.ts';

/**
 * Goods sent to a warehouse of another GSTIN of the same company (docs/adr/0028-several-gstins.md).
 * One GSTIN owes the tax and the other may take it as credit. Nobody owes anybody money, and it is
 * no sale in the books: the goods keep their cost.
 */

onBranchSupply({
  read: async (ctx, input, lines, places) => {
    const { tx, tenantId } = ctx;
    const { company, rules } = await sellerOn(ctx, input.date, places.from);
    const { company: receiver } = await sellerOn(ctx, input.date, places.to);
    if (!rules?.transfersBetweenGstins) {
      throw new AppError('branch_transfer_unconfirmed', 'The GST rules in use do not say how goods sent to another GSTIN are taxed');
    }
    const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    const seller = sellerAddress(company, tenant.name);
    const buyer: PrintAddress = sellerAddress(receiver, tenant.name);
    const place = receiver.stateCode ?? '';
    const otherState = isOtherState(rules, { treatment: 'registered', seller: company.stateCode ?? '', place });
    const rates = await ratesOn(ctx, rules, lines.map((line) => line.item), input.date);
    const read = lines.map((line, index) => {
      const price = input.lines[index]?.price ?? null;
      if (price === null || Number(price) === 0) throw invalid(`lines.${index}.price`, 'Enter the value for GST');
      const rate = rates.get(line.item.id);
      if (!rate) throw new Error('Rate lost');
      const amount = lineAmount(line.unitQuantity, price, '0');
      return { line, price, rate, amount, tax: taxOn(rules, amount, rate, otherState) };
    });
    await assertHsn(ctx, read.map(({ line }) => line.item));
    const goodsTotal = Money.sum(read.map((line) => line.amount));
    const tax = sumParts(read.map((line) => line.tax));
    const total = goodsTotal.plus(sumOfTax(tax));
    return {
      document: {
        ruleSet: rules.code,
        seller,
        billTo: buyer,
        placeOfSupply: place,
        goodsTotal: goodsTotal.toString(),
        ...partsText(tax),
        total: total.toString(),
      },
      lines: read.map(({ line, price, rate, amount, tax: own }) => ({
        hsnCode: line.item.hsnCode,
        price,
        amount: amount.toString(),
        ...rate,
        ...partsText(own),
      })),
      post: async (id) => {
        const { date } = input;
        await postJournalIfAny(ctx, {
          date,
          source: { type: 'stock_transfer', id },
          narration: input.notes,
          lines: GST_PARTS.flatMap((part): PostLine[] => [
            { account: `input_pending_${part}`, debit: tax[part], gstRegistrationId: places.to },
            { account: `output_${part}`, credit: tax[part], gstRegistrationId: places.from },
          ]),
        });
        const units = await unitCodes(ctx, lines.map((line) => line.item.id));
        await recordOutput(ctx, {
          type: 'stock_transfer',
          id,
          date,
          gstRegistrationId: places.from,
          party: { id: null, name: buyer.name, gstin: buyer.gstin, treatment: 'registered' },
          placeOfSupply: place,
          interState: otherState,
          total,
          lines: read.map(({ line, rate, amount, tax: own }) => ({
            hsnCode: line.item.hsnCode,
            unitCode: units.get(line.item.id) ?? '',
            quantity: line.quantity,
            rate,
            taxable: amount,
            tax: own,
          })),
        });
        const { formatted } = await issueNumber(tx, tenantId, { type: 'transfer_invoice', id, date, gstRegistrationId: places.from });
        await recordInput(ctx, {
          type: 'stock_transfer',
          id,
          gstRegistrationId: places.to,
          from: { gstin: seller.gstin ?? '' },
          number: formatted,
          date,
          taxable: goodsTotal,
          gst: partsText(tax),
          reverseCharge: false,
        });
        if ((await getSalesSetting(ctx)).eInvoice && rules.eInvoiceFor.includes('registered')) {
          await queueEDocument(ctx, {
            kind: 'e_invoice',
            sourceType: 'stock_transfer',
            sourceId: id,
            payload: {
              documentKind: 'invoice',
              number: formatted,
              date,
              seller,
              buyer,
              shipTo: null,
              placeOfSupply: place,
              total: total.toString(),
              lines: read.map(({ line, rate, amount, tax: own }) => ({
                name: line.item.name,
                hsn: line.item.hsnCode,
                quantity: line.quantity,
                unit: units.get(line.item.id) ?? '',
                free: false,
                taxable: amount.toString(),
                gstRate: rate.gstRate,
                ...partsText(own),
              })),
            },
          });
        }
        return formatted;
      },
    };
  },
  cancel: async (ctx, { id, date: made }, { date, reason }) => {
    const { tx, tenantId } = ctx;
    // After the month its GST may be reported already.
    if (date.slice(0, 7) !== made.slice(0, 7)) throw new AppError('transfer_month_over', 'Receive the goods and send them back');
    await assertNoEDocument(ctx, id);
    await cancelInput(ctx, id);
    await cancelOutput(ctx, id);
    const journal = await tx.journal.findFirst({ where: { tenantId, sourceType: 'stock_transfer', sourceId: id, reversesId: null } });
    if (journal) await reverseJournal(ctx, journal.id, { date, narration: reason });
  },
});
