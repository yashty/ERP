import {
  type allocateAdvanceSchema,
  Money,
  type OpenItem,
  type OpenItemSide,
  type setOffSchema,
  type Voucher,
  type VoucherInput,
  type VoucherKind,
  type writeOffSchema,
} from '@erp/shared';
import { v7 as uuidv7 } from 'uuid';
import type { z } from 'zod';
import { defineCommand } from '../../kernel/approvals.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { issueNumber } from '../../kernel/numbering.ts';
import { matchLines } from './bank.ts';
import { readCheque, useCheque } from './cheques.ts';
import type { PaperReader } from '../../kernel/share-links.ts';
import { type Ctx, invalid, need, toDate } from '../../kernel/context.ts';
import { ensureAccounts } from './accounts.ts';
import { outstanding, type Outstanding, type PostLine, postJournal, ROLE_OF_SIDE } from './ledger.ts';

const PAGE = 50;
const RIGHT = { receipt: 'receipts.post', payment: 'payments.post', contra: 'payments.post' } as const;
/** What a receipt or payment may settle. The second is money given back. */
const SIDES: Record<'receipt' | 'payment', readonly OpenItemSide[]> = {
  receipt: ['receivable', 'supplier_advance'],
  payment: ['payable', 'customer_advance'],
};
const ASSET_SIDES: readonly OpenItemSide[] = ['receivable', 'supplier_advance'];

type Settlements = VoucherInput['settlements'];

/** Checks the chosen bills against the party and date, and returns them with the amounts. */
async function readSettlements(
  ctx: Ctx,
  chosen: Settlements,
  expected: { partyId: string; sides: readonly OpenItemSide[]; date: string },
): Promise<{ item: Outstanding; amount: Money }[]> {
  const items = new Map((await outstanding(ctx, { ids: chosen.map((s) => s.openItemId) })).map((i) => [i.id, i]));
  return chosen.map((settlement, index) => {
    const item = items.get(settlement.openItemId);
    const amount = Money.of(settlement.amount);
    if (!item || item.partyId !== expected.partyId || !expected.sides.includes(item.side)) {
      throw invalid(`settlements.${index}.openItemId`, 'Choose a bill of this party');
    }
    if (item.date > expected.date) throw invalid('date', 'Before the date of a chosen bill');
    if (amount.compare(item.outstanding) > 0) throw invalid(`settlements.${index}.amount`, 'More than is due');
    return { item, amount };
  });
}

/** The line that clears an open item from its control account. */
function clearing({ item, amount }: { item: Outstanding; amount: Money }): PostLine {
  return {
    account: ROLE_OF_SIDE[item.side],
    partyId: item.partyId,
    [ASSET_SIDES.includes(item.side) ? 'credit' : 'debit']: amount,
    memo: item.reference,
  };
}

