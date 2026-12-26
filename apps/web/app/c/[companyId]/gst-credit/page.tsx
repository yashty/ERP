'use client';
import { acceptInputSchema, type CreditBack, GST_PARTS, INPUT_MATCHES, type InputMatch, Money, todayInIndia, undoAcceptSchema } from '@erp/shared';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { type FormEvent, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { TextField, useForm } from '../../../../components/form.tsx';
import { GstinField, ofGstin, useGstins } from '../../../../components/gstins.tsx';
import { Dialog, Done, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { rupees, useFormat } from '../../../../lib/format.ts';
import { useChange, useLoad, usePages } from '../../../../lib/hooks.ts';

const SHOW = ['open', ...INPUT_MATCHES] as const;
const taxOf = (amounts: InputMatch['ours']) => (amounts ? Money.sum(GST_PARTS.map((part) => Money.of(amounts[part]))).toString() : null);
const keyOf = (row: InputMatch) => `${row.documentId}:${row.lineId}`;

/** Bills unpaid for too long, and those paid since their credit was given back. */
function GivenBack() {
  const t = useTranslations();
  const format = useFormat();
  const { path, can } = useCompany();
  const { data, error, reload } = useLoad<CreditBack>(`${path}/gst-credit-back`);
  const { busy, error: failed, run } = useChange();
  if (error) return <ErrorNote error={error} onRetry={reload} />;
  if (!data?.rows.length) return null;
  return (
    <section className="panel stack tight">
      <h2>{t('gst.backTitle')}</h2>
      <p className="small muted">{t('gst.backHelp')}</p>
      <ErrorNote error={failed} />
      <ul className="list">
        {data.rows.map((row) => {
          const sum = Money.sum(GST_PARTS.map((part) => Money.of(row[part])));
          const back = sum.compare(Money.ZERO) > 0;
          const amount = rupees((back ? sum : sum.negate()).toString());
          return (
            <li key={row.documentId} className="row between">
              <span>
                {row.party}, {row.supplierNumber} <span className="small muted">{format.date(row.billDate)}</span>
              </span>
              <span className="row">
                <span className="num">{t(back ? 'gst.backGive' : 'gst.backClaim', { amount })}</span>
                {can('gst.manage') ? (
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={t('gst.backFor', { name: row.party, bill: row.supplierNumber })}
                    onClick={() => void run('POST', `${path}/gst-credit-back`, { documentId: row.documentId, date: todayInIndia() }).then((done) => done && reload())}
                  >
                    {t('gst.backPost')}
                  </button>
                ) : null}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Purchases in the books against what suppliers reported on the GST portal (GSTR-2B). */
export default function GstCreditPage() {
  const t = useTranslations();
  const format = useFormat();
  const { path, can, company } = useCompany();
  const [show, setShow] = useState<(typeof SHOW)[number]>('open');
  const gstins = useGstins();
  const [registration, setRegistration] = useState<string | null>(null);
  const list = usePages<InputMatch>(`${path}/gst-credit?show=${show}${ofGstin(registration)}`);
  const [picked, setPicked] = useState<ReadonlyMap<string, InputMatch>>(new Map());
  const [task, setTask] = useState<'accept' | { undo: string }>();
  const [message, setMessage] = useState<string>();
  const manage = can('gst.manage');
  const done = (text: string) => {
    setTask(undefined);
    setPicked(new Map());
    setMessage(text);
    list.reload();
  };
  const cell = (amounts: InputMatch['ours']) => (amounts ? `₹${rupees(taxOf(amounts) ?? '0')} (${rupees(amounts.taxable)})` : '–');
  return (
    <>
      <div className="row between">
        <h1>{t('nav.gstCredit')}</h1>
        {can('gst.manage') && can('imports.view') ? <Link href={`/c/${company.id}/import?kind=gstr2b${ofGstin(registration)}`}>{t('gst.import2b')}</Link> : null}
      </div>
      <p>{t('gst.creditHelp')}</p>
      <GivenBack />
      <Done>{message}</Done>
      <GstinField
        gstins={gstins}
        value={registration}
        onPick={(id) => {
          setRegistration(id);
          setPicked(new Map());
        }}
      />
      <select
        aria-label={t('masters.status')}
        value={show}
        onChange={(event) => {
          setShow(SHOW.find((value) => value === event.target.value) ?? 'open');
          setPicked(new Map());
        }}
      >
        {SHOW.map((value) => (
          <option key={value} value={value}>
            {t(`gst.matches.${value}`)}
          </option>
        ))}
      </select>
      <ErrorNote error={list.error} onRetry={list.reload} />
      {!list.items && !list.error ? <Loading /> : null}
      {list.items?.length === 0 ? <p className="muted">{t('gst.nothing')}</p> : null}
      {list.items?.length ? (
        <div className="scroll">
          <table className="cards">
            <thead>
              <tr>
                <th>{t('fields.billNumber')}</th>
                <th>{t('money.who')}</th>
                <th>{t('gst.result')}</th>
                <th className="num">{t('gst.ours')}</th>
                <th className="num">{t('gst.portal')}</th>
              </tr>
            </thead>
            <tbody>
              {list.items.map((row) => (
                <tr key={keyOf(row)}>
                  <td>
                    <label className="check">
                      {manage && row.documentId && row.match !== 'accepted' ? (
                        <input
                          type="checkbox"
                          aria-label={t('gst.take', { number: row.number ?? '' })}
                          checked={picked.has(keyOf(row))}
                          onChange={(event) =>
                            setPicked((all) => new Map(event.target.checked ? [...all, [keyOf(row), row]] : [...all].filter(([key]) => key !== keyOf(row))))
                          }
                        />
                      ) : null}
                      <span>
                        {row.number} <span className="small muted block">{format.date(row.date)}</span>
                      </span>
                    </label>
                  </td>
                  <td data-label={t('money.who')}>
                    <span>
                      {row.supplier} <span className="small muted block">{row.gstin}</span>
                    </span>
                  </td>
                  <td data-label={t('gst.result')}>
                    <span>
                      <span className="tag">{t(`gst.matches.${row.match}`)}</span>
                      {row.reverseCharge ? <span className="small block">{t('gst.reverseChargeShort')}</span> : null}
                      {row.note ? <span className="small muted block">{row.note}</span> : null}
                      {row.acceptedOn ? <span className="small muted block">{t('gst.takenOn', { date: format.date(row.acceptedOn) })}</span> : null}
                      {row.match === 'accepted' && row.documentId && manage ? (
                        <button type="button" className="link" onClick={() => setTask({ undo: row.documentId ?? '' })}>
                          {t('gst.undo')}
                        </button>
                      ) : null}
                    </span>
                  </td>
                  <td data-label={t('gst.ours')} className="num">
                    {cell(row.ours)}
                  </td>
                  <td data-label={t('gst.portal')} className="num">
                    {cell(row.portal)}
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
      {picked.size > 0 ? (
        <div className="bar row between">
          <span>{t('gst.picked', { count: picked.size })}</span>
          <button type="button" className="primary" onClick={() => setTask('accept')}>
            {t('gst.takeCredit')}
          </button>
        </div>
      ) : null}
      {task === 'accept' ? <AcceptDialog rows={[...picked.values()]} onClose={() => setTask(undefined)} onDone={done} /> : null}
      {task && task !== 'accept' ? <UndoDialog documentId={task.undo} onClose={() => setTask(undefined)} onDone={done} /> : null}
    </>
  );
}

interface DialogProps {
  onClose: () => void;
  onDone: (message: string) => void;
}
function AcceptDialog({ rows, onClose, onDone }: DialogProps & { rows: InputMatch[] }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const { values, set, wrong, check } = useForm({ date: todayInIndia(), note: '' });
  const [asked, setAsked] = useState(false);
  const unsure = rows.filter((row) => row.match !== 'same');
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const note = values.note.trim();
    const missing = unsure.length > 0 && note.length < 3;
    setAsked(missing);
    const documents = rows.map((row) => ({ documentId: row.documentId, lineId: row.lineId, note: row.match === 'same' ? null : note }));
    if (missing || !check(acceptInputSchema, { date: values.date, documents })) return;
    if (await run('POST', `${path}/gst-credit/accept`, { date: values.date, documents })) onDone(t('gst.taken', { count: rows.length }));
  };
  return (
    <Dialog title={t('gst.takeCredit')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <p>{t('gst.picked', { count: rows.length })}</p>
        <TextField name="date" type="date" max={todayInIndia()} value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
        {unsure.length > 0 ? (
          <>
            <p>{t('gst.unsure', { count: unsure.length })}</p>
            <TextField name="reason" value={values.note} wrong={asked} onText={(note) => set({ note })} />
          </>
        ) : null}
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy}>
          {t('gst.takeCredit')}
        </button>
      </form>
    </Dialog>
  );
}

function UndoDialog({ documentId, onClose, onDone }: DialogProps & { documentId: string }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const { values, set, wrong, check } = useForm({ date: todayInIndia(), reason: '' });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!check(undoAcceptSchema, values)) return;
    if (await run('POST', `${path}/gst-credit/${documentId}/undo`, values)) onDone(t('gst.undone'));
  };
  return (
    <Dialog title={t('gst.undo')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <TextField name="date" type="date" max={todayInIndia()} value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
        <TextField name="reason" value={values.reason} wrong={wrong.has('reason')} onText={(reason) => set({ reason })} />
        <ErrorNote error={error} />
        <button type="submit" className="danger" disabled={busy}>
          {t('gst.undo')}
        </button>
      </form>
    </Dialog>
  );
}
