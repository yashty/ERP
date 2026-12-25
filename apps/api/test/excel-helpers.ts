import type { ImportKind } from '@erp/shared';
import ExcelJS from 'exceljs';
import type { IncomingMessage } from 'node:http';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppError } from '../src/kernel/errors.ts';
import { readSheet, type Sheet, XLSX } from '../src/modules/masters/excel.ts';
import type { Person } from './helpers.ts';

export async function makeExcel(rows: ExcelJS.CellValue[][]): Promise<Buffer> {
  const book = new ExcelJS.Workbook();
  book.addWorksheet('Sheet1').addRows(rows);
  return Buffer.from(await book.xlsx.writeBuffer());
}

export function upload(who: Person, companyId: string, kind: ImportKind, file: Buffer, key: string = randomUUID(), path = `imports?kind=${kind}&fileName=list.xlsx`, type = XLSX) {
  return who
    .send('post', `/companies/${companyId}/${path}`, undefined, key)
    .set('Content-Type', type)
    .send(file);
}

/** Tells supertest to keep a downloaded file as it is. */
export function asBuffer(res: unknown, done: (error: Error | null, body: Buffer) => void): void {
  const chunks: Buffer[] = [];
  const stream = res as IncomingMessage;
  stream.on('data', (chunk: Buffer) => chunks.push(chunk));
  stream.on('end', () => done(null, Buffer.concat(chunks)));
}

export async function readSheetOrEmpty(file: Buffer): Promise<Sheet> {
  try {
    return await readSheet(file);
  } catch (error) {
    if (error instanceof AppError && error.code === 'file_empty') return { headers: [], rows: [] };
    throw error;
  }
}

/** Names of the files in a zip. */
export function zipNames(data: Buffer): string[] {
  const file = join(mkdtempSync(join(tmpdir(), 'erp-')), 'test.zip');
  writeFileSync(file, data);
  return execFileSync('unzip', ['-Z1', file]).toString('utf8').split('\n').filter(Boolean);
}

/** Opens a zip with another program than ours, which also checks that the file is sound. */
export function unzipAll(data: Buffer, ...names: string[]): string {
  const file = join(mkdtempSync(join(tmpdir(), 'erp-')), 'test.zip');
  writeFileSync(file, data);
  return execFileSync('unzip', ['-p', file, ...names], { maxBuffer: 1e8 }).toString('utf8');
}