async function post(input: VoucherInput, ctx: Ctx): Promise<{ id: string; number: string }> {
  const { tx, tenantId, actor } = ctx;
  const { kind, date } = input;
  const amount = Money.of(input.amount);
  const discount = Money.of(input.discount);
  const tds = Money.of(input.tds);
  const incoming = kind === 'receipt';
  await readCheque(ctx, input);

  const money = await tx.account.findFirst({ where: { tenantId, id: input.moneyAccountId, isActive: true } });
  if (!money?.moneyKind) throw invalid('moneyAccountId', 'Choose a cash or bank account');

  const lines: PostLine[] = [
    { account: { id: money.id }, [incoming ? 'debit' : 'credit']: amount, memo: input.reference },
  ];
  const settled: { item: Outstanding; amount: Money }[] = [];
  let advance = Money.ZERO;
  if (input.accountId) {
    const other = await tx.account.findFirst({ where: { tenantId, id: input.accountId, isActive: true } });
    // Moving money between own accounts is a contra, so it does not look like income or expense.
    if (!other || other.isControl || (other.moneyKind !== null) !== (kind === 'contra')) {
      throw invalid('accountId', 'Choose another account');
    }
    lines.push({ account: { id: other.id }, [incoming ? 'credit' : 'debit']: amount });
  } else if (kind !== 'contra' && input.partyId) {
    const party = await tx.party.findFirst({ where: { tenantId, id: input.partyId } });
    if (!party) throw invalid('partyId', 'Choose a customer or supplier');
    settled.push(
      ...(await readSettlements(ctx, input.settlements, { partyId: party.id, sides: SIDES[kind], date })),
    );
    const billed = Money.sum(settled.filter((s) => s.item.side === SIDES[kind][0]).map((s) => s.amount));
    if (discount.plus(tds).compare(billed) > 0) throw invalid('discount', 'More than the bills chosen');
    advance = amount.plus(discount).plus(tds).minus(Money.sum(settled.map((s) => s.amount)));
    if (advance.compare(Money.ZERO) < 0) throw invalid('settlements', 'More than the amount');
    if (!advance.isZero() && !(incoming ? party.isCustomer : party.isSupplier)) {
      throw invalid('partyId', 'Choose what this money is for');
    }
    lines.push(
      { account: incoming ? 'discount_allowed' : 'discount_received', [incoming ? 'debit' : 'credit']: discount },
      { account: 'tds_receivable', debit: tds },
      ...settled.map(clearing),
      {
        account: incoming ? 'customer_advances' : 'supplier_advances',
        partyId: party.id,
        [incoming ? 'credit' : 'debit']: advance,
      },
    );
  }

  const id = uuidv7();
  await tx.moneyVoucher.create({
    data: {
      id,
      tenantId,
      kind,
      voucherDate: toDate(date),
      moneyAccountId: money.id,
      otherAccountId: input.accountId,
      partyId: input.partyId,
      mode: input.mode,
      reference: input.reference,
      amount: amount.toString(),
      discount: discount.toString(),
      tds: tds.toString(),
      narration: input.narration,
      createdBy: actor.userId,
    },
  });
  const journalId = await postJournal(ctx, {
    date,
    source: { type: kind, id },
    narration: input.narration,
    lines,
    openItems: input.partyId
      ? [
          {
            partyId: input.partyId,
            side: incoming ? 'customer_advance' : 'supplier_advance',
            reference: null,
            date,
            dueDate: date,
            amount: advance,
          },
        ]
      : [],
    settlements: settled.map(({ item, amount: part }) => ({ openItemId: item.id, amount: part })),
  });
  await useCheque(ctx, input.chequeId, id);
  if (input.statementLineId) {
    const line = await tx.journalLine.findFirstOrThrow({ where: { tenantId, journalId, accountId: money.id } });
    await matchLines(ctx, { statementLineId: input.statementLineId, journalLineIds: [line.id] });
  }
  const { formatted } = await issueNumber(tx, tenantId, { type: kind, id, date });
  return { id, number: formatted };
}

const voucherCommand = (kind: VoucherKind) =>
  defineCommand<VoucherInput>({
    type: kind,
    postPermission: () => RIGHT[kind],
    approvePermission: () => 'payments.approve',
    triggers: (input) =>
      Promise.resolve(kind === 'payment' ? [{ trigger: 'payment_amount' as const, amount: input.amount }] : []),
    summary: async (input, { tx, tenantId }) => {
      const party = input.partyId ? await tx.party.findFirst({ where: { tenantId, id: input.partyId } }) : null;
      const account = input.accountId ? await tx.account.findFirst({ where: { tenantId, id: input.accountId } }) : null;
      return {
        amount: input.amount,
        date: input.date,
        name: party?.name ?? account?.name ?? null,
        text: input.narration ?? input.reference,
      };
    },
    post,
  });
export const voucherCommands = {
  receipt: voucherCommand('receipt'),
  payment: voucherCommand('payment'),
  contra: voucherCommand('contra'),
};

