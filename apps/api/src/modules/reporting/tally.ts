import type { AccountCategory, JournalSource } from '@erp/shared';
import { financialYearLabel, Money } from '@erp/shared';
import type { Ctx } from '../../kernel/context.ts';
import { accountIds } from '../accounting/index.ts';
import { Zip } from './zip.ts';

/**
 * One financial year as files that Tally imports: first the ledgers, then the vouchers.
 *
 * Accounts only. Tally keeps its own stock valuation and refuses vouchers on its Stock-in-Hand
 * ledgers, so the stock account goes under Current Assets and its entries come along as they are.
 */

const GROUPS: Record<AccountCategory, string> = {
  fixed_asset: 'Fixed Assets',
  current_asset: 'Current Assets',
  cash_bank: 'Bank Accounts',
  current_liability: 'Current Liabilities',
  loan: 'Loans (Liability)',
  capital: 'Capital Account',
  sales: 'Sales Accounts',
  other_income: 'Indirect Incomes',
  cost_of_sales: 'Direct Expenses',
  direct_expense: 'Direct Expenses',
  indirect_expense: 'Indirect Expenses',
};
/** Everything else is a Journal in Tally. */
const VOUCHER_TYPES: Partial<Record<JournalSource, string>> = {
  sales_invoice: 'Sales',
  credit_note: 'Credit Note',
  debit_note: 'Debit Note',
  supplier_bill: 'Purchase',
  purchase_return: 'Debit Note',
  supplier_credit: 'Debit Note',
  receipt: 'Receipt',
  payment: 'Payment',
  contra: 'Contra',
};
const PROFIT_CATEGORIES: readonly AccountCategory[] = ['sales', 'other_income', 'cost_of_sales', 'direct_expense', 'indirect_expense'];
const FETCH = 5000;

