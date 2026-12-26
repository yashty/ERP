'use client';
import { type Billing, Money, type Plan } from '@erp/shared';
import { useLocale, useTranslations } from 'next-intl';
import { type FormEvent, useEffect, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { Done, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { rupees, useFormat } from '../../../../lib/format.ts';
import { useChange, useLoad } from '../../../../lib/hooks.ts';

export default function BillingPage() {
  const t = useTranslations('billing');
  const format = useFormat();
  const locale = useLocale();
  const { path, can } = useCompany();
  const { data, error, reload } = useLoad<Billing>(`${path}/billing`);
  const { busy, error: refused, run } = useChange();
  const [asking, setAsking] = useState(false);
  const waiting = data?.subscription.payUrl !== null && data !== undefined;
  // After paying, people come back to this page. The answer may take a few seconds.
  useEffect(() => {
    if (!waiting) return;
    const look = () => document.visibilityState === 'visible' && reload();
    const timer = setInterval(look, 5000);
    return () => clearInterval(timer);
  }, [waiting, reload]);
  if (!data) return error ? <ErrorNote error={error} onRetry={reload} /> : <Loading />;
  const { state, until, subscription, payments } = data;
  const manage = can('billing.manage');
  const change = async (action: string) => {
    if (await run('POST', `${path}/billing/${action}`)) {
      setAsking(false);
      reload();
    }
  };
  const nameOf = (plan: Plan) => (locale === 'hi' ? plan.nameHi : plan.name);
  // A failed card, or an ended subscription, needs a new one.
  const changes = subscription.status === 'active' && !subscription.endsAtPeriodEnd;
  const chooses = subscription.endsAtPeriodEnd || ['none', 'created', 'cancelled', 'completed', 'expired'].includes(subscription.status);
  return (
    <>
      <h1>{t('title')}</h1>
      <section className="panel stack tight">
        <h2>{t(`states.${state}`)}</h2>
        <p>{state === 'off' ? t('free') : t(`about.${state}`, { date: until ? format.day(until) : '' })}</p>
        {subscription.plan && subscription.users ? (
          <p>
            {t('current', { plan: nameOf(subscription.plan), users: subscription.users })}{' '}
            <span className="tag">{t(`statuses.${subscription.status}`)}</span>
          </p>
        ) : null}
        {subscription.changePending ? <p>{t('changePending')}</p> : null}
        {subscription.endsAtPeriodEnd ? <p>{t('ending')}</p> : null}
        {subscription.status === 'pending' || subscription.status === 'halted' ? <p>{t('failed')}</p> : null}
        {manage ? (
          <div className="row">
            {subscription.payUrl ? (
              <a className="button primary" href={subscription.payUrl}>
                {t('pay')}
              </a>
            ) : null}
            {subscription.status !== 'none' ? (
              <button type="button" disabled={busy} onClick={() => void change('refresh')}>
                {t('refresh')}
              </button>
            ) : null}
            {!chooses || subscription.status === 'created' ? (
              <button type="button" onClick={() => setAsking(true)}>
                {t('cancel')}
              </button>
            ) : null}
          </div>
        ) : null}
        {asking ? (
          <div className="stack tight">
            <p>{t(subscription.status === 'active' ? 'cancelAsk' : 'cancelNow')}</p>
            <div className="row">
              <button type="button" className="danger" disabled={busy} onClick={() => void change('cancel')}>
                {t('cancelYes')}
              </button>
              <button type="button" onClick={() => setAsking(false)}>
                {t('keep')}
              </button>
            </div>
          </div>
        ) : null}
        <ErrorNote error={refused} />
      </section>
      {manage && (changes || chooses) && data.plans.length > 0 ? <Plans key={subscription.rowVersion} billing={data} changes={changes} onDone={reload} /> : null}
      <h2>{t('payments')}</h2>
      {payments.length === 0 ? <p className="muted">{t('noPayments')}</p> : null}
      <ul className="list">
        {payments.map((payment) => (
          <li key={payment.id} className="row between">
            <span>
              {format.day(payment.paidAt)} <span className="small muted">{payment.id}</span>
            </span>
            <span>₹{rupees(payment.amount)}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

function Plans({ billing, changes, onDone }: { billing: Billing; changes: boolean; onDone: () => void }) {
  const t = useTranslations('billing');
  const locale = useLocale();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const { subscription, plans, usersNow } = billing;
  const [code, setCode] = useState(plans.some((p) => p.code === subscription.plan?.code) ? subscription.plan?.code : plans[0]?.code);
  const plan = plans.find((p) => p.code === code);
  const least = Math.max(usersNow, plan?.minUsers ?? 1);
  const [text, setText] = useState(String(subscription.users ?? ''));
  const users = Number(text || least);
  const fits = Number.isInteger(users) && users >= least && users <= (plan?.maxUsers ?? 0);
  const [saved, setSaved] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const choice = { planCode: code, users };
    const done = changes
      ? await run<Billing>('PUT', `${path}/billing/plan`, { ...choice, rowVersion: subscription.rowVersion })
      : await run<Billing>('POST', `${path}/billing/subscribe`, choice);
    if (!done) return;
    if (!changes && done.subscription.payUrl) window.location.assign(done.subscription.payUrl);
    setSaved(true);
    onDone();
  };
  return (
    <form className="panel stack" onSubmit={(event) => void submit(event)}>
      <h2>{t(changes ? 'changePlan' : 'choose')}</h2>
      <fieldset className="bare stack tight">
        {plans.map((option) => (
          <label key={option.code} className="row">
            <input type="radio" name="plan" checked={option.code === code} onChange={() => setCode(option.code)} />
            <span>
              <strong>{locale === 'hi' ? option.nameHi : option.name}</strong>, {t('price', { price: rupees(option.pricePerUser) })}
              <span className="small muted block">
                {[t('range', { min: option.minUsers, max: option.maxUsers }), ...option.features.map((f) => t(`features.${f}`))].join(' · ')}
              </span>
            </span>
          </label>
        ))}
      </fieldset>
      <label className="field">
        {t('users')}
        <input inputMode="numeric" value={text} placeholder={String(least)} aria-invalid={!fits} onChange={(event) => setText(event.target.value.replace(/\D/g, ''))} />
        <span className="small muted">{t('usersHelp', { now: usersNow, min: least, max: plan?.maxUsers ?? least })}</span>
      </label>
      {plan && fits ? (
        <p>
          <strong>{t('month', { amount: rupees(Money.of(plan.pricePerUser).times(String(users)).toString()) })}</strong>
        </p>
      ) : null}
      <p className="small muted">{t(changes ? 'changeHelp' : 'startHelp')}</p>
      <ErrorNote error={error} />
      {saved ? <Done>{t('saved')}</Done> : null}
      <div>
        <button type="submit" className="primary" disabled={busy || !fits}>
          {t(changes ? 'change' : 'toPayment')}
        </button>
      </div>
    </form>
  );
}