export async function listVouchers(
  ctx: PaperReader,
  query: { kind: VoucherKind; q: string; after?: string | undefined; id?: string },
): Promise<{ items: Voucher[]; nextAfter: string | null }> {
  if (!ctx.permissions.has(query.kind === 'receipt' ? 'receipts.view' : 'payments.view')) throw new AppError('forbidden', 'Your role does not allow this');
  const id = query.id ?? null;
  const skip = Number(query.after ?? 0);
  const like = `%${query.q.replaceAll(/[\\%_]/g, String.raw`\$&`)}%`;
  const items = await ctx.tx.$queryRaw<Voucher[]>`
    SELECT v.id, j.id AS "journalId", v.kind, n.formatted AS number, v.voucher_date::text AS date,
      m.name AS "moneyAccount", coalesce(p.name, o.name) AS name, v.party_id AS "partyId", p.phone, v.mode, v.reference,
      v.amount::text, v.discount::text, v.tds::text, v.narration,
      EXISTS (SELECT 1 FROM journal r WHERE r.tenant_id = v.tenant_id AND r.reverses_id = j.id) AS cancelled,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('reference', coalesce(i.reference, bn.formatted),
          'amount', s.amount::text) ORDER BY i.due_date), '[]')
        FROM settlement s
        JOIN open_item i ON i.tenant_id = s.tenant_id AND i.id = s.open_item_id
        JOIN journal ij ON ij.tenant_id = i.tenant_id AND ij.id = i.journal_id
        LEFT JOIN document_number bn ON bn.tenant_id = ij.tenant_id AND bn.document_id = ij.source_id
        WHERE s.tenant_id = v.tenant_id AND s.journal_id = j.id) AS settled
    FROM money_voucher v
    JOIN journal j ON j.tenant_id = v.tenant_id AND j.source_type = v.kind AND j.source_id = v.id
      AND j.reverses_id IS NULL
    JOIN account m ON m.tenant_id = v.tenant_id AND m.id = v.money_account_id
    LEFT JOIN account o ON o.tenant_id = v.tenant_id AND o.id = v.other_account_id
    LEFT JOIN party p ON p.tenant_id = v.tenant_id AND p.id = v.party_id
    LEFT JOIN document_number n ON n.tenant_id = v.tenant_id AND n.document_id = v.id
    WHERE v.tenant_id = ${ctx.tenantId}::uuid AND v.kind = ${query.kind} AND (${id}::uuid IS NULL OR v.id = ${id}::uuid)
      AND (${query.q} = '' OR coalesce(p.name, o.name) ILIKE ${like} OR n.formatted ILIKE ${like}
        OR v.reference ILIKE ${like})
    ORDER BY v.voucher_date DESC, v.id DESC LIMIT ${PAGE + 1} OFFSET ${skip}`;
  return { items: items.slice(0, PAGE), nextAfter: items.length > PAGE ? String(skip + PAGE) : null };
}

/** Sets an advance against bills that came later. */
export async function allocateAdvance(ctx: Ctx, input: z.output<typeof allocateAdvanceSchema>) {
  const [advance] = await outstanding(ctx, { ids: [input.advanceId] });
  if (!advance || (advance.side !== 'customer_advance' && advance.side !== 'supplier_advance')) {
    throw invalid('advanceId', 'Choose an advance');
  }
  const customer = advance.side === 'customer_advance';
  need(ctx, customer ? 'receipts.post' : 'payments.post');
  if (input.date < advance.date) throw invalid('date', 'Before the date of the advance');
  const bills = await readSettlements(ctx, input.settlements, {
    partyId: advance.partyId,
    sides: [customer ? 'receivable' : 'payable'],
    date: input.date,
  });
  const total = Money.sum(bills.map((bill) => bill.amount));
  if (total.compare(advance.outstanding) > 0) throw invalid('settlements', 'More than the advance');
  const id = uuidv7();
  await postJournal(ctx, {
    date: input.date,
    source: { type: 'allocation', id },
    narration: null,
    lines: [clearing({ item: advance, amount: total }), ...bills.map(clearing)],
    settlements: [
      { openItemId: advance.id, amount: total },
      ...bills.map(({ item, amount }) => ({ openItemId: item.id, amount })),
    ],
  });
  await issueNumber(ctx.tx, ctx.tenantId, { type: 'journal', id, date: input.date });
}

type WriteOff = z.output<typeof writeOffSchema>;
const totalOf = (input: WriteOff) => Money.sum(input.settlements.map((s) => Money.of(s.amount))).toString();

