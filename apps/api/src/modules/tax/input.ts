import {
  type acceptInputSchema,
  GST_PARTS,
  type InputMatch,
  isGstin,
  Money,
} from '@erp/shared';
import { v7 as uuidv7 } from 'uuid';
import type { z } from 'zod';
import { type Ctx, invalid, toDate } from '../../kernel/context.ts';
import { PAGE, pageOf } from '../../kernel/documents.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { issueNumber } from '../../kernel/numbering.ts';
import { type PostLine, postJournal, reverseJournal } from '../accounting/index.ts';
import { chosenRegistration, readAmount, readDate, registerImport } from '../masters/index.ts';

/** Compares purchases with the suppliers' data from the GST portal, uploaded as Excel. */

registerImport('gstr2b', {
  manage: 'gst.manage',
  reader: async (tx, tenantId, _permissions, sources) => {
    const gstins = sources.map(({ values }) => (values.supplierGstin ?? '').trim().toUpperCase());
    const old = await tx.gstr2bLine.findMany({ where: { tenantId, supplierGstin: { in: gstins } } });
    const keyOf = (gstin: string, kind: string, number: string, date: string) => [gstin, kind, number.toUpperCase(), date].join('|');
    // Each month's file is uploaded once, and files may overlap.
    const used = new Set(
      old.map((l) => keyOf(l.supplierGstin, l.documentKind, l.documentNumber, l.documentDate.toISOString().slice(0, 10))),
    );
    return (row) => {
      const amount = (text: string) => {
        const value = readAmount(text);
        return /^\d{1,13}(\.\d{1,2})?$/.test(value) ? Money.of(value).toString() : undefined;
      };
      const supplierGstin = row.read('supplierGstin', (text) => (isGstin(text.toUpperCase()) ? text.toUpperCase() : undefined), '');
      const documentNumber = row.text('billNumber');
      const documentDate = row.read('billDate', readDate, '');
      const documentKind = row.read<'invoice' | 'credit_note'>(
        'documentKind',
        (text) => (/credit|^cn$|^c$/i.test(text) ? 'credit_note' : 'invoice'),
        'invoice',
      );
      if (documentNumber.length > 50) row.add('billNumber', 'invalid');
      const input = {
        supplierGstin,
        supplierName: row.text('supplierName').slice(0, 200) || null,
        documentKind,
        documentNumber,
        documentDate,
        taxable: row.read('taxable', amount, '0.00'),
        igst: row.read('igst', amount, '0.00'),
        cgst: row.read('cgst', amount, '0.00'),
        sgst: row.read('sgst', amount, '0.00'),
        cess: row.read('cess', amount, '0.00'),
      };
      const key = keyOf(supplierGstin, documentKind, documentNumber, documentDate);
      if (used.has(key)) row.add('billNumber', 'duplicate');
      used.add(key);
      return { existing: null, write: { kind: 'other', input, existing: null } };
    };
  },
  write: async (tx, tenantId, actor, _permissions, inputs, { gstRegistrationId }) => {
    const rows = inputs as (Record<'supplierGstin' | 'documentKind' | 'documentNumber' | 'documentDate' | 'taxable', string>)[];
    await tx.gstr2bLine.createMany({
      data: rows.map((row) => ({ ...row, documentDate: toDate(row.documentDate), gstRegistrationId, tenantId, createdBy: actor.userId })),
    });
  },
});

type Amounts = NonNullable<InputMatch['ours']>;
interface Row {
  match: InputMatch['match'];
  documentId: string | null;
  sourceType: InputMatch['sourceType'];
  sourceId: string | null;
  lineId: string | null;
  supplier: string;
  gstin: string | null;
  number: string | null;
  date: string;
  ours: Amounts | null;
  portal: Amounts | null;
  reverseCharge: boolean;
  acceptedOn: string | null;
  note: string | null;
}

