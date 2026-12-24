'use client';
import { type FinancialYear, type Period, type PeriodChecklist, type PostResult, todayInIndia } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { TextField } from '../../../../components/form.tsx';
import { Dialog, Done, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { useFormat } from '../../../../lib/format.ts';
import { useChange, useLoad } from '../../../../lib/hooks.ts';

export default function PeriodsPage() {
  const t = useTranslations();
  const format = useFormat();
  const { path, can } = useCompany();
  const { data, error, reload } = useLoad<FinancialYear[]>(`${path}/financial-years`);
  const [open, setOpen] = useState<Period>();
  const [message, setMessage] = useState<string>();
  const manage = can('periods.manage') || can('periods.reopen');
  const today = todayInIndia();
  return (
    <>
      <h1>{t('nav.periods')}</h1>
      <p>{t('periods.help')}</p>
      <Done>{message}</Done>
      <ErrorNote error={error} onRetry={reload} />
      {!data && !error ? <Loading /> : null}
      {data?.map((year) => (
        <section key={year.year} className="stack tight">
          <h2>
            {t('periods.year', { label: year.label })} {year.closed ? <span className="tag">{t('periods.yearClosed')}</span> : null}
          </h2>
          <ul className="list">
            {year.periods
              .filter((period) => period.startsOn <= today)
              .map((period) => (
                <li key={period.id} className="row between">
                  <span>{format.month(period.startsOn)}</span>
                  <span className="row">
                    <span className="tag">{t(`periods.statuses.${period.status}`)}</span>
                    {manage ? (
                      <button type="button" onClick={() => setOpen(period)}>
                        {t(period.status === 'closed' ? 'periods.reopen' : 'periods.close', { month: format.month(period.startsOn) })}
                      </button>
                    ) : null}
                  </span>
                </li>
              ))}
          </ul>
        </section>
      ))}
      {open ? (
        <PeriodDialog
          period={open}
          onClose={() => setOpen(undefined)}
          onDone={(result) => {
            setOpen(undefined);
            setMessage(t(result.status === 'posted' ? 'setup.saved' : 'money.sent'));
            reload();
          }}
        />
      ) : null}
    </>
  );
}

function PeriodDialog({ period, onClose, onDone }: { period: Period; onClose: () => void; onDone: (result: PostResult) => void }) {
  const t = useTranslations();
  const format = useFormat();
  const { path } = useCompany();
  const checklist = useLoad<PeriodChecklist>(`${path}/periods/${period.id}/checklist`);
  const { busy, error, run } = useChange();
  const [reason, setReason] = useState('');
  const month = format.month(period.startsOn);
  const closed = period.status === 'closed';
  const change = async (status: Period['status']) => {
    const result = await run<PostResult>('PUT', `${path}/periods/${period.id}`, { status, reason, rowVersion: period.rowVersion });
    if (result) onDone(result);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void change(closed ? 'open' : 'closed');
  };
  return (
    <Dialog title={t(closed ? 'periods.reopen' : 'periods.close', { month })} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        {closed ? (
          <>
            <p>{t('periods.reopenHelp')}</p>
            <TextField name="reason" required minLength={3} value={reason} onText={setReason} />
          </>
        ) : (
          <>
            {period.endsOn.endsWith('-03-31') ? <p>{t('periods.marchHelp')}</p> : null}
            <ErrorNote error={checklist.error} onRetry={checklist.reload} />
            {checklist.data ? (
              <ul className="checks">
                {checklist.data.map((item) => (
                  <li key={item.check} className={item.ok ? 'ok' : item.blocking ? 'bad' : 'warn'}>
                    {t(`periods.checks.${item.check}`, { ok: item.ok ? 'yes' : 'no', count: item.count })}
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        )}
        <ErrorNote error={error} />
        <div className="row">
          <button type="submit" className="primary" disabled={busy || (!closed && !checklist.data?.every((c) => c.ok || !c.blocking))}>
            {t(closed ? 'periods.reopen' : 'periods.close', { month })}
          </button>
          {period.status === 'open' ? (
            <button type="button" disabled={busy} onClick={() => void change('soft_closed')}>
              {t('periods.softClose')}
            </button>
          ) : null}
          {period.status === 'soft_closed' ? (
            <button type="button" disabled={busy} onClick={() => void change('open')}>
              {t('periods.open')}
            </button>
          ) : null}
        </div>
      </form>
    </Dialog>
  );
}
