'use client';
import type { ReminderChannel, ReminderList, ReminderSetting } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { rupees, useFormat } from '../lib/format.ts';
import { useChange, useLoad } from '../lib/hooks.ts';
import { useCompany } from './company.tsx';
import { ErrorNote } from './ui.tsx';

/** What was sent, and what became of it. */
export function ReminderRows({ rows, named }: { rows: ReminderList; named?: boolean }) {
  const t = useTranslations('reminders');
  const format = useFormat();
  if (rows.length === 0) return <p className="muted">{t('none')}</p>;
  return (
    <ul className="list">
      {rows.map((row) => (
        <li key={row.id} className="row between">
          <span>
            {named ? <strong>{row.name} </strong> : null}
            <span className="tag">{t(`states.${row.state}`)}</span>
            <span className="small muted block">
              {format.date(row.day)}, {row.channel === 'email' ? t('email') : 'WhatsApp'} {row.sentTo}
              {row.error ? `, ${t('code', { code: row.error })}` : ''}
            </span>
          </span>
          <span className="code">₹{rupees(row.amount)}</span>
        </li>
      ))}
    </ul>
  );
}

/** Reminds one customer now. It sits among their open bills. */
export function RemindPanel({ partyId }: { partyId: string }) {
  const t = useTranslations('reminders');
  const { path, can } = useCompany();
  const setting = useLoad<ReminderSetting>(`${path}/reminder-settings`);
  const sent = useLoad<ReminderList>(`${path}/reminders?${new URLSearchParams({ partyId })}`);
  const { busy, error, run } = useChange();
  const send = async (channel: ReminderChannel) => {
    if (await run('POST', `${path}/parties/${partyId}/reminders`, { channel })) sent.reload();
  };
  return (
    <section className="stack tight panel">
      <h3>{t('title')}</h3>
      {can('reminders.manage') ? (
        <div className="row">
          <button type="button" disabled={busy} onClick={() => void send('email')}>
            {t('nowEmail')}
          </button>
          {setting.data?.whatsapp ? (
            <button type="button" disabled={busy} onClick={() => void send('whatsapp')}>
              {t('nowWhatsapp')}
            </button>
          ) : null}
        </div>
      ) : null}
      <ErrorNote error={error ?? sent.error} />
      {sent.data ? <ReminderRows rows={sent.data} /> : null}
    </section>
  );
}