export async function listMatches(
  { tx, tenantId }: Ctx,
  query: { show: string; gstRegistrationId?: string | undefined; after?: string | undefined },
) {
  const gstin = await chosenRegistration({ tx, tenantId }, query.gstRegistrationId);
  const rows = await tx.$queryRaw<Row[]>`
    WITH d AS (
      SELECT i.*, coalesce(p.name, t.name) AS name, coalesce(i.document_number, n.formatted) AS number,
        CASE WHEN i.source_type IN ('purchase_return', 'supplier_credit') THEN 'credit_note' ELSE 'invoice' END AS kind,
        regexp_replace(upper(coalesce(i.document_number, n.formatted, '')), '[^A-Z0-9]', '', 'g') AS plain
      -- Goods from another GSTIN of the company have no supplier but the company itself.
      FROM input_document i JOIN tenant t ON t.id = i.tenant_id LEFT JOIN party p ON p.tenant_id = i.tenant_id AND p.id = i.party_id
      LEFT JOIN document_number n ON n.tenant_id = i.tenant_id AND n.document_id = i.source_id
      WHERE i.tenant_id = ${tenantId}::uuid AND NOT i.is_cancelled AND i.gst_registration_id IS NOT DISTINCT FROM ${gstin}::uuid),
    -- One portal line for each document. A return has our number, not the supplier's, so its amounts decide.
    pairs AS (
      SELECT DISTINCT ON (g.id) d.id AS document_id, g.id AS line_id
      FROM d JOIN gstr2b_line g ON g.tenant_id = d.tenant_id AND g.supplier_gstin = d.gstin AND g.document_kind = d.kind
        AND g.gst_registration_id IS NOT DISTINCT FROM d.gst_registration_id
        AND CASE d.kind WHEN 'invoice' THEN regexp_replace(upper(g.document_number), '[^A-Z0-9]', '', 'g') = d.plain
          ELSE (g.cgst, g.sgst, g.igst, g.cess) = (d.cgst, d.sgst, d.igst, d.cess) AND g.document_date >= d.document_date - 90 END
      WHERE d.journal_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM input_document u WHERE u.tenant_id = g.tenant_id AND u.line_id = g.id)
      ORDER BY g.id, abs(g.document_date - d.document_date), d.id),
    one AS (SELECT DISTINCT ON (document_id) * FROM pairs ORDER BY document_id, line_id),
    joined AS (
      SELECT d.id AS document_id, d.source_type, d.source_id, g.id AS line_id, d.name AS supplier, d.gstin, d.number,
        d.document_date AS date, d.reverse_charge, d.accepted_on, d.accept_note, d.journal_id,
        jsonb_build_object('taxable', d.taxable::text, 'cgst', d.cgst::text, 'sgst', d.sgst::text, 'igst', d.igst::text, 'cess', d.cess::text) AS ours,
        CASE WHEN g.id IS NOT NULL THEN jsonb_build_object('taxable', g.taxable::text, 'cgst', g.cgst::text, 'sgst', g.sgst::text,
          'igst', g.igst::text, 'cess', g.cess::text) END AS portal,
        (g.cgst, g.sgst, g.igst, g.cess) = (d.cgst, d.sgst, d.igst, d.cess) AS equal
      FROM d LEFT JOIN one ON one.document_id = d.id
      LEFT JOIN gstr2b_line g ON g.tenant_id = d.tenant_id AND g.id = coalesce(d.line_id, one.line_id)
      UNION ALL
      SELECT NULL, NULL, NULL, g.id, coalesce(g.supplier_name, g.supplier_gstin), g.supplier_gstin, g.document_number, g.document_date,
        false, NULL, NULL, NULL, NULL,
        jsonb_build_object('taxable', g.taxable::text, 'cgst', g.cgst::text, 'sgst', g.sgst::text, 'igst', g.igst::text, 'cess', g.cess::text), NULL
      FROM gstr2b_line g WHERE g.tenant_id = ${tenantId}::uuid AND g.gst_registration_id IS NOT DISTINCT FROM ${gstin}::uuid
        AND NOT EXISTS (SELECT 1 FROM one WHERE one.line_id = g.id)
        AND NOT EXISTS (SELECT 1 FROM input_document u WHERE u.tenant_id = g.tenant_id AND u.line_id = g.id)),
    named AS (SELECT *, CASE WHEN journal_id IS NOT NULL THEN 'accepted' WHEN document_id IS NULL THEN 'only_portal'
        WHEN line_id IS NULL THEN 'only_books' WHEN equal THEN 'same' ELSE 'differs' END AS match FROM joined)
    SELECT match, document_id AS "documentId", source_type AS "sourceType", source_id AS "sourceId", line_id AS "lineId", supplier,
      gstin, number, date::text, ours, portal, reverse_charge AS "reverseCharge", accepted_on::text AS "acceptedOn", accept_note AS note
    FROM named WHERE CASE ${query.show} WHEN 'open' THEN match <> 'accepted' ELSE match = ${query.show} END
    ORDER BY date DESC, supplier, coalesce(document_id, line_id) LIMIT ${PAGE + 1} OFFSET ${Number(query.after ?? 0)}`;
  return pageOf(rows, query.after);
}

