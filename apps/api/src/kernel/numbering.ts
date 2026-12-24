import {
  type CalendarDate,
  DATE_ORDERED_TYPES,
  type DocumentType,
  financialYearOf,
  formatDocumentNumber,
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
  },
): Promise<IssuedNumber> {
  // FOR SHARE: nobody may change the prefix between this read and our commit.
  const found = await tx.$queryRaw<{ id: string; prefix: string; padWidth: number }[]>`
    SELECT id, prefix, pad_width AS "padWidth" FROM number_series
    WHERE document_type = ${document.type} AND is_active
      AND CASE WHEN ${document.seriesId ?? null}::uuid IS NULL THEN is_default
          ELSE id = ${document.seriesId ?? null}::uuid END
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
