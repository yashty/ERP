'use client';
import {
  createDispatchSchema,
  type Dispatch,
  dispatchOutcomeSchema,
  type DispatchList,
  type DispatchWaiting,
  todayInIndia,
  updateDispatchSchema,
} from '@erp/shared';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { type FormEvent, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { Files } from '../../../../components/files.tsx';
import { TextField, useForm } from '../../../../components/form.tsx';
import { Dialog, Done, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { rupees, useFormat } from '../../../../lib/format.ts';
import { useChange, useLoad } from '../../../../lib/hooks.ts';

type Transport = Pick<Dispatch, 'vehicle' | 'driver' | 'transporter' | 'lrNumber'>;
const typed = (from?: Transport) => ({ vehicle: from?.vehicle ?? '', driver: from?.driver ?? '', transporter: from?.transporter ?? '', lrNumber: from?.lrNumber ?? '' });
const toSend = (values: ReturnType<typeof typed>) => ({
  vehicle: values.vehicle.trim() || null,
  driver: values.driver.trim() || null,
  transporter: values.transporter.trim() || null,
  lrNumber: values.lrNumber.trim() || null,
});

export default function TripsPage() {
  const t = useTranslations();
  const format = useFormat();
  const { path, can } = useCompany();
  const [all, setAll] = useState(false);
  const { data, error, reload } = useLoad<DispatchList>(`${path}/dispatches?show=${all ? 'all' : 'open'}`);
  const [task, setTask] = useState<'add' | { view: string }>();
  const [message, setMessage] = useState<string>();
  return (
    <>
      <div className="row between">
        <h1>{t('nav.trips')}</h1>
        {can('deliveries.post') ? (
          <button type="button" className="primary" onClick={() => setTask('add')}>
            {t('trips.add')}
          </button>
        ) : null}
      </div>
      <p className="muted">{t('trips.help')}</p>
      <Done>{message}</Done>
      <label className="row">
        <input type="checkbox" checked={all} onChange={(event) => setAll(event.target.checked)} />
        {t('trips.showAll')}
      </label>
      {!data ? (
        error ? <ErrorNote error={error} onRetry={reload} /> : <Loading />
      ) : (
        <>
          {data.length === 0 ? <p className="muted">{t('trips.empty')}</p> : null}
          <ul className="list">
            {data.map((trip) => (
              <li key={trip.id} className="row between">
                <button type="button" className="link" onClick={() => setTask({ view: trip.id })}>
                  {trip.number} {[trip.vehicle, trip.driver, trip.transporter].filter(Boolean).join(', ')}
                </button>
                <span className="small muted">{format.date(trip.date)}</span>
                <span>{trip.cancelled ? t('trips.cancelled') : t('trips.progress', { done: trip.invoices - trip.waiting, count: trip.invoices })}</span>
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
            setMessage(t('trips.saved', { number }));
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

function TransportFields({ values, set }: { values: ReturnType<typeof typed>; set: (part: Partial<ReturnType<typeof typed>>) => void }) {
  return (
    <div className="grid2">
      <TextField name="vehicleNumber" value={values.vehicle} onText={(vehicle) => set({ vehicle })} />
      <TextField name="driver" value={values.driver} onText={(driver) => set({ driver })} />
      <TextField name="transporter" value={values.transporter} onText={(transporter) => set({ transporter })} />
      <TextField name="lrNumber" value={values.lrNumber} onText={(lrNumber) => set({ lrNumber })} />
    </div>
  );
}

function AddDialog({ onClose, onDone }: { onClose: () => void; onDone: (number: string) => void }) {
  const t = useTranslations();
  const format = useFormat();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const waiting = useLoad<DispatchWaiting>(`${path}/dispatches-waiting`);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const { values, set, wrong, check } = useForm({ date: todayInIndia(), ...typed() });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = { date: values.date, ...toSend(values), invoiceIds: [...picked] };
    if (!check(createDispatchSchema, input)) return;
    const made = await run<{ number: string }>('POST', `${path}/dispatches`, input);
    if (made) onDone(made.number);
  };
  const toggle = (id: string) => setPicked((old) => new Set(old.has(id) ? [...old].filter((x) => x !== id) : [...old, id]));
  return (
    <Dialog wide title={t('trips.add')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <TextField name="date" type="date" value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
        <TransportFields values={values} set={set} />
        <fieldset className="stack tight">
          <legend>{t('trips.pick')}</legend>
          <ErrorNote error={waiting.error} onRetry={waiting.reload} />
          {waiting.data?.length === 0 ? <p className="muted">{t('trips.nothingWaiting')}</p> : null}
          {waiting.data?.map((invoice) => (
            <label key={invoice.invoiceId} className="row">
              <input type="checkbox" checked={picked.has(invoice.invoiceId)} onChange={() => toggle(invoice.invoiceId)} />
              {invoice.number} {invoice.party} <span className="small muted">{format.date(invoice.date)}</span> <span className="num">₹{rupees(invoice.total)}</span>
            </label>
          ))}
        </fieldset>
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy || picked.size === 0}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}

function View({ id, onClose }: { id: string; onClose: () => void }) {
  const t = useTranslations();
  const format = useFormat();
  const { path, can, company } = useCompany();
  const { data, error, reload } = useLoad<Dispatch>(`${path}/dispatches/${id}`);
  const { busy, error: failed, run } = useChange();
  const manage = can('deliveries.post') && data?.cancelled === false;
  return (
    <Dialog wide title={data ? data.number : t('app.loading')} onClose={onClose}>
      <ErrorNote error={error} onRetry={reload} />
      {data ? (
        <div className="stack">
          <p>
            {format.date(data.date)}. {[data.vehicle, data.driver, data.transporter, data.lrNumber].filter(Boolean).join(', ')}
          </p>
          {data.cancelled ? <p className="note">{t('trips.cancelled')}</p> : null}
          <ul className="list">
            {data.lines.map((line) => (
              <li key={line.invoiceId} className="stack tight">
                <div className="row between">
                  <span>
                    {line.number} {line.party}
                  </span>
                  <span className="num">
                    ₹{rupees(line.total)} <span className="small muted">{t('trips.toCollect', { amount: rupees(line.outstanding) })}</span>
                  </span>
                </div>
                {line.outcome ? (
                  <p className="small">
                    {t(`trips.${line.outcome}`, { date: format.date(line.outcomeDate ?? data.date) })}: {line.outcomeNote}
                  </p>
                ) : null}
                {manage ? <Outcome trip={data} invoiceId={line.invoiceId} number={line.number} onDone={reload} /> : null}
              </li>
            ))}
          </ul>
          <p>
            {t('trips.collected', { amount: rupees(data.collected) })}{' '}
            {can('receipts.create') || can('receipts.post') ? <Link href={`/c/${company.id}/receipts`}>{t('trips.receive', { number: data.number })}</Link> : null}
          </p>
          <ErrorNote error={failed} />
          {manage ? <Correct key={data.id} trip={data} onDone={reload} /> : null}
          {manage && data.waiting === data.invoices ? (
            <button type="button" className="danger" disabled={busy} onClick={() => void run('POST', `${path}/dispatches/${id}/cancel`).then((done) => done && reload())}>
              {t('documents.cancel')}
            </button>
          ) : null}
          <Files document={`trips/${id}`} />
        </div>
      ) : error ? null : (
        <Loading />
      )}
    </Dialog>
  );
}

function Outcome({ trip, invoiceId, number, onDone }: { trip: Dispatch; invoiceId: string; number: string; onDone: () => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const [note, setNote] = useState('');
  const say = async (outcome: 'delivered' | 'not_delivered') => {
    const input = { outcome, date: todayInIndia(), note: note.trim() };
    if (!dispatchOutcomeSchema.safeParse(input).success) return;
    if (await run('PUT', `${path}/dispatches/${trip.id}/invoices/${invoiceId}`, input)) {
      setNote('');
      onDone();
    }
  };
  return (
    <div className="row">
      <input aria-label={t('trips.noteFor', { number })} placeholder={t('trips.note')} maxLength={200} value={note} onChange={(event) => setNote(event.target.value)} />
      <button type="button" disabled={busy || !note.trim()} aria-label={t('trips.arrivedFor', { number })} onClick={() => void say('delivered')}>
        {t('trips.arrived')}
      </button>
      <button type="button" disabled={busy || !note.trim()} aria-label={t('trips.cameBackFor', { number })} onClick={() => void say('not_delivered')}>
        {t('trips.cameBack')}
      </button>
      <ErrorNote error={error} />
    </div>
  );
}

function Correct({ trip, onDone }: { trip: Dispatch; onDone: () => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const { values, set, check } = useForm(typed(trip));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = toSend(values);
    if (!check(updateDispatchSchema, input)) return;
    if (await run('PUT', `${path}/dispatches/${trip.id}`, input)) onDone();
  };
  return (
    <details>
      <summary>{t('trips.correct')}</summary>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <TransportFields values={values} set={set} />
        <ErrorNote error={error} />
        <button type="submit" disabled={busy}>
          {t('app.save')}
        </button>
      </form>
    </details>
  );
}
