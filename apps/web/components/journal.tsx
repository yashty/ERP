'use client';
import { type Account, createJournalSchema, type Journal, Money, type PostResult, reverseSchema, todayInIndia } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, type ReactNode, useState } from 'react';
import { moneyOf, rupees, useFormat } from '../lib/format.ts';
import { useChange, useLoad } from '../lib/hooks.ts';
import { useCompany } from './company.tsx';
import { TextField, useForm } from './form.tsx';
import { AccountOptions } from './pickers.tsx';
import { Dialog, ErrorNote, Loading } from './ui.tsx';

export function JournalLines({ journal }: { journal: Journal }) {
  const t = useTranslations();
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            <th>{t('fields.account')}</th>
            <th className="num">{t('reports.debit')}</th>
            <th className="num">{t('reports.credit')}</th>
          </tr>
        </thead>
        <tbody>
          {journal.lines.map((line, index) => (
            <tr key={index}>
              <td>
                {line.party ?? line.account}{' '}
                <span className="small muted">{[line.party ? line.account : null, line.memo].filter(Boolean).join(', ')}</span>
              </td>
              <td className="num">{line.debit === '0.00' ? '' : rupees(line.debit)}</td>
              <td className="num">{line.credit === '0.00' ? '' : rupees(line.credit)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function JournalNotes({ journal }: { journal: Journal }) {
  const t = useTranslations('journals');
  return (
    <>
      {journal.narration ? <p>{journal.narration}</p> : null}
      {journal.reverses ? <p>{t('reverses', { number: journal.reverses })}</p> : null}
      {journal.reversedBy ? <p>{t('reversedBy', { number: journal.reversedBy })}</p> : null}
      <p className="small muted">{t('by', { name: journal.createdBy })}</p>
    </>
  );
}

/** One entry with its accounts, and a way to cancel it. */
export function JournalDialog(props: { id: string; onClose: () => void; onChanged: () => void; children?: ReactNode }) {
  const t = useTranslations();
  const format = useFormat();
  const { path, can } = useCompany();
  const { data, error, reload } = useLoad<Journal>(`${path}/journals/${props.id}`);
  const [cancelling, setCancelling] = useState(false);
  // Stock and purchase entries are cancelled from their own document.
  const right: Partial<Record<Journal['source'], boolean>> = {
    receipt: can('receipts.post'),
    payment: can('payments.post') || can('payments.approve'),
    contra: can('payments.post') || can('payments.approve'),
    journal: can('journals.post'),
    opening: can('journals.post'),
    allocation: can('journals.post'),
    write_off: can('journals.post'),
    set_off: can('journals.post'),
  };
  const title = data ? `${t(`journals.sources.${data.source}`)} ${data.number ?? ''}` : t('app.loading');
  return (
    <Dialog wide title={title} onClose={props.onClose}>
      <ErrorNote error={error} onRetry={reload} />
      {data ? (
        <div className="stack">
          <p>{format.date(data.date)}</p>
          <JournalLines journal={data} />
          <JournalNotes journal={data} />
          {props.children ? <div className="row">{props.children}</div> : null}
          {cancelling ? (
            <CancelForm journal={data} onDone={props.onChanged} />
          ) : right[data.source] && !data.reverses && !data.reversedBy ? (
            <div>
              <button type="button" className="danger" onClick={() => setCancelling(true)}>
                {t('journals.cancel')}
              </button>
            </div>
          ) : null}
        </div>
      ) : error ? null : (
        <Loading />
      )}
    </Dialog>
  );
}

function CancelForm({ journal, onDone }: { journal: Journal; onDone: () => void }) {
  const t = useTranslations('journals');
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const { values, set, wrong, check } = useForm({ date: todayInIndia(), reason: '' });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!check(reverseSchema, values)) return;
    if (await run('POST', `${path}/journals/${journal.id}/cancel`, values)) onDone();
  };
  return (
    <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
      <p className="muted">{t('cancelHelp')}</p>
      <div className="grid2">
        <TextField name="date" type="date" min={journal.date} max={todayInIndia()} value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
        <TextField name="reason" value={values.reason} wrong={wrong.has('reason')} onText={(reason) => set({ reason })} />
      </div>
      <ErrorNote error={error} />
      <button type="submit" className="danger" disabled={busy}>
        {t('cancel')}
      </button>
    </form>
  );
}

export interface DraftLine {
  accountId: string;
  debit: string;
  credit: string;
}
export const EMPTY_LINE: DraftLine = { accountId: '', debit: '', credit: '' };

/** Account, debit and credit, line by line. Typing one side clears the other. */
export function LineEditor(props: {
  accounts: readonly Account[];
  lines: DraftLine[];
  onChange: (lines: DraftLine[]) => void;
  wrong: ReadonlySet<string>;
}) {
  const t = useTranslations();
  const { lines, onChange, wrong } = props;
  const change = (index: number, part: Partial<DraftLine>) =>
    onChange(lines.map((line, i) => (i === index ? { ...line, ...part } : line)));
  return (
    <div className="stack tight">
      {lines.map((line, index) => {
        const label = (field: 'account' | 'debit' | 'credit') =>
          `${t(`fields.${field}`)}, ${t('journals.line', { number: index + 1 })}`;
        const bad = [...wrong].some((path) => path.startsWith(`lines.${index}.`));
        return (
          <div key={index} className="line">
            <select aria-label={label('account')} aria-invalid={bad} value={line.accountId} onChange={(event) => change(index, { accountId: event.target.value })}>
              <option value="">{t('fields.account')}</option>
              <AccountOptions accounts={props.accounts} />
            </select>
            {(['debit', 'credit'] as const).map((side) => (
              <input
                key={side}
                className="num"
                inputMode="decimal"
                aria-label={label(side)}
                aria-invalid={bad}
                placeholder={t(`reports.${side}`)}
                value={line[side]}
                onChange={(event) => change(index, { debit: '', credit: '', [side]: event.target.value })}
              />
            ))}
          </div>
        );
      })}
      <div>
        <button type="button" onClick={() => onChange([...lines, EMPTY_LINE])}>
          {t('journals.addLine')}
        </button>
      </div>
    </div>
  );
}

/** Lines the API accepts; blank ones are left out. */
export const filledLines = (lines: readonly DraftLine[]) =>
  lines
    .filter((line) => line.accountId || line.debit || line.credit)
    .map((line) => ({ ...line, debit: line.debit || '0', credit: line.credit || '0' }));

export function NewJournalDialog({ onClose, onDone }: { onClose: () => void; onDone: (result: PostResult) => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const accounts = useLoad<Account[]>(`${path}/accounts`);
  const { busy, error, run } = useChange();
  const { values, set, wrong, check } = useForm({ date: todayInIndia(), narration: '', lines: [EMPTY_LINE, EMPTY_LINE] });
  const total = (side: 'debit' | 'credit') => Money.sum(values.lines.map((line) => moneyOf(line[side])));
  const difference = total('debit').minus(total('credit'));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = { ...values, lines: filledLines(values.lines) };
    if (!check(createJournalSchema, input)) return;
    const result = await run<PostResult>('POST', `${path}/journals`, input);
    if (result) onDone(result);
  };
  return (
    <Dialog wide title={t('journals.add')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <div className="grid2">
          <TextField name="date" type="date" max={todayInIndia()} value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
          <TextField name="narration" value={values.narration} wrong={wrong.has('narration')} onText={(narration) => set({ narration })} />
        </div>
        <ErrorNote error={accounts.error} onRetry={accounts.reload} />
        <LineEditor
          accounts={(accounts.data ?? []).filter((account) => account.isActive && !account.isControl)}
          lines={values.lines}
          wrong={wrong}
          onChange={(lines) => set({ lines })}
        />
        <p role="status" className={difference.isZero() ? undefined : 'hint-error'}>
          {difference.isZero()
            ? t('journals.balanced', { amount: rupees(total('debit').toString()) })
            : t('journals.difference', { amount: rupees(difference.toString().replace('-', '')) })}
        </p>
        {wrong.size > 0 ? <p className="hint-error">{t('hints.debit')}</p> : null}
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy || !difference.isZero()}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}
