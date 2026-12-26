'use client';
import { SUPPORT_HOURS, type SupportAccess } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { ErrorNote, Loading } from '../../../../components/ui.tsx';
import { useFormat } from '../../../../lib/format.ts';
import { useChange, useLoad } from '../../../../lib/hooks.ts';

export default function SupportAccessPage() {
  const t = useTranslations('support');
  const format = useFormat();
  const { path, can } = useCompany();
  const { data, error, reload } = useLoad<SupportAccess[]>(`${path}/support-access`);
  const { busy, error: refused, run } = useChange();
  const [reason, setReason] = useState('');
  const [hours, setHours] = useState<number>(24);
  if (!data) return error ? <ErrorNote error={error} onRetry={reload} /> : <Loading />;
  const manage = can('support.manage');
  const allow = async (event: FormEvent) => {
    event.preventDefault();
    if (!(await run('POST', `${path}/support-access`, { reason, hours }))) return;
    setReason('');
    reload();
  };
  const withdraw = async (id: string) => {
    if (await run('DELETE', `${path}/support-access/${id}`)) reload();
  };
  return (
    <>
      <h1>{t('heading')}</h1>
      <p>{t('about')}</p>
      {manage ? (
        <form className="panel stack" onSubmit={(event) => void allow(event)}>
          <label className="field">
            {t('reason')}
            <input required minLength={3} maxLength={300} value={reason} onChange={(event) => setReason(event.target.value)} />
          </label>
          <label className="field">
            {t('for')}
            <select value={hours} onChange={(event) => setHours(Number(event.target.value))}>
              {SUPPORT_HOURS.map((option) => (
                <option key={option} value={option}>
                  {t('hours', { count: option })}
                </option>
              ))}
            </select>
          </label>
          <div>
            <button type="submit" className="primary" disabled={busy}>
              {t('allow')}
            </button>
          </div>
        </form>
      ) : null}
      <ErrorNote error={refused} />
      {data.length === 0 ? <p className="muted">{t('none')}</p> : null}
      <ul className="list">
        {data.map((access) => (
          <li key={access.id} className="row between">
            <div>
              <strong>{access.reason}</strong>
              <span className="small muted block">
                {t(access.active ? 'until' : 'ended', { date: format.moment(access.expiresAt), by: access.allowedBy ?? '' })}
              </span>
              {access.visits.map((visit) => (
                <span key={visit.at} className="small block">
                  {t('visit', { name: visit.staffName, date: format.moment(visit.at) })}
                </span>
              ))}
            </div>
            {access.active && manage ? (
              <button type="button" className="danger" disabled={busy} onClick={() => void withdraw(access.id)}>
                {t('withdraw')}
              </button>
            ) : null}
          </li>
        ))}
      </ul>
    </>
  );
}
