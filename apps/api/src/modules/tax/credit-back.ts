import { type CreditBack, GST_PARTS, type GstAmounts, Money, todayInIndia } from '@erp/shared';
import { v7 as uuidv7 } from 'uuid';
import { addDays, type Ctx, invalid, toDate } from '../../kernel/context.ts';
import { sql } from '../../kernel/documents.ts';
import { AppError } from '../../kernel/errors.ts';
import { issueNumber } from '../../kernel/numbering.ts';
import { ensureAccounts, type PostLine, postJournal } from '../accounting/index.ts';
import { rulesOn } from './rules.ts';

/**
 * Rule 37: credit on a bill that is not paid within 180 days of its date is given back for the unpaid share,
 * and taken again as the bill is paid. Not for reverse charge. What should be given back today is compared
 * with what has been, and the difference is what there is to do. So a later payment, or a payment taken
 * back, simply shows up again. Interest is not worked out. See docs/adr/0037-beside-the-main-path.md.
 */

interface Row extends GstAmounts {
  id: string;
  registration: string | null;
  party: string;
  number: string;
  billDate: string;
  payable: string;
  due: string;
  held: GstAmounts;
}

async function rows({ tx, tenantId }: Ctx, id: string | null = null): Promise<Row[]> {
  return tx.$queryRaw<Row[]>`
    SELECT d.id, d.gst_registration_id AS registration, p.name AS party, b.supplier_number AS number, b.bill_date::text AS "billDate",
      o.amount::text AS payable,
      (o.amount - coalesce((SELECT sum(s.amount) FROM settlement s WHERE s.tenant_id = o.tenant_id AND s.open_item_id = o.id), 0))::text AS due,
      d.cgst::text, d.sgst::text, d.igst::text, d.cess::text,
      jsonb_build_object('cgst', h.cgst::text, 'sgst', h.sgst::text, 'igst', h.igst::text, 'cess', h.cess::text) AS held
    FROM input_document d
    JOIN supplier_bill b ON b.tenant_id = d.tenant_id AND b.id = d.source_id
    JOIN party p ON p.tenant_id = b.tenant_id AND p.id = b.party_id
    JOIN journal j ON j.tenant_id = b.tenant_id AND j.source_type = 'supplier_bill' AND j.source_id = b.id AND j.reverses_id IS NULL
    JOIN open_item o ON o.tenant_id = j.tenant_id AND o.journal_id = j.id AND o.side = 'payable'
    CROSS JOIN LATERAL (SELECT coalesce(sum(cgst), 0)::numeric(18,2) AS cgst, coalesce(sum(sgst), 0)::numeric(18,2) AS sgst,
      coalesce(sum(igst), 0)::numeric(18,2) AS igst, coalesce(sum(cess), 0)::numeric(18,2) AS cess
      FROM itc_reversal r WHERE r.tenant_id = d.tenant_id AND r.input_document_id = d.id) h
    WHERE d.tenant_id = ${tenantId}::uuid AND d.source_type = 'supplier_bill' AND d.journal_id IS NOT NULL
      AND NOT d.reverse_charge AND NOT b.is_cancelled AND ${id === null ? sql`TRUE` : sql`d.id = ${id}::uuid`}
    ORDER BY b.bill_date, d.id`;
}

/** What to give back (above zero) or claim again (below), by part of the tax. */
function change(row: Row, afterDays: number, today: string): GstAmounts {
  const late = addDays(row.billDate, afterDays) < today;
  const unpaid = late && !Money.of(row.payable).isZero() ? Number(row.due) / Number(row.payable) : 0;
  return Object.fromEntries(
    GST_PARTS.map((part) => {
      // In paise, so that no paisa is lost when the whole bill is unpaid.
      const wanted = Money.of((Math.round(Math.round(Number(row[part]) * 100) * unpaid) / 100).toFixed(2));
      return [part, wanted.minus(Money.of(row.held[part])).toString()];
    }),
  ) as GstAmounts;
}

const isNothing = (tax: GstAmounts) => GST_PARTS.every((part) => Money.of(tax[part]).isZero());

export async function creditBack(ctx: Ctx): Promise<CreditBack> {
  const today = todayInIndia();
  const rule = (await rulesOn(ctx, today))?.creditBack;
  if (!rule) return { confirmed: false, rows: [] };
  return {
    confirmed: true,
    rows: (await rows(ctx)).flatMap((row) => {
      const tax = change(row, rule.afterDays, today);
      return isNothing(tax) ? [] : [{ documentId: row.id, party: row.party, supplierNumber: row.number, billDate: row.billDate, unpaid: row.due, ...tax }];
    }),
  };
}

export async function postCreditBack(ctx: Ctx, input: { documentId: string; date: string }): Promise<{ id: string; number: string }> {
  const { tx, tenantId, actor } = ctx;
  const today = todayInIndia();
  if (input.date > today) throw new AppError('date_in_future', 'This date is in the future');
  const rule = (await rulesOn(ctx, today))?.creditBack;
  if (!rule) throw new AppError('gst_rules_missing', 'No confirmed GST rules say when credit goes back');
  // Two people must not give the same credit back twice.
  await tx.$queryRaw`SELECT 1 FROM input_document WHERE tenant_id = ${tenantId}::uuid AND id = ${input.documentId}::uuid FOR UPDATE`;
  const [row] = await rows(ctx, input.documentId);
  if (!row) throw invalid('documentId', 'No credit was taken on this');
  const tax = change(row, rule.afterDays, today);
  if (isNothing(tax)) throw new AppError('nothing_to_post', 'Nothing to give back or claim again');
  await ensureAccounts(ctx, [{ role: 'gst_credit_back', name: 'GST credit given back', category: 'current_asset' }]);
  const id = uuidv7();
  const journalId = await postJournal(ctx, {
    date: input.date,
    source: { type: 'gst_credit_back', id },
    narration: `${row.party}, ${row.number}`,
    gstRegistrationId: row.registration,
    lines: GST_PARTS.flatMap((part): PostLine[] => {
      const amount = Money.of(tax[part]);
      return [
        { account: 'gst_credit_back', debit: amount },
        { account: `input_${part}`, credit: amount },
      ];
    }),
  });
  await tx.itcReversal.create({
    data: { id, tenantId, inputDocumentId: row.id, gstRegistrationId: row.registration, entryDate: toDate(input.date), ...tax, journalId, createdBy: actor.userId },
  });
  const { formatted } = await issueNumber(tx, tenantId, { type: 'journal', id: journalId, date: input.date });
  return { id, number: formatted };
}
