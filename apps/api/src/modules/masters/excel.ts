import { inflateRawSync } from 'node:zlib';
import { MAX_IMPORT_ROWS } from '@erp/shared';
import ExcelJS from 'exceljs';
import { AppError } from '../../kernel/errors.ts';

export const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const MAX_UNPACKED_BYTES = 40 * 1024 * 1024;
const MAX_COLUMNS = 60;
const MAX_CELL_LENGTH = 500;

const notExcel = () => new AppError('file_not_excel', 'This is not an Excel (.xlsx) file');

/**
 * An .xlsx file is a zip. A tiny one can unpack to gigabytes, so we unpack each part with a hard
 * limit before giving the file to the Excel library. Sizes stated inside the file prove nothing.
 */
export function assertUnpacksSafely(file: Buffer, limit = MAX_UNPACKED_BYTES): void {
  const end = file.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  if (end < 0 || end + 22 > file.length) throw notExcel();
  const count = file.readUInt16LE(end + 10);
  let entry = file.readUInt32LE(end + 16);
  let left = limit;
  for (let i = 0; i < count; i++) {
    if (entry + 46 > file.length || file.readUInt32LE(entry) !== 0x02014b50) throw notExcel();
    const method = file.readUInt16LE(entry + 10);
    const packed = file.readUInt32LE(entry + 20);
    const local = file.readUInt32LE(entry + 42);
    if (local + 30 > file.length) throw notExcel();
    const start = local + 30 + file.readUInt16LE(local + 26) + file.readUInt16LE(local + 28);
    if (start + packed > file.length) throw notExcel();
    if (method === 0) left -= packed;
    else if (method === 8) {
      if (left <= 0) throw new AppError('file_too_big', 'This file is too big');
      try {
        left -= inflateRawSync(file.subarray(start, start + packed), { maxOutputLength: left }).length;
      } catch (error) {
        if (error instanceof RangeError) throw new AppError('file_too_big', 'This file is too big');
        throw notExcel();
      }
    } else throw notExcel();
    if (left < 0) throw new AppError('file_too_big', 'This file is too big');
    entry +=
      46 + file.readUInt16LE(entry + 28) + file.readUInt16LE(entry + 30) + file.readUInt16LE(entry + 32);
  }
}

function cellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return '';
  // Excel keeps 15 digits. This turns 0.30000000000000004 back into 0.3.
  if (typeof value === 'number') return String(Number(value.toPrecision(15)));
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'object') {
    if ('richText' in value) return value.richText.map((part) => part.text).join('');
    if ('text' in value) return cellText(value.text);
    if ('result' in value) return cellText(value.result);
    return '';
  }
  return String(value);
}

export interface Sheet {
  headers: string[];
  /** `rowNumber` is the one Excel shows, so people can find the row. */
  rows: { rowNumber: number; cells: string[] }[];
}

/** Reads the first sheet that has data. The first row with two or more filled cells is the header. */
export async function readSheet(
  file: Buffer,
  /** Finds the title row when there may be other text above it, as in bank statements. */
  isHeader?: (cells: string[]) => boolean,
): Promise<Sheet> {
  assertUnpacksSafely(file);
  const book = new ExcelJS.Workbook();
  try {
    await book.xlsx.load(file as unknown as ExcelJS.Buffer);
  } catch {
    throw notExcel();
  }
  for (const sheet of book.worksheets) {
    let headers: string[] | undefined;
    const rows: Sheet['rows'] = [];
    sheet.eachRow((row, rowNumber) => {
      const cells = Array.from({ length: Math.min(row.cellCount, MAX_COLUMNS) }, (_, i) =>
        cellText(row.getCell(i + 1).value)
          .replaceAll('\0', '')
          .trim()
          .slice(0, MAX_CELL_LENGTH),
      );
      const filled = cells.filter(Boolean).length;
      if (!headers) {
        // A list of names alone has one column, so accept that when nothing wider exists.
        if (isHeader) {
          if (isHeader(cells)) headers = cells;
        } else if (filled >= 2 || (filled === 1 && sheet.actualColumnCount === 1)) headers = cells;
      } else if (filled > 0) rows.push({ rowNumber, cells });
    });
    if (rows.length > MAX_IMPORT_ROWS) {
      throw new AppError('file_too_long', `A file can have at most ${MAX_IMPORT_ROWS} rows`);
    }
    if (headers && rows.length > 0) return { headers, rows };
  }
  throw new AppError('file_empty', 'This file has no rows');
}

type Cells = (string | number | null)[];

export const writeSheet = (name: string, headers: string[], rows: Cells[]): Promise<Buffer> =>
  writeSheets([{ name, headers, rows }]);

export async function writeSheets(sheets: { name: string; headers: string[]; rows: Cells[] }[]): Promise<Buffer> {
  const book = new ExcelJS.Workbook();
  for (const { name, headers, rows } of sheets) {
    const sheet = book.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
    sheet.columns = headers.map((header) => ({ header, width: Math.max(12, header.length + 4) }));
    sheet.getRow(1).font = { bold: true };
    // Text stays text, so a name such as "=1+1" is never run as a formula.
    sheet.addRows(rows);
  }
  return Buffer.from(await book.xlsx.writeBuffer());
}
