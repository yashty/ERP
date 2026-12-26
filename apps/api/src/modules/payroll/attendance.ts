import { type Attendance, type AttendanceUploadResult, daysInMonth, isEmployed, lastDayOf, type Mark, MARKS } from '@erp/shared';
import { type Ctx, fromDate, toDate } from '../../kernel/context.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { readSheet, stale, writeSheet } from '../masters/index.ts';
import { assertOn } from './settings.ts';

const dayOf = (month: string, day: number) => `${month.slice(0, 8)}${String(day).padStart(2, '0')}`;
type Person = Attendance['rows'][number];

export async function getAttendance({ tx, tenantId }: Ctx, month: string): Promise<Attendance> {
  const people = await tx.employee.findMany({
    where: { tenantId, joinedOn: { lte: toDate(lastDayOf(month)) }, OR: [{ leftOn: null }, { leftOn: { gte: toDate(month) } }] },
    include: { attendance_employee: { where: { month: toDate(month) } }, payslip_employee: { where: { month: toDate(month), isCancelled: false } } },
    orderBy: [{ name: 'asc' }, { code: 'asc' }],
  });
  return {
    month,
    rows: people.map((person) => ({
      employeeId: person.id, code: person.code, name: person.name, joinedOn: fromDate(person.joinedOn), leftOn: person.leftOn && fromDate(person.leftOn),
      weeklyOff: person.weeklyOff, marks: person.attendance_employee[0]?.marks ?? '-'.repeat(daysInMonth(month)), fixed: person.payslip_employee.length > 0,
      rowVersion: person.attendance_employee[0]?.rowVersion ?? 0,
    })),
  };
}

/** Days before someone came and after they left stay empty. */
const within = (person: Person, month: string, marks: string) =>
  [...marks].map((mark, index) => (isEmployed(person, dayOf(month, index + 1)) ? mark : '-')).join('');

export async function saveAttendance(ctx: Ctx, month: string, rows: readonly { employeeId: string; marks: string; rowVersion: number }[]): Promise<void> {
  const { tx, tenantId, actor } = ctx;
  await assertOn(ctx);
  const people = new Map((await getAttendance(ctx, month)).rows.map((person) => [person.employeeId, person]));
  // In a fixed order, as sending a pay run takes the same people.
  for (const row of rows.toSorted((a, b) => (a.employeeId < b.employeeId ? -1 : 1))) {
    const person = people.get(row.employeeId);
    if (!person) throw notFound();
    const marks = within(person, month, row.marks);
    if (row.rowVersion === 0) {
      await tx.attendance.create({ data: { tenantId, employeeId: row.employeeId, month: toDate(month), marks, createdBy: actor.userId } });
      continue;
    }
    const { count } = await tx.attendance.updateMany({
      where: { tenantId, employeeId: row.employeeId, month: toDate(month), rowVersion: row.rowVersion },
      data: { marks, rowVersion: { increment: 1 } },
    });
    if (count === 0) throw stale();
  }
}

/** The month as a sheet to fill in, with what is known already. */
export async function attendanceSheet(ctx: Ctx, month: string) {
  const { rows } = await getAttendance(ctx, month);
  const days = Array.from({ length: daysInMonth(month) }, (_, index) => index + 1);
  const cell = (person: Person, day: number) => {
    if (!isEmployed(person, dayOf(month, day))) return '';
    const mark = person.marks[day - 1] ?? '-';
    if (person.rowVersion === 0 && toDate(dayOf(month, day)).getUTCDay() === person.weeklyOff) return 'W';
    return mark === '-' ? '' : mark;
  };
  return {
    fileName: `attendance-${month.slice(0, 7)}.xlsx`,
    data: await writeSheet('Attendance', ['Code', 'Name', ...days.map(String)], rows.map((person) => [person.code, person.name, ...days.map((day) => cell(person, day))])),
  };
}

/** Takes a filled-in sheet over, all of it or nothing. */
export async function uploadAttendance(ctx: Ctx, month: string, file: Buffer): Promise<AttendanceUploadResult> {
  await assertOn(ctx);
  const isHeader = (cells: string[]) => cells.some((c) => c.trim().toLowerCase() === 'code') && cells.some((c) => c.trim() === '1');
  const sheet = await readSheet(file, isHeader);
  const headers = sheet.headers.map((header) => header.trim().toLowerCase());
  const days = Array.from({ length: daysInMonth(month) }, (_, index) => headers.indexOf(String(index + 1)));
  const code = headers.indexOf('code');
  // A sheet of another month has another number of days.
  if (code < 0 || days.includes(-1) || headers.includes(String(days.length + 1))) {
    throw new AppError('attendance_sheet', 'Use the sheet of this month, with one column for each day');
  }
  const people = new Map((await getAttendance(ctx, month)).rows.map((person) => [person.code, person]));
  const seen = new Set<string>();
  const wrong: AttendanceUploadResult['wrong'] = [];
  const save: { employeeId: string; marks: string; rowVersion: number }[] = [];
  for (const { rowNumber, cells } of sheet.rows) {
    const key = (cells[code] ?? '').trim().toUpperCase();
    const person = people.get(key);
    const marks = days.map((index) => (cells[index] ?? '').trim().toUpperCase() || '-');
    if (!person) wrong.push({ row: rowNumber, reason: 'unknown_code' });
    else if (seen.has(key)) wrong.push({ row: rowNumber, reason: 'twice' });
    else if (!marks.every((mark): mark is Mark => mark in MARKS)) wrong.push({ row: rowNumber, reason: 'marks' });
    else {
      const text = within(person, month, marks.join(''));
      if (text !== person.marks) {
        if (person.fixed) wrong.push({ row: rowNumber, reason: 'fixed' });
        else save.push({ employeeId: person.employeeId, marks: text, rowVersion: person.rowVersion });
      }
    }
    seen.add(key);
  }
  if (wrong.length > 0) return { saved: 0, wrong };
  await saveAttendance(ctx, month, save);
  return { saved: save.length, wrong };
}
