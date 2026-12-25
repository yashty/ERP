'use client';
import { type Attendance, type AttendanceUploadResult, countDays, daysInMonth, isEmployed, type Mark, MARKS, todayInIndia } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type ChangeEvent, type KeyboardEvent, memo, useCallback, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { FileButton, MonthField } from '../../../../components/payroll.tsx';
import { Done, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { useChange, useLoad } from '../../../../lib/hooks.ts';

type Row = Attendance['rows'][number];
const LETTERS = ['P', 'H', 'A', 'L', 'W', 'F'] as const satisfies Mark[];
const dayOf = (month: string, day: number) => `${month.slice(0, 8)}${String(day).padStart(2, '0')}`;

export default function AttendancePage() {
  const t = useTranslations();
  const { path } = useCompany();
  const [month, setMonth] = useState(`${todayInIndia().slice(0, 7)}-01`);
  const [message, setMessage] = useState<string>();
  const whole = /^\d{4}-\d\d-01$/.test(month);
  const { data, error, reload } = useLoad<Attendance>(whole ? `${path}/attendance?month=${month}` : null);
  return (
    <>
      <h1>{t('nav.attendance')}</h1>
      <div className="row">
        <MonthField
          name="month"
          value={month}
          onPick={(next) => {
            setMonth(next);
            setMessage(undefined);
          }}
        />
      </div>
      <Done>{message}</Done>
      <ErrorNote error={error} onRetry={reload} />
      {data ? (
        <Grid
          key={`${month} ${data.rows.map((row) => row.rowVersion).join()}`}
          data={data}
          onDone={(text) => {
            setMessage(text);
            reload();
          }}
        />
      ) : error ? null : (
        <Loading />
      )}
    </>
  );
}

function Grid({ data, onDone }: { data: Attendance; onDone: (message: string) => void }) {
  const t = useTranslations();
  const { path, can } = useCompany();
  const { month, rows } = data;
  const [marks, setMarks] = useState<ReadonlyMap<string, string>>(new Map(rows.map((row) => [row.employeeId, row.marks])));
  const [wrong, setWrong] = useState<AttendanceUploadResult['wrong']>([]);
  const { busy, error, run } = useChange();
  const manage = can('payroll.manage');
  const days = Array.from({ length: daysInMonth(month) }, (_, index) => index + 1);
  const changed = rows.filter((row) => marks.get(row.employeeId) !== row.marks);
  const set = useCallback(
    (id: string, day: number, mark: Mark) =>
      setMarks((current) => {
        const old = current.get(id) ?? '';
        return new Map(current).set(id, `${old.slice(0, day - 1)}${mark}${old.slice(day)}`);
      }),
    [],
  );
  const fill = () => {
    const today = todayInIndia();
    setMarks(
      (current) =>
        new Map(
          rows.map((row) => {
            const old = current.get(row.employeeId) ?? '';
            if (row.fixed) return [row.employeeId, old];
            const next = days.map((day) => {
              const date = dayOf(month, day);
              const mark = old[day - 1] ?? '-';
              if (mark !== '-' || !isEmployed(row, date)) return mark;
              if (new Date(`${date}T00:00:00Z`).getUTCDay() === row.weeklyOff) return 'W';
              return date <= today ? 'P' : '-';
            });
            return [row.employeeId, next.join('')];
          }),
        ),
    );
  };
  const save = async () => {
    const body = { month, rows: changed.map((row) => ({ employeeId: row.employeeId, marks: marks.get(row.employeeId), rowVersion: row.rowVersion })) };
    if (await run('PUT', `${path}/attendance`, body)) onDone(t('payroll.attendanceSaved'));
  };
  const upload = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.target;
    const file = input.files?.[0];
    if (!file) return;
    setWrong([]);
    const result = await run<AttendanceUploadResult>('POST', `${path}/attendance/upload?${new URLSearchParams({ month, fileName: file.name })}`, file);
    // The same file can be chosen again after it was corrected.
    input.value = '';
    if (!result) return;
    if (result.wrong.length > 0) setWrong(result.wrong);
    else onDone(t('payroll.uploaded', { count: result.saved }));
  };
  if (rows.length === 0) return <p className="muted">{t('payroll.attendanceEmpty')}</p>;
  return (
    <>
      <p className="small muted">{LETTERS.map((mark) => `${mark} = ${t(`payroll.marks.${mark}`)}`).join(', ')}</p>
      {manage ? (
        <>
          <p className="small muted">{t('payroll.attendanceHelp')}</p>
          <div className="row">
            <button type="button" onClick={fill}>
              {t('payroll.fill')}
            </button>
            <FileButton path={`${path}/attendance/sheet?month=${month}`} label={t('payroll.sheet')} />
            <label className="field">
              {t('payroll.upload')}
              <input type="file" accept=".xlsx" disabled={busy} onChange={(event) => void upload(event)} />
            </label>
          </div>
          <p className="small muted">{t('payroll.fillHelp')}</p>
        </>
      ) : null}
      {wrong.length > 0 ? (
        <div className="note error" role="alert">
          <p>{t('payroll.sheetWrong')}</p>
          <ul>
            {wrong.map((row) => (
              <li key={`${row.row} ${row.reason}`}>{t('payroll.rowWrong', { row: row.row, reason: t(`payroll.reasons.${row.reason}`) })}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="scroll">
        <table className="marks">
          <thead>
            <tr>
              <th scope="col">{t('payroll.person')}</th>
              {days.map((day) => (
                <th key={day}>{day}</th>
              ))}
              <th>{t('payroll.paidDays')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <MarksRow key={row.employeeId} row={row} marks={marks.get(row.employeeId) ?? ''} month={month} fixed={!manage || row.fixed} onMark={set} />
            ))}
          </tbody>
        </table>
      </div>
      <ErrorNote error={error} />
      {manage ? (
        <div className="row">
          <button type="button" className="primary" disabled={busy || changed.length === 0} onClick={() => void save()}>
            {t('app.save')}
          </button>
          {changed.length > 0 ? <span className="muted">{t('payroll.unsaved')}</span> : null}
        </div>
      ) : null}
    </>
  );
}

/** Its own component, so that one letter does not draw the whole month again. */
const MarksRow = memo(function MarksRow({ row, marks, month, fixed, onMark }: { row: Row; marks: string; month: string; fixed: boolean; onMark: (id: string, day: number, mark: Mark) => void }) {
  const t = useTranslations('payroll');
  const move = (event: KeyboardEvent<HTMLInputElement>, across: number, down: number) => {
    const cell = event.currentTarget.closest('td');
    const line = down === 0 ? cell?.parentElement : down > 0 ? cell?.parentElement?.nextElementSibling : cell?.parentElement?.previousElementSibling;
    const next = (line as HTMLTableRowElement | null)?.cells[(cell?.cellIndex ?? 0) + across]?.querySelector('input');
    if (!next) return;
    event.preventDefault();
    next.focus();
    next.select();
  };
  const type = (day: number, text: string) => {
    // On a phone the new letter comes before or after the old one.
    const old = marks[day - 1] ?? '-';
    const letter = [...text.toUpperCase()].find((char) => char !== old) ?? text.toUpperCase();
    if (text === '') onMark(row.employeeId, day, '-');
    else if (letter in MARKS) onMark(row.employeeId, day, letter as Mark);
  };
  return (
    <tr>
      <th scope="row" title={row.name}>
        {row.name} {row.fixed ? <span className="tag">{t('fixedMonth')}</span> : null}
      </th>
      {Array.from({ length: daysInMonth(month) }, (_, index) => {
        const day = index + 1;
        const mark = marks[index] ?? '-';
        if (!isEmployed(row, dayOf(month, day))) return <td key={day} />;
        return (
          <td key={day}>
            <input
              aria-label={t('cell', { name: row.name, day })}
              autoComplete="off"
              autoCapitalize="characters"
              disabled={fixed}
              data-mark={mark}
              value={mark === '-' ? '' : mark}
              onFocus={(event) => event.target.select()}
              onChange={(event) => type(day, event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'ArrowRight') move(event, 1, 0);
                else if (event.key === 'ArrowLeft') move(event, -1, 0);
                else if (event.key === 'ArrowDown' || event.key === 'Enter') move(event, 0, 1);
                else if (event.key === 'ArrowUp') move(event, 0, -1);
              }}
            />
          </td>
        );
      })}
      <td className="num">{countDays(marks, row, month).paid}</td>
    </tr>
  );
});
