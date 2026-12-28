'use client';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { authUrl, type ErrorKey } from '../lib/api.ts';
import { rupees, useFormat } from '../lib/format.ts';
import { dropUnsent, onUnsentChange, type Unsent, type UnsentOrder, unsentOf } from '../lib/offline.ts';
import { onSent, type Sent, sendOrders } from '../lib/send-orders.ts';
import { useCompany } from './company.tsx';
import { useSession } from './session.tsx';
import { Dialog } from './ui.tsx';

const AGAIN_MS = 30_000;

function useUnsent(): Unsent[] {
  const { user } = useSession();
  const [rows, setRows] = useState<Unsent[]>([]);
  useEffect(() => {
    const read = () => void unsentOf(user.id).then(setRows);
    read();
    return onUnsentChange(read);
  }, [user.id]);
  return rows;
}

/** On every page: sends orders that wait, says what became of them, and how many are left. */
export function UnsentNote() {
  const t = useTranslations('field');
  const path = usePathname();
  const { user } = useSession();
  const { company } = useCompany();
  const rows = useUnsent();
  const [signIn, setSignIn] = useState(false);
  const [sent, setSent] = useState<Sent[]>([]);
  const send = useCallback(() => void sendOrders(user.id).then((outcome) => setSignIn(outcome.signIn)), [user.id]);
  useEffect(() => {
    const stop = onSent((one) => setSent((all) => [one, ...all].slice(0, 5)));
    send();
    const timer = setInterval(send, AGAIN_MS);
    window.addEventListener('online', send);
    return () => {
      stop();
      clearInterval(timer);
      window.removeEventListener('online', send);
    };
  }, [send]);
  const [first] = rows;
  const refused = rows.filter((row) => row.problem).length;
  const money = rows.some((row) => row.money);
  return (
    <>
      {sent.length > 0 ? (
        <div className="note row between" role="status">
          <div>
            {sent.map(({ order, result }) =>
              result ? (
                <div key={order.id}>
                  <span>{t('saved', { number: result.number ?? '', name: order.customer })}</span>
                  {result.total === order.total ? null : <strong className="block">{t('otherTotal', { before: rupees(order.total), now: rupees(result.total) })}</strong>}
                </div>
              ) : (
                <div key={order.id}>{t('moneySent', { amount: rupees(order.money.amount), name: order.customer })}</div>
              ),
            )}
          </div>
          <button type="button" onClick={() => setSent([])}>
            {t('seen')}
          </button>
        </div>
      ) : null}
      {first ? (
        <div className="note strong" role="status">
          {refused > 0 ? t(money ? 'refusedAny' : 'refused', { count: refused }) : t(money ? 'waitingAny' : 'waiting', { count: rows.length })}{' '}
          {signIn ? (
            <a href={authUrl('sign-in', path)}>{t('signIn')}</a>
          ) : path === `/c/${company.id}/field` ? null : (
            <Link href={`/c/${first.owner.split(':')[0]}/field`}>{t('look')}</Link>
          )}
        </div>
      ) : null}
    </>
  );
}

/** The orders and money of this company that are still on the phone. */
export function UnsentOrders({ onEdit }: { onEdit: (row: UnsentOrder) => void }) {
  const t = useTranslations();
  const format = useFormat();
  const { company } = useCompany();
  const { user } = useSession();
  const [asked, setAsked] = useState<Unsent>();
  const rows = useUnsent().filter((row) => row.owner.startsWith(`${company.id}:`));
  if (rows.length === 0) return null;
  const why = (problem: string) => (problem === 'too_old' ? t('field.tooOld') : t(`errors.${problem as ErrorKey}`));
  return (
    <section className="stack tight">
      <div className="row between">
        <h2>{t('field.unsent')}</h2>
        <button type="button" onClick={() => void sendOrders(user.id)}>
          {t('field.sendNow')}
        </button>
      </div>
      <ul className="list">
        {rows.map((row) => (
          <li key={row.id} className="stack tight">
            <div className="row between">
              <span>
                <strong>{row.customer}</strong>
                <span className="small muted block">{format.moment(row.takenAt)}</span>
              </span>
              <span className="code">₹{rupees(row.money ? row.money.amount : row.total)}</span>
            </div>
            <span className="small">
              {row.money ? `${t('collect.title')}: ${t(`money.modes.${row.money.mode}`)}` : row.lines.map((line) => `${line.name} ${line.quantity} ${line.unit}`).join(', ')}
            </span>
            {row.problem ? <p className="hint-error">{why(row.problem)}</p> : null}
            {/* One that may have arrived already cannot be taken back here. */}
            {row.problem || !row.tried ? (
              <div className="row">
                {row.money || row.problem === 'too_old' ? null : (
                  <button type="button" className="link" onClick={() => onEdit(row)}>
                    {t('field.edit')}
                  </button>
                )}
                <button type="button" className="link" onClick={() => setAsked(row)}>
                  {t(row.money ? 'collect.drop' : 'field.drop')}
                </button>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
      {asked ? (
        <Dialog title={t(asked.money ? 'collect.drop' : 'field.drop')} onClose={() => setAsked(undefined)}>
          <p>{t(asked.money ? 'collect.dropAsk' : 'field.dropAsk', { name: asked.customer })}</p>
          <button
            type="button"
            onClick={() => {
              void dropUnsent(asked.id);
              setAsked(undefined);
            }}
          >
            {t(asked.money ? 'collect.drop' : 'field.drop')}
          </button>
        </Dialog>
      ) : null}
    </section>
  );
}
