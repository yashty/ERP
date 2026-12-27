import type { Tx } from '../../kernel/db.ts';
import { accountNumberOf } from '../accounting/index.ts';
import { Zip } from './zip.ts';

/**
 * Everything the company has stored, one CSV file per table. The list of tables comes from the
 * database, so a table added later is included without anyone remembering it here.
 */

/** Left out, each for a reason. */
export const NOT_EXPORTED: Record<string, string> = {
  idempotency_key: 'plumbing: answers kept for a day in case a request is repeated',
  outbox_event: 'plumbing: background work waiting to be done',
  export_file: 'earlier exports',
  bill_photo: 'photos of supplier bills that are not entered yet, erased after that',
  document_file_content: 'the files themselves, which are in the files folder',
  import_row: 'a working copy of a file that is being imported',
};
/** Left out as well unless the person may see pay. */
export const PAYROLL_TABLES = [
  'payroll_setting', 'employee', 'salary_structure', 'attendance', 'leave_entry', 'staff_advance', 'staff_payment', 'pay_run', 'payroll_extra', 'payslip', 'payslip_line',
];
/** Encrypted for us alone, so given in readable form instead. */
const SECRET = '_encrypted';
const FETCH = 5000;
const ROWS_PER_FILE = 50_000;

/** A cell that starts like a formula is run by Excel, so it gets a quote in front. Numbers stay as they are. */
export function csvCell(value: string | null): string {
  if (value === null) return '';
  const safe = /^[=+\-@\t\r]/.test(value) && !/^-?\d+(\.\d+)?$/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}
const csvLine = (cells: (string | null)[]) => `${cells.map(csvCell).join(',')}\r\n`;

const README = `Full copy of your company's data
================================

One CSV file per kind of record. The first line of each file names its columns.

- Records refer to each other by id. For example, sales_invoice_line.invoice_id is the id in sales_invoice.csv.
- document_number.csv holds the printed number of every document (document_id is the document's id).
- journal.csv and journal_line.csv are the complete ledger.
- audit_event.csv holds every change: who, what, when, before and after.
- Times are in UTC. Amounts are in rupees.
- Text that starts like a formula has a ' in front of it, so that Excel does not run it.
- What staff are paid is in the copy only if the person who asked for it may see that.
- The files kept with documents are in the files folder. document_file.csv says which document each belongs to.
- Large tables are split: name.csv, name-2.csv and so on.
`;

interface Table {
  name: string;
  columns: string[];
}

export async function exportedTables(tx: Tx): Promise<Table[]> {
  const rows = await tx.$queryRaw<Table[]>`
    SELECT c.relname AS name, array_agg(a.attname::text ORDER BY a.attnum) AS columns
    FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND NOT c.relispartition
      AND has_table_privilege(c.oid, 'SELECT')
      AND (c.relname = 'tenant' OR EXISTS (SELECT 1 FROM pg_attribute t WHERE t.attrelid = c.oid AND t.attname = 'tenant_id' AND NOT t.attisdropped))
    GROUP BY c.relname ORDER BY c.relname`;
  return rows
    .filter(({ name }) => !(name in NOT_EXPORTED))
    .map(({ name, columns }) => ({ name, columns: columns.filter((column) => column !== 'tenant_id') }));
}

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

export async function fullExport(tx: Tx, tenantId: string, { withPayroll }: { withPayroll: boolean }): Promise<Buffer> {
  const zip = new Zip();
  zip.add('README.txt', README);
  const people = await tx.$queryRaw<{ id: string; name: string; email: string }[]>`
    SELECT u.id::text, u.name, u.email FROM app_user u
    WHERE u.id IN (SELECT user_id FROM membership WHERE tenant_id = ${tenantId}::uuid) ORDER BY u.name`;
  zip.add('people.csv', [['id', 'name', 'email'], ...people.map((p) => [p.id, p.name, p.email])].map(csvLine).join(''));
  const files = await tx.documentFile.findMany({ where: { tenantId, removedAt: null }, select: { id: true, name: true } });
  for (const file of files) {
    // One at a time, so that only one is in memory.
    const { data } = await tx.documentFileContent.findUniqueOrThrow({ where: { fileId: file.id } });
    zip.add(`files/${file.id}-${file.name}`, Buffer.from(data));
  }
  for (const { name, columns } of await exportedTables(tx)) {
    if (!withPayroll && PAYROLL_TABLES.includes(name)) continue;
    // Names come from the database's own catalogue. Row-level security limits the rows, and so does the filter.
    const own = name === 'tenant' ? 'id' : 'tenant_id';
    await tx.$executeRawUnsafe(
      `DECLARE export_rows NO SCROLL CURSOR FOR SELECT ARRAY[${columns.map((c) => `${quoted(c)}::text`).join(', ')}] AS cells
       FROM ${quoted(name)} WHERE ${own} = $1::uuid`,
      tenantId,
    );
    const secrets = columns.flatMap((column, index) => (column.endsWith(SECRET) ? [index] : []));
    const header = csvLine(columns.map((column) => (column.endsWith(SECRET) ? column.slice(0, -SECRET.length) : column)));
    let lines: string[] = [];
    let part = 0;
    const flush = () => {
      part += 1;
      zip.add(`${name}${part > 1 ? `-${part}` : ''}.csv`, header + lines.join(''));
      lines = [];
    };
    for (;;) {
      const rows = await tx.$queryRawUnsafe<{ cells: (string | null)[] }[]>(`FETCH ${FETCH} FROM export_rows`);
      for (const { cells } of rows) {
        for (const index of secrets) {
          const hidden = cells[index];
          if (hidden) cells[index] = accountNumberOf(tenantId, hidden);
        }
        lines.push(csvLine(cells));
      }
      const last = rows.length < FETCH;
      if (last ? lines.length > 0 || part === 0 : lines.length >= ROWS_PER_FILE) flush();
      if (last) break;
    }
    await tx.$executeRawUnsafe('CLOSE export_rows');
  }
  return zip.finish();
}
