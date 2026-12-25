import {
  type CalendarDate,
  DATE_ORDERED_TYPES,
  DEFAULT_PREFIXES,
  type DocumentType,
  financialYearOf,
  formatDocumentNumber,
  GSTIN_SERIES,
  MAX_DOCUMENT_NUMBER_LENGTH,
} from '@erp/shared';
import type { Tx } from './db.ts';
import { AppError, notFound } from './errors.ts';

export interface IssuedNumber {
  seriesId: string;
  financialYear: number;
  number: bigint;
  formatted: string;
}

/**
 * Gives a document its number. Call this LAST in a posting transaction: it locks the
 * series until commit, so postings in one series queue here. If the transaction fails,
 * the counter rolls back with it and no gap appears.
 */
export async function issueNumber(
  tx: Tx,
  tenantId: string,
  document: {
    type: DocumentType;
    id: string;
    date: CalendarDate;
    /** Leave out to use the default series. */
    seriesId?: string;
    /** The GSTIN the document is from, when that is not the main one. Its own series comes before the general one. */
    gstRegistrationId?: string | null;
  },
): Promise<IssuedNumber> {
  // FOR SHARE: nobody may change the prefix between this read and our commit.
  const found = await tx.$queryRaw<{ id: string; prefix: string; padWidth: number }[]>`
    SELECT id, prefix, pad_width AS "padWidth" FROM number_series
    WHERE document_type = ${document.type} AND is_active
      AND CASE WHEN ${document.seriesId ?? null}::uuid IS NULL
          THEN is_default AND (gst_registration_id IS NULL OR gst_registration_id = ${document.gstRegistrationId ?? null}::uuid)
          ELSE id = ${document.seriesId ?? null}::uuid END
    ORDER BY gst_registration_id NULLS LAST LIMIT 1
    FOR SHARE`;
  const series = found[0];
  if (!series) throw notFound();

  const financialYear = financialYearOf(document.date);
  // One statement locks the counter, checks the date order and adds one.
  const rows = await tx.$queryRaw<{ last_number: bigint }[]>`
    INSERT INTO number_counter AS c
      (tenant_id, series_id, financial_year, last_number, last_document_date)
    VALUES (${tenantId}::uuid, ${series.id}::uuid, ${financialYear}, 1, ${document.date}::date)
    ON CONFLICT (tenant_id, series_id, financial_year) DO UPDATE
      SET last_number = c.last_number + 1, last_document_date = greatest(c.last_document_date, excluded.last_document_date)
      WHERE c.last_document_date <= excluded.last_document_date OR ${!DATE_ORDERED_TYPES.includes(document.type)}
    RETURNING last_number`;
  const number = rows[0]?.last_number;
  if (number === undefined) {
    throw new AppError('number_date_order', 'A later date has already been used in this series');
  }
  const formatted = formatDocumentNumber(series, financialYear, number);
  if (formatted.length > MAX_DOCUMENT_NUMBER_LENGTH) {
    throw new AppError('number_too_long', 'This series is full. Start a new series.');
  }
  await tx.documentNumber.create({
    data: {
      tenantId,
      seriesId: series.id,
      financialYear,
      number,
      formatted,
      documentType: document.type,
      documentId: document.id,
    },
  });
  return { seriesId: series.id, financialYear, number, formatted };
}

/** Holds the series of the company, and finds prefixes that no other one has. */
async function freePrefixes(tx: Tx, tenantId: string): Promise<(wanted: string) => string> {
  await tx.$queryRaw`SELECT 1 FROM number_series WHERE tenant_id = ${tenantId}::uuid ORDER BY id FOR UPDATE`;
  const used = new Set((await tx.numberSeries.findMany({ where: { tenantId } })).map((series) => series.prefix));
  return (wanted) => {
    const prefix = ['', ...'ABCDEFGHJKLMNPQRSTUVWXYZ'].map((letter) => wanted + letter).find((p) => !used.has(p));
    if (!prefix) throw new AppError('series_prefix_taken', 'Another series already uses this prefix');
    used.add(prefix);
    return prefix;
  };
}

/** Companies older than a kind of document get its series when they need it first. */
export async function ensureSeries(tx: Tx, { tenantId, userId }: { tenantId: string; userId: string }, documentType: DocumentType): Promise<void> {
  const missing = async () => (await tx.numberSeries.count({ where: { tenantId, documentType, gstRegistrationId: null, isDefault: true } })) === 0;
  if (!(await missing())) return;
  const free = await freePrefixes(tx, tenantId);
  // Someone else may have made it while this one waited.
  if (!(await missing())) return;
  await tx.numberSeries.create({ data: { tenantId, documentType, prefix: free(DEFAULT_PREFIXES[documentType]), padWidth: 5, isDefault: true, createdBy: userId } });
}

/**
 * Gives a further GSTIN its own series, because numbers of tax invoices run on for each GSTIN.
 * Older companies also get the general series for invoices between their GSTINs.
 */
export async function startGstinSeries(
  tx: Tx,
  { tenantId, userId, gstRegistrationId, stateCode }: { tenantId: string; userId: string; gstRegistrationId: string; stateCode: string },
): Promise<void> {
  await ensureSeries(tx, { tenantId, userId }, 'transfer_invoice');
  const free = await freePrefixes(tx, tenantId);
  const common = { tenantId, padWidth: 5, isDefault: true, createdBy: userId };
  await tx.numberSeries.createMany({
    data: Object.entries(GSTIN_SERIES).map(([documentType, letter]) => ({
      ...common,
      documentType,
      gstRegistrationId,
      prefix: free(letter + stateCode),
    })),
  });
}
