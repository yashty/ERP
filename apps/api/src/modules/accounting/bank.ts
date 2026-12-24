import { createHash } from 'node:crypto';
import { Money, type Reconciliation } from '@erp/shared';
import { v7 as uuidv7 } from 'uuid';
import { AppError, notFound } from '../../kernel/errors.ts';
import { readAmount, readDate, readSheet } from '../masters/index.ts';
import { type Ctx, invalid, toDate } from '../../kernel/context.ts';

/** How many lines of each kind the screen shows at a time. */
const SHOWN = 300;
/** Banks can take a few days to clear a cheque. */
const NEAR_DAYS = 5;

const TITLES = {
  date: ['date', 'txndate', 'transactiondate', 'trandate', 'valuedate', 'postingdate', 'तारीख'],
  text: ['description', 'narration', 'particulars', 'details', 'transactiondetails', 'remarks', 'transactionremarks', 'विवरण'],
  reference: ['refno', 'chqno', 'chequeno', 'chqrefno', 'refnochequeno', 'referenceno', 'utr', 'chequenumber', 'reference', 'transactionid', 'instrumentno'],
  out: ['debit', 'withdrawal', 'withdrawals', 'withdrawalamt', 'withdrawalamount', 'debitamount', 'dr', 'paid', 'निकासी'],
  in: ['credit', 'deposit', 'deposits', 'depositamt', 'depositamount', 'creditamount', 'cr', 'received', 'जमा'],
  amount: ['amount', 'transactionamount', 'txnamount', 'राशि'],
  sign: ['drcr', 'crdr', 'type', 'transactiontype'],
  balance: ['balance', 'closingbalance', 'runningbalance', 'availablebalance', 'शेष'],
} as const;
type Column = keyof typeof TITLES;

function findColumns(cells: string[]): Partial<Record<Column, number>> {
  const plain = cells.map((cell) =>
    cell.toLowerCase().replaceAll(/\(.*?\)|₹|\binr\b/g, '').replaceAll(/[^\p{L}\p{M}\p{N}]/gu, ''),
  );
  const found: Partial<Record<Column, number>> = {};
  for (const [column, names] of Object.entries(TITLES) as [Column, readonly string[]][]) {
    const index = plain.findIndex((cell) => names.includes(cell));
    if (index >= 0) found[column] = index;
  }
  return found;
}
const usable = (c: Partial<Record<Column, number>>) =>
  c.date !== undefined && ((c.in !== undefined && c.out !== undefined) || c.amount !== undefined);

/** "1,200.50 Cr" is 1200.50; "-200" and "(200)" are -200. */
function readMoney(text: string): Money | undefined {
  const value = readAmount(text);
  const parts = /^(-|\()?(\d+(?:\.\d+)?)\)?(dr|cr)?\.?$/i.exec(value);
  if (!parts?.[2]) return undefined;
  const amount = Money.round(parts[2]);
  return parts[1] || parts[3]?.toLowerCase() === 'dr' ? amount.negate() : amount;
}

interface StatementLine {
  date: string;
  description: string;
  reference: string | null;
  amount: Money;
  fingerprint: string;
}

export async function readStatement(file: Buffer): Promise<StatementLine[]> {
  const sheet = await readSheet(file, (cells) => usable(findColumns(cells))).catch((error: unknown) => {
    throw error instanceof AppError && error.code === 'file_empty'
      ? new AppError('statement_columns', 'Could not find the date and amount columns')
      : error;
  });
  const columns = findColumns(sheet.headers);
  const lines: StatementLine[] = [];
  const seen = new Map<string, number>();
  for (const { cells, rowNumber } of sheet.rows) {
    const cell = (column: Column) => cells[columns[column] ?? -1] ?? '';
    const date = readDate(cell('date'));
    const part = (column: Column) => (cell(column) === '' ? Money.ZERO : readMoney(cell(column)));
    // Totals and notes under the table have no date.
    if (!date) continue;
    let amount: Money | undefined;
    if (columns.in !== undefined && columns.out !== undefined) {
      const [credit, debit] = [part('in'), part('out')];
      // Some banks print money out as a negative number, or mark it "Dr".
      amount = credit && debit && credit.minus(debit.compare(Money.ZERO) < 0 ? debit.negate() : debit);
    } else {
      amount = part('amount');
      if (amount && amount.compare(Money.ZERO) > 0 && /^d/i.test(cell('sign'))) amount = amount.negate();
    }
    if (!amount) throw invalid(`row ${rowNumber}`, 'The amount is not a number');
    if (amount.isZero()) continue;
    const description = cell('text');
    const reference = cell('reference') || null;
    const key = [date, amount, description, reference ?? '', cell('balance')].join('|');
    // Two equal lines in one file are two payments. The same line in the next file is the same payment.
    const nth = (seen.get(key) ?? 0) + 1;
    seen.set(key, nth);
    const fingerprint = createHash('sha256').update(`${key}|${nth}`).digest('hex');
    lines.push({ date, description, reference, amount, fingerprint });
  }
  if (lines.length === 0) throw new AppError('file_empty', 'This file has no rows');
  return lines;
}

