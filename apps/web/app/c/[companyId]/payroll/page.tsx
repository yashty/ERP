'use client';
import { createPayRunSchema, nextMonth, type PayRun, type PayRunPage, type PayrollSetting, todayInIndia } from '@erp/shared';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { useForm } from '../../../../components/form.tsx';
import { PayRunView } from '../../../../components/pay-run.tsx';
import { MonthField, RatesNote } from '../../../../components/payroll.tsx';
import { Dialog, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { rupees, useFormat } from '../../../../lib/format.ts';
import { useChange, useLoad, usePages } from '../../../../lib/hooks.ts';

type Row = PayRunPage['items'][number];

export default function PayrollPage() {
  const start = useSearchParams().get('run') ?? undefined;
  // Another link to this page opens another run.
  return <Runs key={start} start={start} />;
}

function Runs({ start }: { start: string | undefined }) {
  const t = useTranslations();
  const { path } = useCompany();
  const [open, setOpen] = useState(start);
  const run = useLoad<PayRun>(open ? `${path}/pay-runs/${open}` : null);
  if (!open) return <List onOpen={setOpen} />;
  return (
    <>
      <div>
        <button type="button" className="link" onClick={() => setOpen(undefined)}>
          ← {t('payroll.back')}
        </button>
      </div>
      {run.data ? <PayRunView run={run.data} reload={run.reload} /> : run.error ? <ErrorNote error={run.error} onRetry={run.reload} /> : <Loading />}
    </>
  );
}

function List({ onOpen }: { onOpen: (id: string) => void }) {
  const t = useTranslations();
  const format = useFormat();
  const { path, can } = useCompany();
  const list = usePages<Row>(`${path}/pay-runs?`);
  const setting = useLoad<PayrollSetting>(`${path}/payroll-settings`);
  const [starting, setStarting] = useState(false);
  return (
    <>
      <div className="row between">
        <h1>{t('nav.payroll')}</h1>
        {can('payroll.manage') ? (
          <button type="button" className="primary" onClick={() => setStarting(true)}>
            <Plus aria-hidden className="size-4" />
            {t('payroll.startRun')}
          </button>
        ) : null}
      </div>
      {setting.data ? <RatesNote rules={setting.data.rules} /> : null}
      <ErrorNote error={list.error} onRetry={list.reload} />
      {!list.items && !list.error ? <Loading /> : null}
      {list.items?.length === 0 ? <p className="muted">{t('payroll.runsEmpty')}</p> : null}
      {list.items?.length ? (
        <div className="scroll">
          <table className="cards">
            <thead>
              <tr>
                <th>{t('fields.month')}</th>
                <th>{t('masters.status')}</th>
                <th className="num">{t('payroll.people')}</th>
                <th className="num">{t('payroll.net')}</th>
                <th className="num">{t('payroll.stillToPay')}</th>
              </tr>
            </thead>
            <tbody>
              {list.items.map((row) => (
                <tr key={row.id}>
                  <td>
                    <button type="button" className="link" onClick={() => onOpen(row.id)}>
                      {format.month(row.month)}
                    </button>{' '}
                    {row.number}
                    {row.name ? <span className="small muted block">{t('payroll.lastOf', { name: row.name })}</span> : null}
                  </td>
                  <td data-label={t('masters.status')}>
                    <span className="tag">{t(`payroll.statuses.${row.status}`)}</span>
                  </td>
                  <td data-label={t('payroll.people')} className="num">
                    {row.people}
                  </td>
                  <td data-label={t('payroll.net')} className="num">
                    {row.net ? rupees(row.net) : null}
                  </td>
                  <td data-label={t('payroll.stillToPay')} className="num">
                    {row.unpaid ? rupees(row.unpaid) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {list.more ? (
        <div>
          <button type="button" onClick={list.more}>
            {t('masters.more')}
          </button>
        </div>
      ) : null}
      {starting ? <StartDialog onClose={() => setStarting(false)} onDone={onOpen} /> : null}
    </>
  );
}

function StartDialog({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const today = todayInIndia();
  // At the end of a month people pay that month, and in the first days the one before.
  const { values, set, wrong, check } = useForm({ month: nextMonth(`${today.slice(0, 7)}-01`, Number(today.slice(8)) > 20 ? 0 : -1), kind: 'month' as const });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!check(createPayRunSchema, values)) return;
    const result = await run<{ id: string }>('POST', `${path}/pay-runs`, values);
    if (result) onDone(result.id);
  };
  return (
    <Dialog title={t('payroll.startRun')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <MonthField name="month" value={values.month} wrong={wrong.has('month')} onPick={(month) => set({ month })} />
        <p className="small muted">{t('payroll.startHelp')}</p>
        <ErrorNote error={error} />
        <div>
          <button type="submit" className="primary" disabled={busy}>
            {t('payroll.startRun')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
