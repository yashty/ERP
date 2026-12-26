import { decimal, GST_PARTS, Money, type TaxParts } from '@erp/shared';
import type { Ctx } from '../../kernel/context.ts';
import { money, plain } from '../../kernel/documents.ts';

type Decimal = ReturnType<typeof decimal>;
type Amounts = Record<'cgst' | 'sgst' | 'igst' | 'cess', { toFixed: (digits?: number) => string }>;
interface InvoiceLine extends Amounts {
  id: string;
  quantity: { toFixed: () => string };
  amount: { toFixed: (digits?: number) => string };
  charge: { toFixed: (digits?: number) => string };
  cost: { toFixed: (digits?: number) => string };
}

export interface Credited {
  /** Value before GST with later debit notes, and the GST on it. */
  value: Money;
  tax: TaxParts;
  /** The part of `value` that is goods, less price cuts given later. */
  goods: Money;
  /** Taken away by credit notes with GST. */
  taxUsed: TaxParts;
  /** What credit notes may still take away. */
  creditable: Money;
  returned: { quantity: Decimal; value: Money; cost: Money };
}

/** What notes did to each line of an invoice so far. */
export async function creditedOf({ tx, tenantId }: Ctx, lines: readonly InvoiceLine[]): Promise<(lineId: string) => Credited> {
  const notes = await tx.salesNoteLine.findMany({
    where: { tenantId, invoiceLineId: { in: lines.map((line) => line.id) }, note: { isCancelled: false } },
    include: { note: true },
  });
  const taxOf = (row: Amounts) => Object.fromEntries(GST_PARTS.map((part) => [part, money(row[part])])) as TaxParts;
  const add = (a: TaxParts, b: TaxParts) => Object.fromEntries(GST_PARTS.map((part) => [part, a[part].plus(b[part])])) as TaxParts;
  const none = { cgst: Money.ZERO, sgst: Money.ZERO, igst: Money.ZERO, cess: Money.ZERO };
  const byLine = new Map(
    lines.map((line): [string, Credited] => {
      const mine = notes.filter((row) => row.invoiceLineId === line.id);
      const debits = mine.filter((row) => row.note.kind === 'debit');
      const credits = mine.filter((row) => row.note.kind === 'credit');
      const returns = credits.filter((row) => row.note.reason === 'return');
      const sum = (rows: typeof mine) => Money.sum(rows.map((row) => money(row.amount)));
      const value = money(line.amount).plus(money(line.charge)).plus(sum(debits));
      const cuts = sum(credits).minus(sum(returns));
      return [
        line.id,
        {
          value,
          tax: debits.reduce((total, row) => add(total, taxOf(row)), taxOf(line)),
          goods: money(line.amount).plus(sum(debits)).minus(cuts),
          taxUsed: credits.reduce((total, row) => add(total, taxOf(row)), none),
          creditable: value.minus(sum(credits)),
          returned: {
            quantity: returns.reduce((total, row) => total.plus(row.quantity ? plain(row.quantity) : '0'), decimal('0')),
            value: sum(returns),
            cost: Money.sum(returns.map((row) => money(row.cost))),
          },
        },
      ];
    }),
  );
  return (lineId) => {
    const found = byLine.get(lineId);
    if (!found) throw new Error('Unknown line');
    return found;
  };
}