async function lockBank({ tx, tenantId }: Ctx, accountId: string): Promise<void> {
  const account = await tx.account.findFirst({ where: { tenantId, id: accountId, moneyKind: 'bank' } });
  if (!account) throw notFound();
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`bank:${accountId}`}, 0))`;
}

export async function uploadStatement(ctx: Ctx, input: { accountId: string; fileName: string }, file: Buffer) {
  const { tx, tenantId, actor } = ctx;
  await lockBank(ctx, input.accountId);
  const lines = await readStatement(file);
  const statement = await tx.bankStatement.create({ data: { ...input, tenantId, createdBy: actor.userId } });
  let added = 0;
  for (let i = 0; i < lines.length; i += 1000) {
    const { count } = await tx.bankStatementLine.createMany({
      skipDuplicates: true,
      data: lines.slice(i, i + 1000).map(({ date, amount, ...line }) => ({
        ...line,
        id: uuidv7(),
        tenantId,
        statementId: statement.id,
        accountId: input.accountId,
        lineDate: toDate(date),
        amount: amount.toString(),
      })),
    });
    added += count;
  }
  return { added, alreadyThere: lines.length - added, matched: await matchObvious(ctx, input.accountId) };
}

/** Matches lines where only one entry on each side has the amount within a few days. */
async function matchObvious({ tx, tenantId, actor }: Ctx, accountId: string): Promise<number> {
  return tx.$executeRaw`
    WITH pairs AS (
      SELECT s.id AS statement_id, b.id AS book_id,
        count(*) OVER (PARTITION BY s.id) AS books, count(*) OVER (PARTITION BY b.id) AS statements
      FROM bank_statement_line s
      JOIN (SELECT l.id, l.debit - l.credit AS amount, j.posting_date FROM journal_line l
        JOIN journal j ON j.tenant_id = l.tenant_id AND j.id = l.journal_id
        WHERE l.tenant_id = ${tenantId}::uuid AND l.account_id = ${accountId}::uuid
          AND j.kind = 'normal' AND j.reverses_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM journal r WHERE r.tenant_id = j.tenant_id AND r.reverses_id = j.id)
          AND NOT EXISTS (SELECT 1 FROM bank_match m WHERE m.tenant_id = l.tenant_id AND m.journal_line_id = l.id)
      ) b ON b.amount = s.amount AND abs(b.posting_date - s.line_date) <= ${NEAR_DAYS}::int
      WHERE s.tenant_id = ${tenantId}::uuid AND s.account_id = ${accountId}::uuid
        AND NOT EXISTS (SELECT 1 FROM bank_match m WHERE m.tenant_id = s.tenant_id AND m.statement_line_id = s.id)
    )
    INSERT INTO bank_match (id, tenant_id, statement_line_id, journal_line_id, created_by)
    SELECT gen_random_uuid(), ${tenantId}::uuid, statement_id, book_id, ${actor.userId}::uuid
    FROM pairs WHERE books = 1 AND statements = 1`;
}

export async function matchLines(ctx: Ctx, input: { statementLineId: string; journalLineIds: string[] }) {
  const { tx, tenantId, actor } = ctx;
  const line = await tx.bankStatementLine.findFirst({ where: { tenantId, id: input.statementLineId } });
  if (!line) throw notFound();
  await lockBank(ctx, line.accountId);
  const ids = [...new Set(input.journalLineIds)];
  const books = await tx.journalLine.findMany({ where: { tenantId, id: { in: ids }, accountId: line.accountId } });
  if (books.length !== ids.length) throw notFound();
  const taken = await tx.bankMatch.count({
    where: { tenantId, OR: [{ statementLineId: line.id }, { journalLineId: { in: ids } }] },
  });
  if (taken > 0) throw new AppError('conflict', 'One of these is already matched');
  const total = Money.sum(books.map((book) => Money.of(book.debit).minus(Money.of(book.credit))));
  if (!total.equals(Money.of(line.amount))) throw new AppError('match_differs', 'The amounts are not equal');
  await tx.bankMatch.createMany({
    data: ids.map((journalLineId) => ({
      tenantId,
      statementLineId: line.id,
      journalLineId,
      createdBy: actor.userId,
    })),
  });
}

export async function unmatchLine({ tx, tenantId }: Ctx, statementLineId: string) {
  const { count } = await tx.bankMatch.deleteMany({ where: { tenantId, statementLineId } });
  if (count === 0) throw notFound();
}

export async function reconciliation(ctx: Ctx, accountId: string): Promise<Reconciliation> {
  const { tx, tenantId } = ctx;
  const account = await tx.account.findFirst({ where: { tenantId, id: accountId, moneyKind: 'bank' } });
  if (!account) throw notFound();
  type Entry = Reconciliation['bookLines'][number];
  const [totals] = await tx.$queryRaw<{ balance: string; last: string | null }[]>`
    SELECT (SELECT coalesce(sum(debit - credit), 0)::numeric(18,2)::text FROM journal_line
        WHERE tenant_id = ${tenantId}::uuid AND account_id = ${accountId}::uuid) AS balance,
      (SELECT max(line_date)::text FROM bank_statement_line
        WHERE tenant_id = ${tenantId}::uuid AND account_id = ${accountId}::uuid) AS last`;
  // Opening balances were seen by the bank long ago, and cancelled entries never reached it.
  const books = await tx.$queryRaw<(Entry & { total: string })[]>`
    SELECT l.id, j.posting_date::text AS date, (l.debit - l.credit)::text AS amount,
      coalesce(p.name, j.narration, o.name, '') AS text, coalesce(l.memo, n.formatted) AS reference,
      sum(l.debit - l.credit) OVER ()::text AS total
    FROM journal_line l
    JOIN journal j ON j.tenant_id = l.tenant_id AND j.id = l.journal_id
    LEFT JOIN money_voucher v ON v.tenant_id = j.tenant_id AND v.id = j.source_id
    LEFT JOIN party p ON p.tenant_id = v.tenant_id AND p.id = v.party_id
    LEFT JOIN account o ON o.tenant_id = v.tenant_id AND o.id = v.other_account_id
    LEFT JOIN document_number n ON n.tenant_id = j.tenant_id AND n.document_id = j.source_id
    WHERE l.tenant_id = ${tenantId}::uuid AND l.account_id = ${accountId}::uuid
      AND j.kind = 'normal' AND j.reverses_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM journal r WHERE r.tenant_id = j.tenant_id AND r.reverses_id = j.id)
      AND NOT EXISTS (SELECT 1 FROM bank_match m WHERE m.tenant_id = l.tenant_id AND m.journal_line_id = l.id)
    ORDER BY j.posting_date, j.id LIMIT ${SHOWN}`;
  const lines = await tx.bankStatementLine.findMany({
    where: { tenantId, accountId, bankMatch_statementLine: { none: {} } },
    orderBy: [{ lineDate: 'asc' }, { id: 'asc' }],
    take: SHOWN,
  });
  const matched = await tx.bankStatementLine.findMany({
    where: { tenantId, accountId, bankMatch_statementLine: { some: {} } },
    include: { bankMatch_statementLine: true },
    orderBy: [{ lineDate: 'desc' }, { id: 'desc' }],
    take: 50,
  });
  const entry = (line: (typeof lines)[number]): Entry => ({
    id: line.id,
    date: line.lineDate.toISOString().slice(0, 10),
    text: line.description,
    reference: line.reference,
    amount: line.amount.toFixed(2),
  });
  const balance = Money.of(totals?.balance ?? '0');
  return {
    bookBalance: balance.toString(),
    expectedBankBalance: balance.minus(Money.of(books[0]?.total ?? '0')).toString(),
    lastStatementDate: totals?.last ?? null,
    statementLines: lines.map(entry),
    bookLines: books,
    matched: matched.map((line) => ({
      statement: entry(line),
      bookIds: line.bankMatch_statementLine.map((match) => match.journalLineId),
    })),
  };
}
