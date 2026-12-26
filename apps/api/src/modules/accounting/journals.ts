import { type Journal, type JournalInput, Money, type OpeningBalances, type OpeningStatus, sumOf } from '@erp/shared';
import { v7 as uuidv7 } from 'uuid';
import { defineCommand } from '../../kernel/approvals.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { issueNumber } from '../../kernel/numbering.ts';
import { chosenRegistration, stale } from '../masters/index.ts';
import { type Ctx, fromDate, invalid, need, toDate } from '../../kernel/context.ts';
import { accountIds, type PostLine, postJournal, reverseJournal } from './ledger.ts';

const PAGE = 50;

export const journalCommand = defineCommand<JournalInput>({
  type: 'journal',
  postPermission: () => 'journals.post',
  approvePermission: () => 'journals.approve',
  triggers: (input) =>
    Promise.resolve([{ trigger: 'journal_amount' as const, amount: sumOf(input.lines, 'debit').toString() }]),
  summary: (input) =>
    Promise.resolve({ amount: sumOf(input.lines, 'debit').toString(), date: input.date, text: input.narration }),
  post: async (input, ctx) => {
    const { tx, tenantId } = ctx;
    const accounts = await tx.account.findMany({
      where: { tenantId, id: { in: input.lines.map((line) => line.accountId) } },
    });
    const byId = new Map(accounts.map((account) => [account.id, account]));
    for (const [index, line] of input.lines.entries()) {
      const account = byId.get(line.accountId);
      if (!account?.isActive) throw invalid(`lines.${index}.accountId`, 'Choose an account');
      if (account.isControl) throw new AppError('control_account', `${account.name} is kept by the system`);
    }
    const id = uuidv7();
    await postJournal(ctx, {
      date: input.date,
      source: { type: 'journal', id },
      narration: input.narration,
      lines: input.lines.map((line) => ({
        account: { id: line.accountId },
        debit: Money.of(line.debit),
        credit: Money.of(line.credit),
        memo: line.memo,
      })),
    });
    const { formatted } = await issueNumber(tx, tenantId, { type: 'journal', id, date: input.date });
    return { id, number: formatted };
  },
});

interface JournalRow {
  id: string;
  number: string | null;
  date: string;
  source: Journal['source'];
  narration: string | null;
  reverses: string | null;
  reversedBy: string | null;
  createdBy: string;
}

export async function listJournals(
  { tx, tenantId }: Ctx,
  query: { from: string; to: string; after?: string | undefined; id?: string },
): Promise<{ items: Journal[]; nextAfter: string | null }> {
  const skip = Number(query.after ?? 0);
  const id = query.id ?? null;
  const rows = await tx.$queryRaw<JournalRow[]>`
    SELECT j.id, n.formatted AS number, j.posting_date::text AS date, j.source_type AS source, j.narration,
      rn.formatted AS reverses, bn.formatted AS "reversedBy", coalesce(u.name, '') AS "createdBy"
    FROM journal j
    LEFT JOIN document_number n ON n.tenant_id = j.tenant_id
      AND n.document_id = CASE WHEN j.reverses_id IS NULL THEN j.source_id ELSE j.id END
    LEFT JOIN document_number rn ON rn.tenant_id = j.tenant_id AND j.reverses_id IS NOT NULL
      AND rn.document_id = j.source_id
    LEFT JOIN journal b ON b.tenant_id = j.tenant_id AND b.reverses_id = j.id
    LEFT JOIN document_number bn ON bn.tenant_id = j.tenant_id AND bn.document_id = b.id
    LEFT JOIN app_user u ON u.id = j.created_by
    WHERE j.tenant_id = ${tenantId}::uuid AND (${id}::uuid IS NULL OR j.id = ${id}::uuid)
      AND j.posting_date BETWEEN ${query.from}::date AND ${query.to}::date
    ORDER BY j.posting_date DESC, j.id DESC LIMIT ${PAGE + 1} OFFSET ${skip}`;
  const page = rows.slice(0, PAGE);
  const lines = await tx.journalLine.findMany({
    where: { tenantId, journalId: { in: page.map((row) => row.id) } },
    include: { account: true, party: true },
    orderBy: { lineNo: 'asc' },
  });
  return {
    items: page.map((row) => {
      const own = lines.filter((line) => line.journalId === row.id);
      return {
        ...row,
        total: Money.sum(own.map((line) => Money.of(line.debit))).toString(),
        // A long opening import is shown in the ledger, not here.
        lines: own.slice(0, 200).map((line) => ({
          accountId: line.accountId,
          account: line.account.name,
          partyId: line.partyId,
          party: line.party?.name ?? null,
          debit: line.debit.toFixed(2),
          credit: line.credit.toFixed(2),
          memo: line.memo,
        })),
      };
    }),
    nextAfter: rows.length > PAGE ? String(skip + PAGE) : null,
  };
}

export async function getJournal(ctx: Ctx, id: string): Promise<Journal> {
  const { items } = await listJournals(ctx, { from: '1900-01-01', to: '2999-12-31', id });
  if (!items[0]) throw notFound();
  return items[0];
}

