'use client';
import type { Approval } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { TextField } from '../../../../components/form.tsx';
import { Dialog, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { rupees, useFormat } from '../../../../lib/format.ts';
import { useChange, useLoad } from '../../../../lib/hooks.ts';

const VIEWS = ['waiting', 'decided'] as const;

export default function ApprovalsPage() {
  const t = useTranslations();
  const format = useFormat();
  const { path } = useCompany();
  const [status, setStatus] = useState<(typeof VIEWS)[number]>('waiting');
  const { data, error, reload } = useLoad<Approval[]>(`${path}/approvals?status=${status}`);
  const { busy, error: failed, run } = useChange();
  const [rejecting, setRejecting] = useState<Approval>();
  const decide = async (id: string, decision: 'approve' | 'reject' | 'withdraw', note: string | null = null) => {
    const ok = await run('POST', `${path}/approvals/${id}/decision`, { decision, note });
    setRejecting(undefined);
    // Also after an error: someone else may have decided it.
    if (ok || decision !== 'reject') reload();
  };
  return (
    <>
      <h1>{t('nav.approvals')}</h1>
      <select
        aria-label={t('masters.status')}
        value={status}
        onChange={(event) => setStatus(VIEWS.find((v) => v === event.target.value) ?? 'waiting')}
      >
        {VIEWS.map((view) => (
          <option key={view} value={view}>
            {t(`approvals.${view}`)}
          </option>
        ))}
      </select>
      <ErrorNote error={error} onRetry={reload} />
      <ErrorNote error={failed} />
      {!data && !error ? <Loading /> : null}
      {data?.length === 0 ? <p className="muted">{t(status === 'waiting' ? 'approvals.none' : 'approvals.noneDecided')}</p> : null}
      {data?.length ? (
        <ul className="list">
          {data.map((item) => (
            <li key={item.id} className="stack tight">
              <div className="row between">
                <strong>
                  {[t(`approvals.types.${item.type}`), item.summary.name].filter(Boolean).join(': ')}
                </strong>
                {item.summary.amount ? <strong className="num">₹{rupees(item.summary.amount)}</strong> : null}
              </div>
              <span>
                {[item.summary.date ? (item.type === 'period_reopen' ? format.month(item.summary.date) : format.date(item.summary.date)) : null, item.summary.text]
                  .filter(Boolean)
                  .join('. ')}
              </span>
              <span className="small muted">
                {t('approvals.askedBy', { name: item.requestedBy, date: format.moment(item.requestedAt) })}.{' '}
                {item.reasons.map((reason) => t(`approvals.reasons.${reason}`)).join(', ')}
              </span>
              {item.decidedBy ? (
                <span className="small">
                  {t('approvals.decidedBy', { status: item.status, name: item.decidedBy })}
                  {item.note ? `: ${item.note}` : ''}
                </span>
              ) : null}
              {item.canDecide || item.canWithdraw ? (
                <div className="row">
                  {item.canDecide ? (
                    <>
                      <button type="button" className="primary" disabled={busy} onClick={() => void decide(item.id, 'approve')}>
                        {t('approvals.approve')}
                      </button>
                      <button type="button" className="danger" disabled={busy} onClick={() => setRejecting(item)}>
                        {t('approvals.reject')}
                      </button>
                    </>
                  ) : null}
                  {item.canWithdraw ? (
                    <button type="button" disabled={busy} onClick={() => void decide(item.id, 'withdraw')}>
                      {t('approvals.withdraw')}
                    </button>
                  ) : null}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {rejecting ? (
        <RejectDialog busy={busy} onClose={() => setRejecting(undefined)} onReject={(note) => void decide(rejecting.id, 'reject', note).then(reload)} />
      ) : null}
    </>
  );
}

function RejectDialog(props: { busy: boolean; onClose: () => void; onReject: (note: string) => void }) {
  const t = useTranslations('approvals');
  const [note, setNote] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    props.onReject(note);
  };
  return (
    <Dialog title={t('rejectTitle')} onClose={props.onClose}>
      <form className="stack" onSubmit={submit}>
        <TextField name="reason" required value={note} onText={setNote} />
        <button type="submit" className="danger" disabled={props.busy}>
          {t('reject')}
        </button>
      </form>
    </Dialog>
  );
}
