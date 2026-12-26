'use client';
import { type Claim, CLAIM_KINDS, claimEntrySchema, type ClaimDetail, type ClaimList, createClaimSchema, todayInIndia } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { Files } from '../../../../components/files.tsx';
import { SelectField, TextField, useForm } from '../../../../components/form.tsx';
import { PartyField, type Picked } from '../../../../components/pickers.tsx';
import { Dialog, Done, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { rupees, useFormat } from '../../../../lib/format.ts';
import { useChange, useLoad } from '../../../../lib/hooks.ts';

export default function ClaimsPage() {
  const t = useTranslations();
  const format = useFormat();
  const { path, can } = useCompany();
  const [all, setAll] = useState(false);
  const { data, error, reload } = useLoad<ClaimList>(`${path}/claims?show=${all ? 'all' : 'open'}`);
  const [task, setTask] = useState<'add' | { view: string }>();
  const [message, setMessage] = useState<string>();
  return (
    <>
      <div className="row between">
        <h1>{t('nav.claims')}</h1>
        {can('bills.post') ? (
          <button type="button" className="primary" onClick={() => setTask('add')}>
            {t('claims.add')}
          </button>
        ) : null}
      </div>
      <p className="muted">{t('claims.help')}</p>
      <Done>{message}</Done>
      <label className="row">
        <input type="checkbox" checked={all} onChange={(event) => setAll(event.target.checked)} />
        {t('claims.showAll')}
      </label>
      {!data ? (
        error ? <ErrorNote error={error} onRetry={reload} /> : <Loading />
      ) : (
        <>
          <p className="num">
            <strong>{t('claims.openTotal', { amount: rupees(data.open) })}</strong>
          </p>
          {data.items.length === 0 ? <p className="muted">{t('claims.empty')}</p> : null}
          <ul className="list">
            {data.items.map((claim) => (
              <li key={claim.id} className="row between">
                <button type="button" className="link" onClick={() => setTask({ view: claim.id })}>
                  {claim.number} {claim.party}
                </button>
                <span className="small muted">
                  {t(`claims.kinds.${claim.kind}`)}, {format.date(claim.date)}. {t(`claims.states.${claim.state}`)}
                </span>
                <span className="num">₹{rupees(claim.open)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {task === 'add' ? (
        <AddDialog
          onClose={() => setTask(undefined)}
          onDone={(number) => {
            setTask(undefined);
            setMessage(t('claims.saved', { number }));
            reload();
          }}
        />
      ) : null}
      {typeof task === 'object' ? (
        <View
          id={task.view}
          onClose={() => {
            setTask(undefined);
            reload();
          }}
        />
      ) : null}
    </>
  );
}

function AddDialog({ onClose, onDone }: { onClose: () => void; onDone: (number: string) => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const [party, setParty] = useState<Picked | null>(null);
  const { values, set, wrong, check } = useForm<{ kind: Claim['kind']; date: string; amount: string; details: string }>({
    kind: 'expiry',
    date: todayInIndia(),
    amount: '',
    details: '',
  });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = { partyId: party?.id, ...values };
    if (!check(createClaimSchema, input)) return;
    const made = await run<{ number: string }>('POST', `${path}/claims`, input);
    if (made) onDone(made.number);
  };
  return (
    <Dialog title={t('claims.add')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <PartyField kind="supplier" value={party} wrong={wrong.has('partyId')} onPick={setParty} />
        <SelectField
          name="claimKind"
          value={values.kind}
          options={CLAIM_KINDS.map((value) => ({ value, label: t(`claims.kinds.${value}`) }))}
          onPick={(kind) => set({ kind })}
        />
        <TextField name="date" type="date" value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
        <TextField name="amount" value={values.amount} wrong={wrong.has('amount')} onText={(amount) => set({ amount })} />
        <TextField name="claimDetails" value={values.details} wrong={wrong.has('details')} onText={(details) => set({ details })} />
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}

function View({ id, onClose }: { id: string; onClose: () => void }) {
  const t = useTranslations();
  const format = useFormat();
  const { path, can } = useCompany();
  const { data, error, reload } = useLoad<ClaimDetail>(`${path}/claims/${id}`);
  const [adding, setAdding] = useState<'decided' | 'received'>();
  return (
    <Dialog wide title={data ? `${data.number} ${data.party}` : t('app.loading')} onClose={onClose}>
      <ErrorNote error={error} onRetry={reload} />
      {data ? (
        <div className="stack">
          <p>
            {t(`claims.kinds.${data.kind}`)}, {format.date(data.date)}. {t(`claims.states.${data.state}`)}
          </p>
          <p>{data.details}</p>
          <p className="num">
            {t('claims.claimed', { amount: rupees(data.claimed) })}. {data.accepted === null ? null : `${t('claims.accepted', { amount: rupees(data.accepted) })}. `}
            {t('claims.received', { amount: rupees(data.received) })}. <strong>{t('claims.open', { amount: rupees(data.open) })}</strong>
          </p>
          <ul className="list">
            {data.entries.map((entry) => (
              <li key={entry.id}>
                {format.date(entry.date)}: {t(entry.kind === 'decided' ? 'claims.decidedEntry' : 'claims.receivedEntry', { amount: rupees(entry.amount) })}{' '}
                <span className="small muted">{[entry.reference, entry.createdBy].filter(Boolean).join(', ')}</span>
              </li>
            ))}
          </ul>
          {can('bills.post') ? (
            <div className="row">
              <button type="button" onClick={() => setAdding('decided')}>
                {t('claims.decide')}
              </button>
              <button type="button" onClick={() => setAdding('received')}>
                {t('claims.receive')}
              </button>
            </div>
          ) : null}
          {adding ? (
            <EntryForm
              key={adding}
              claim={data}
              kind={adding}
              onDone={() => {
                setAdding(undefined);
                reload();
              }}
            />
          ) : null}
          <Files document={`claims/${id}`} />
        </div>
      ) : error ? null : (
        <Loading />
      )}
    </Dialog>
  );
}

function EntryForm({ claim, kind, onDone }: { claim: ClaimDetail; kind: 'decided' | 'received'; onDone: () => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const { values, set, wrong, check } = useForm({ date: todayInIndia(), amount: kind === 'decided' ? claim.claimed : claim.open, reference: '' });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = { kind, ...values, reference: values.reference.trim() || null };
    if (!check(claimEntrySchema, input)) return;
    if (await run('POST', `${path}/claims/${claim.id}/entries`, input)) onDone();
  };
  return (
    <form className="panel stack" noValidate onSubmit={(event) => void submit(event)}>
      <p className="small muted">{t(kind === 'decided' ? 'claims.decidedHelp' : 'claims.receivedHelp')}</p>
      <TextField name="date" type="date" value={values.date} min={claim.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
      <TextField name="amount" value={values.amount} wrong={wrong.has('amount')} onText={(amount) => set({ amount })} />
      <TextField name="reference" value={values.reference} wrong={wrong.has('reference')} onText={(reference) => set({ reference })} />
      <ErrorNote error={error} />
      <button type="submit" className="primary" disabled={busy}>
        {t('app.save')}
      </button>
    </form>
  );
}