/** XML text. Characters that XML 1.0 cannot hold at all are dropped. */
const xml = (text: string) =>
  text
    // eslint-disable-next-line no-control-regex
    .replaceAll(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replaceAll(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const envelope = (report: string, company: string, messages: string[]) => `<?xml version="1.0" encoding="UTF-8"?>
<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>${report}</REPORTNAME><STATICVARIABLES><SVCURRENTCOMPANY>${xml(company)}</SVCURRENTCOMPANY></STATICVARIABLES></REQUESTDESC><REQUESTDATA>
${messages.map((message) => `<TALLYMESSAGE xmlns:UDF="TallyUDF">${message}</TALLYMESSAGE>`).join('\n')}
</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>
`;
/** Tally writes debits as negative amounts. */
const amountOf = (debit: Money) => debit.negate().toString();

interface Ledger {
  name: string;
  group: string;
  gstin: string | null;
  opening: Money;
}
interface Entry {
  journalId: string;
  date: string;
  source: JournalSource;
  number: string | null;
  narration: string | null;
  reversal: boolean;
  accountId: string;
  partyId: string | null;
  amount: string;
}

export interface TallyBooks {
  ledgers: Ledger[];
  vouchers: { id: string; type: string; date: string; number: string | null; narration: string | null; lines: { ledger: string; debit: Money }[] }[];
}

/** The books of one year, told in Tally's terms. */
export async function tallyBooks(ctx: Ctx, year: number): Promise<TallyBooks> {
  const { tx, tenantId } = ctx;
  const [from, to] = [`${year}-04-01`, `${year + 1}-03-31`];
  const accounts = await tx.account.findMany({ where: { tenantId }, orderBy: { name: 'asc' } });
  const parties = await tx.party.findMany({ where: { tenantId }, orderBy: { name: 'asc' } });
  const retained = (await accountIds(ctx, ['retained_earnings'])).get('retained_earnings') ?? '';

  // Tally tells ledgers apart by name alone, and ignores capitals.
  const taken = new Set<string>();
  const unique = (name: string, extra: string) => {
    let candidate = name.trim();
    for (let i = 1; taken.has(candidate.toLowerCase()); i++) candidate = `${name.trim()} (${extra}${i > 1 ? ` ${i}` : ''})`;
    taken.add(candidate.toLowerCase());
    return candidate;
  };
  const ledgers = new Map<string, Ledger>();
  for (const account of accounts) {
    const category = account.category as AccountCategory;
    ledgers.set(account.id, {
      name: unique(account.name, 'account'),
      group: account.moneyKind === 'cash' ? 'Cash-in-Hand' : GROUPS[category],
      gstin: null,
      opening: Money.ZERO,
    });
  }
  for (const party of parties) {
    ledgers.set(party.id, {
      name: unique(party.name, party.gstin ?? party.phone ?? (party.isCustomer ? 'customer' : 'supplier')),
      group: party.isCustomer ? 'Sundry Debtors' : 'Sundry Creditors',
      gstin: party.gstin,
      opening: Money.ZERO,
    });
  }
  const ledgerOf = (key: string) => {
    const ledger = ledgers.get(key);
    if (!ledger) throw new Error('An entry refers to an unknown account');
    return ledger;
  };

  // What a customer owes and any advance are one balance in Tally: the customer's ledger.
  const openings = await tx.$queryRaw<{ accountId: string; partyId: string | null; amount: string }[]>`
    SELECT l.account_id AS "accountId", l.party_id AS "partyId", sum(l.debit - l.credit)::numeric(18,2)::text AS amount
    FROM journal_line l JOIN journal j ON j.tenant_id = l.tenant_id AND j.id = l.journal_id
    WHERE l.tenant_id = ${tenantId}::uuid AND (j.posting_date < ${from}::date
      OR (j.kind = 'opening' AND j.posting_date <= ${to}::date))
    GROUP BY 1, 2`;
  const categoryOf = new Map(accounts.map((account) => [account.id, account.category as AccountCategory]));
  for (const row of openings) {
    const category = categoryOf.get(row.accountId);
    const key = row.partyId ?? (category && PROFIT_CATEGORIES.includes(category) ? retained : row.accountId);
    const ledger = ledgerOf(key);
    ledger.opening = ledger.opening.plus(Money.of(row.amount));
  }

  const vouchers: TallyBooks['vouchers'] = [];
  await tx.$executeRaw`DECLARE tally_rows NO SCROLL CURSOR FOR
    SELECT j.id AS "journalId", j.posting_date::text AS date, j.source_type AS source, n.formatted AS number, j.narration,
      j.reverses_id IS NOT NULL AS reversal, l.account_id AS "accountId", l.party_id AS "partyId",
      (l.debit - l.credit)::numeric(18,2)::text AS amount
    FROM journal j JOIN journal_line l ON l.tenant_id = j.tenant_id AND l.journal_id = j.id
    LEFT JOIN document_number n ON n.tenant_id = j.tenant_id AND n.document_id = CASE WHEN j.reverses_id IS NULL THEN j.source_id ELSE j.id END
    WHERE j.tenant_id = ${tenantId}::uuid AND j.posting_date BETWEEN ${from}::date AND ${to}::date AND j.kind NOT IN ('opening', 'year_close')
    ORDER BY j.posting_date, j.id, l.line_no`;
  let sums = new Map<string, Money>();
  let current: Entry | undefined;
  const finish = () => {
    if (!current) return;
    const lines = [...sums].filter(([, debit]) => !debit.isZero()).map(([ledger, debit]) => ({ ledger, debit }));
    // An advance set against a bill moves nothing between ledgers here, so Tally has nothing to record.
    if (lines.length > 0) {
      vouchers.push({
        id: current.journalId,
        type: (current.reversal ? undefined : VOUCHER_TYPES[current.source]) ?? 'Journal',
        date: current.date,
        number: current.number,
        narration: current.narration,
        lines,
      });
    }
    sums = new Map();
  };
  for (;;) {
    const rows = await tx.$queryRawUnsafe<Entry[]>(`FETCH ${FETCH} FROM tally_rows`);
    for (const row of rows) {
      if (row.journalId !== current?.journalId) finish();
      current = row;
      const { name } = ledgerOf(row.partyId ?? row.accountId);
      sums.set(name, (sums.get(name) ?? Money.ZERO).plus(Money.of(row.amount)));
    }
    if (rows.length < FETCH) break;
  }
  finish();
  await tx.$executeRaw`CLOSE tally_rows`;
  return { ledgers: [...ledgers.values()], vouchers };
}

const ledgerXml = ({ name, group, gstin, opening }: Ledger) =>
  `<LEDGER NAME="${xml(name)}" ACTION="Create"><NAME.LIST><NAME>${xml(name)}</NAME></NAME.LIST><PARENT>${xml(group)}</PARENT>` +
  `${gstin ? `<GSTREGISTRATIONTYPE>Regular</GSTREGISTRATIONTYPE><PARTYGSTIN>${xml(gstin)}</PARTYGSTIN>` : ''}` +
  `<OPENINGBALANCE>${amountOf(opening)}</OPENINGBALANCE></LEDGER>`;

const voucherXml = (voucher: TallyBooks['vouchers'][number]) =>
  `<VOUCHER REMOTEID="erp-${voucher.id}" VCHTYPE="${voucher.type}" ACTION="Create"><DATE>${voucher.date.replaceAll('-', '')}</DATE>` +
  `<VOUCHERTYPENAME>${voucher.type}</VOUCHERTYPENAME>` +
  `${voucher.number ? `<VOUCHERNUMBER>${xml(voucher.number)}</VOUCHERNUMBER>` : ''}` +
  `${voucher.narration ? `<NARRATION>${xml(voucher.narration)}</NARRATION>` : ''}` +
  voucher.lines
    .map(
      ({ ledger, debit }) =>
        `<ALLLEDGERENTRIES.LIST><LEDGERNAME>${xml(ledger)}</LEDGERNAME>` +
        `<ISDEEMEDPOSITIVE>${debit.compare(Money.ZERO) > 0 ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE><AMOUNT>${amountOf(debit)}</AMOUNT></ALLLEDGERENTRIES.LIST>`,
    )
    .join('') +
  '</VOUCHER>';

const readme = (year: number, books: TallyBooks) => `Accounts of ${financialYearLabel(year)} for Tally
================================

Take a backup in Tally first, and try these files in an empty test company.

1. Create a company in Tally whose financial year begins on 1 April ${year}.
2. Import 1-ledgers.xml as Masters. It holds ${books.ledgers.length} ledgers with their opening balances.
3. Import 2-vouchers.xml as Vouchers. It holds ${books.vouchers.length} vouchers.
4. Compare Tally's trial balance with the one in the app.

What is different in Tally:
- Only accounts are here, not stock items. The Inventory ledger holds the value of the stock.
- Dues are one balance per customer or supplier, not bill by bill.
- A cancelled document appears twice: once as entered, and once as a journal that reverses it.
- GST returns should not be prepared from these vouchers, because they carry no HSN codes or rates.
`;

export async function tallyExport(ctx: Ctx, year: number): Promise<Buffer> {
  const company = await ctx.tx.tenant.findUniqueOrThrow({ where: { id: ctx.tenantId } });
  const books = await tallyBooks(ctx, year);
  const zip = new Zip();
  zip.add('README.txt', readme(year, books));
  zip.add('1-ledgers.xml', envelope('All Masters', company.name, books.ledgers.map(ledgerXml)));
  zip.add('2-vouchers.xml', envelope('Vouchers', company.name, books.vouchers.map(voucherXml)));
  return zip.finish();
}