/** Moves the GST of checked purchases from "waiting" to credit that can be used. */
export async function acceptInput(ctx: Ctx, input: z.output<typeof acceptInputSchema>): Promise<void> {
  const { tx, tenantId } = ctx;
  const lineIds = input.documents.flatMap((d) => d.lineId ?? []);
  if (new Set(lineIds).size !== lineIds.length) throw invalid('documents', 'A line is there twice');
  for (const [index, chosen] of [...input.documents].sort((a, b) => (a.documentId < b.documentId ? -1 : 1)).entries()) {
    await tx.$queryRaw`SELECT 1 FROM input_document WHERE tenant_id = ${tenantId}::uuid AND id = ${chosen.documentId}::uuid FOR UPDATE`;
    const document = await tx.inputDocument.findUnique({ where: { tenantId_id: { tenantId, id: chosen.documentId } } });
    if (!document) throw notFound();
    if (document.isCancelled || document.journalId) throw new AppError('conflict', 'This was already accepted or cancelled');
    const line = chosen.lineId ? await tx.gstr2bLine.findUnique({ where: { tenantId_id: { tenantId, id: chosen.lineId } } }) : null;
    if (chosen.lineId && line?.supplierGstin !== document.gstin) throw invalid(`documents.${index}.lineId`, 'Of another supplier');
    if (line && line.gstRegistrationId !== document.gstRegistrationId) throw invalid(`documents.${index}.lineId`, 'Of another GSTIN of ours');
    const same = line && GST_PARTS.every((part) => line[part].equals(document[part]));
    // The person takes responsibility in words when the portal does not confirm the amount.
    if (!same && !chosen.note) throw invalid(`documents.${index}.note`, 'Say why');
    const back = document.sourceType === 'purchase_return' || document.sourceType === 'supplier_credit';
    const lines = GST_PARTS.flatMap((part): PostLine[] => {
      const amount = Money.of(document[part].toFixed(2));
      const value = back ? amount.negate() : amount;
      return [
        { account: `input_${part}`, debit: value },
        { account: `input_pending_${part}`, credit: value },
      ];
    });
    const journalId = await postJournal(ctx, {
      date: input.date,
      source: { type: 'gst_2b', id: uuidv7() },
      narration: chosen.note,
      gstRegistrationId: document.gstRegistrationId,
      lines,
    });
    await tx.inputDocument.update({
      where: { tenantId_id: { tenantId, id: document.id } },
      data: { journalId, lineId: chosen.lineId, acceptedOn: toDate(input.date), acceptNote: chosen.note },
    });
    await issueNumber(tx, tenantId, { type: 'journal', id: journalId, date: input.date });
  }
}

export async function undoAccept(ctx: Ctx, id: string, { date, reason }: { date: string; reason: string }): Promise<void> {
  const { tx, tenantId } = ctx;
  await tx.$queryRaw`SELECT 1 FROM input_document WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid FOR UPDATE`;
  const document = await tx.inputDocument.findUnique({ where: { tenantId_id: { tenantId, id } } });
  if (!document) throw notFound();
  if (!document.journalId) throw new AppError('already_reversed', 'This is not accepted');
  const [held] = await tx.$queryRaw<{ any: boolean }[]>`
    SELECT coalesce(sum(cgst + sgst + igst + cess), 0) <> 0 AS any FROM itc_reversal
    WHERE tenant_id = ${tenantId}::uuid AND input_document_id = ${id}::uuid`;
  if (held?.any) throw new AppError('has_later_documents', 'Some of this credit was given back');
  await reverseJournal(ctx, document.journalId, { date, narration: reason });
  await tx.inputDocument.update({
    where: { tenantId_id: { tenantId, id } },
    data: { journalId: null, lineId: null, acceptedOn: null, acceptNote: null },
  });
}

