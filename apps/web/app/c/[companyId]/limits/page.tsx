'use client';
import { type ApprovalLimit, updateApprovalLimitSchema } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { CheckField, TextField, useForm } from '../../../../components/form.tsx';
import { Dialog, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { rupees } from '../../../../lib/format.ts';
import { useChange, useLoad } from '../../../../lib/hooks.ts';

export default function LimitsPage() {
  const t = useTranslations();
  const { path, can } = useCompany();
  const { data, error, reload } = useLoad<ApprovalLimit[]>(`${path}/approval-limits`);
  const [editing, setEditing] = useState<ApprovalLimit>();
  return (
    <>
      <h1>{t('nav.limits')}</h1>
      <p>{t('limits.help')}</p>
      <ErrorNote error={error} onRetry={reload} />
      {!data && !error ? <Loading /> : null}
      {data ? (
        <ul className="list">
          {data.map((limit) => (
            <li key={limit.trigger} className="row between">
              <span>
                {t(`limits.names.${limit.trigger}`)}{' '}
                <span className="muted small block">
                  {!limit.enabled
                    ? t('limits.off')
                    : limit.threshold
                      ? limit.trigger === 'discount'
                        ? t('limits.abovePercent', { percent: Number(limit.threshold) })
                        : t('limits.above', { amount: rupees(limit.threshold) })
                      : t('limits.always')}
                </span>
              </span>
              {can('approvals.manage') ? (
                <button type="button" aria-label={t('limits.change', { name: t(`limits.names.${limit.trigger}`) })} onClick={() => setEditing(limit)}>
                  {t('money.change')}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {editing ? (
        <LimitDialog
          limit={editing}
          onClose={() => setEditing(undefined)}
          onDone={() => {
            setEditing(undefined);
            reload();
          }}
        />
      ) : null}
    </>
  );
}

function LimitDialog({ limit, onClose, onDone }: { limit: ApprovalLimit; onClose: () => void; onDone: () => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const { values, set, wrong, check } = useForm({ enabled: limit.enabled, threshold: limit.threshold });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = { ...values, trigger: limit.trigger, rowVersion: limit.rowVersion };
    if (!check(updateApprovalLimitSchema, input)) return;
    if (await run('PUT', `${path}/approval-limits`, input)) onDone();
  };
  return (
    <Dialog title={t(`limits.names.${limit.trigger}`)} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <CheckField label={t('limits.enabled')} checked={values.enabled} onCheck={(enabled) => set({ enabled })} />
        {limit.threshold === null ? null : (
          <TextField name={limit.trigger === 'discount' ? 'discountPercent' : 'threshold'} inputMode="decimal" value={values.threshold} wrong={wrong.has('threshold')} onText={(threshold) => set({ threshold })} />
        )}
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}