const LIABILITY_SIDES: readonly OpenItemSide[] = ['payable', 'customer_advance'];

const partyName = async ({ tx, tenantId }: Ctx, id: string) => (await tx.party.findFirst({ where: { tenantId, id } }))?.name ?? null;

/**
 * Dues that nobody will pay. What a party owes us becomes an expense; what we owe them becomes income.
 * One entry goes one way, so that a loss never hides behind a gain.
 */
export const writeOffCommand = defineCommand<WriteOff>({
  type: 'write_off',
  postPermission: () => 'journals.post',
  approvePermission: () => 'journals.approve',
  triggers: (input) => Promise.resolve([{ trigger: 'journal_amount' as const, amount: totalOf(input) }]),
  summary: async (input, ctx) => ({ amount: totalOf(input), date: input.date, name: await partyName(ctx, input.partyId), text: input.reason }),
  post: async (input, ctx) => {
    const { partyId, date } = input;
    const items = await readSettlements(ctx, input.settlements, { partyId, sides: [...ASSET_SIDES, ...LIABILITY_SIDES], date });
    const loss = items.every(({ item }) => ASSET_SIDES.includes(item.side));
    if (!loss && items.some(({ item }) => ASSET_SIDES.includes(item.side))) {
      throw invalid('settlements', 'Write off what they owe and what you owe in two entries');
    }
    const total = Money.of(totalOf(input));
    if (!loss) await ensureAccounts(ctx, [{ role: 'dues_written_back', name: 'Old dues written back', category: 'other_income' }]);
    const id = uuidv7();
    await postJournal(ctx, {
      date,
      source: { type: 'write_off', id },
      narration: input.reason,
      lines: [loss ? { account: 'bad_debts', debit: total } : { account: 'dues_written_back', credit: total }, ...items.map(clearing)],
      settlements: items.map(({ item, amount }) => ({ openItemId: item.id, amount })),
    });
    const { formatted } = await issueNumber(ctx.tx, ctx.tenantId, { type: 'journal', id, date });
    return { id, number: formatted };
  },
});

type SetOff = z.output<typeof setOffSchema>;
const sumOfSide = (side: SetOff['weOwe']) => Money.sum(side.map((s) => Money.of(s.amount))).toString();

/** A party that buys from us and sells to us: one due clears the other, and no money moves. */
export const setOffCommand = defineCommand<SetOff>({
  type: 'set_off',
  postPermission: () => 'journals.post',
  approvePermission: () => 'journals.approve',
  triggers: (input) => Promise.resolve([{ trigger: 'journal_amount' as const, amount: sumOfSide(input.weOwe) }]),
  summary: async (input, ctx) => ({ amount: sumOfSide(input.weOwe), date: input.date, name: await partyName(ctx, input.partyId), text: input.reason }),
  post: async (input, ctx) => {
    const { partyId, date } = input;
    const items = [
      ...(await readSettlements(ctx, input.theyOwe, { partyId, sides: ASSET_SIDES, date })),
      ...(await readSettlements(ctx, input.weOwe, { partyId, sides: LIABILITY_SIDES, date })),
    ];
    const id = uuidv7();
    await postJournal(ctx, {
      date,
      source: { type: 'set_off', id },
      narration: input.reason,
      lines: items.map(clearing),
      settlements: items.map(({ item, amount }) => ({ openItemId: item.id, amount })),
    });
    const { formatted } = await issueNumber(ctx.tx, ctx.tenantId, { type: 'journal', id, date });
    return { id, number: formatted };
  },
});

/** Unpaid bills and unused advances, oldest due first. */
export async function listOpenItems(ctx: Ctx, partyId: string): Promise<OpenItem[]> {
  const party = await ctx.tx.party.findFirst({ where: { tenantId: ctx.tenantId, id: partyId } });
  if (!party) throw notFound();
  if (!(party.isCustomer && ctx.permissions.has('receipts.view'))) need(ctx, 'payments.view');
  return (await outstanding(ctx, { partyId })).map((item) => ({
    ...item,
    amount: item.amount.toString(),
    outstanding: item.outstanding.toString(),
  }));
}