/** Cancels a journal, receipt, payment or opening entry. Other documents are cancelled on their own page. */
export async function cancelJournal(ctx: Ctx, id: string, input: { date: string; reason: string }): Promise<Journal> {
  const journal = await ctx.tx.journal.findUnique({ where: { tenantId_id: { tenantId: ctx.tenantId, id } } });
  if (!journal) throw notFound();
  switch (journal.sourceType) {
    case 'receipt':
      need(ctx, 'receipts.post');
      break;
    case 'payment':
    case 'contra':
      need(ctx, 'payments.post', 'payments.approve');
      break;
    case 'journal':
    case 'opening':
    case 'allocation':
    case 'write_off':
    case 'set_off':
      need(ctx, 'journals.post');
      break;
    default:
      throw new AppError('forbidden', 'Cancel this on its own page');
  }
  return getJournal(ctx, await reverseJournal(ctx, id, { date: input.date, narration: input.reason }));
}

// Opening balances --------------------------------------------------------------------

export async function openingStatus(ctx: Ctx): Promise<OpeningStatus> {
  const { tx, tenantId } = ctx;
  const setting = await tx.accountingSetting.findUniqueOrThrow({ where: { tenantId } });
  const difference = (await accountIds(ctx, ['opening_difference'])).get('opening_difference');
  const [sum] = await tx.$queryRaw<{ balance: string }[]>`
    SELECT coalesce(sum(debit - credit), 0)::numeric(18,2)::text AS balance FROM journal_line
    WHERE tenant_id = ${tenantId}::uuid AND account_id = ${difference}::uuid`;
  return {
    booksFrom: fromDate(setting.booksFrom),
    canMoveStart: (await tx.journal.count({ where: { tenantId }, take: 1 })) === 0,
    difference: sum?.balance ?? '0.00',
    rowVersion: setting.rowVersion,
  };
}

export async function moveBooksStart(
  ctx: Ctx,
  input: { booksFrom: string; rowVersion: number },
): Promise<OpeningStatus> {
  const { tx, tenantId } = ctx;
  await tx.$queryRaw`SELECT 1 FROM accounting_period WHERE tenant_id = ${tenantId}::uuid FOR UPDATE`;
  if (!(await openingStatus(ctx)).canMoveStart) throw new AppError('books_started', 'The books have entries');
  const { count } = await tx.accountingSetting.updateMany({
    where: { tenantId, rowVersion: input.rowVersion },
    data: { booksFrom: toDate(input.booksFrom), rowVersion: { increment: 1 } },
  });
  if (count === 0) throw stale();
  return openingStatus(ctx);
}

/** Everything goes against "Opening balance difference", which is zero once all of it is entered. */
export async function postOpening(
  ctx: Ctx,
  input: OpeningBalances,
  narration: string | null = null,
): Promise<OpeningStatus> {
  const { tx, tenantId } = ctx;
  const { booksFrom } = await openingStatus(ctx);
  const [roles, accounts, parties] = [
    await tx.accountRole.findMany({ where: { tenantId } }),
    await tx.account.findMany({ where: { tenantId, id: { in: input.lines.map((line) => line.accountId) } } }),
    await tx.party.findMany({ where: { tenantId, id: { in: input.bills.map((bill) => bill.partyId) } } }),
  ];
  const roleOf = new Map(roles.map((row) => [row.accountId, row.role]));
  const accountById = new Map(accounts.map((account) => [account.id, account]));
  const partyById = new Map(parties.map((party) => [party.id, party]));
  for (const [index, line] of input.lines.entries()) {
    const account = accountById.get(line.accountId);
    const role = roleOf.get(line.accountId);
    if (!account) throw invalid(`lines.${index}.accountId`, 'Choose an account');
    // Dues come in bill by bill and stock item by item, so the records always agree with the ledger.
    if (account.needsParty || role === 'inventory' || role === 'opening_difference' || role === 'staff_advances' || role === 'salaries_payable') {
      throw new AppError('control_account', `${account.name} is kept by the system`);
    }
  }
  for (const [index, bill] of input.bills.entries()) {
    const party = partyById.get(bill.partyId);
    if (!party || !(bill.side === 'receivable' ? party.isCustomer : party.isSupplier)) {
      throw invalid(`bills.${index}.partyId`, 'Choose a customer or supplier');
    }
    if (bill.date >= booksFrom) throw invalid(`bills.${index}.date`, 'Must be before the books start');
  }
  const lines: PostLine[] = [
    ...input.lines.map((line) => ({
      account: { id: line.accountId },
      debit: Money.of(line.debit),
      credit: Money.of(line.credit),
    })),
    ...input.bills.map((bill) => ({
      account: bill.side === 'receivable' ? ('receivables' as const) : ('payables' as const),
      partyId: bill.partyId,
      [bill.side === 'receivable' ? 'debit' : 'credit']: Money.of(bill.amount),
      memo: bill.reference,
    })),
  ];
  const net = Money.sum(lines.map((line) => (line.debit ?? Money.ZERO).minus(line.credit ?? Money.ZERO)));
  const id = uuidv7();
  await postJournal(ctx, {
    date: booksFrom,
    kind: 'opening',
    source: { type: 'opening', id },
    narration,
    gstRegistrationId: await chosenRegistration(ctx, input.gstRegistrationId),
    lines: [...lines, { account: 'opening_difference', credit: net }],
    openItems: input.bills.map((bill) => ({ ...bill, amount: Money.of(bill.amount) })),
  });
  await issueNumber(tx, tenantId, { type: 'journal', id, date: booksFrom });
  return openingStatus(ctx);
}
