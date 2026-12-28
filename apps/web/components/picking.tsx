'use client';
import { decimal, type PackInput, type PickLine, type PickList, quantitySchema, readScan, SHORT_REASONS, type ShortReason } from '@erp/shared';
import { X } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { type FormEvent, useRef, useState } from 'react';
import { useFormat } from '../lib/format.ts';
import { useChange, useLoad } from '../lib/hooks.ts';
import { useCompany } from './company.tsx';
import { LabelDialog } from './labels.tsx';
import { type ScanAnswer, ScanBox } from './scanner.tsx';
import { Dialog, Done, ErrorNote, Loading } from './ui.tsx';

/** One pick list, made for a phone in one hand: scan, or tap. */

export function PickState({ state }: { state: PickList['state'] }) {
  const t = useTranslations('picking.states');
  return <span className="tag">{t(state)}</span>;
}

/** What a line still needs, by numbers that were read before. */
const leftIn = (line: PickLine, picked: ReadonlyMap<string, string>) => minus(line.quantity, picked.get(line.id) ?? '0');
const unpacked = (line: PickLine, boxes: readonly Box[]) => minus(line.picked, boxes.reduce((sum, box) => plus(sum, box.get(line.id) ?? '0'), '0'));
const minus = (a: string, b: string) => decimal(a).minus(b).toFixed();
const plus = (a: string, b: string) => decimal(a).plus(b).toFixed();
const more = (value: string) => decimal(value).greaterThan(0);
/** Loose goods are not counted one by one: what is left may be less than one. */
const upToOne = (left: string) => (decimal(left).lessThan(1) ? left : '1');

function useDetails() {
  const t = useTranslations();
  const format = useFormat();
  return (line: PickLine) =>
    [line.sku, line.batch && t('picking.batch', { number: line.batch }), line.expiryDate && t('documents.expires', { date: format.date(line.expiryDate) })].filter(Boolean).join(', ');
}

export function PickListView({ id, onClose }: { id: string; onClose: (message?: string) => void }) {
  const t = useTranslations();
  const locale = useLocale();
  const { path, can } = useCompany();
  const { data, error, reload } = useLoad<PickList>(`${path}/pick-lists/${id}`);
  const [message, setMessage] = useState<string>();
  const { busy, error: failed, run } = useChange();
  const manage = can('picking.manage');
  if (!data) return error ? <ErrorNote error={error} onRetry={reload} /> : <Loading />;
  const open = data.state === 'open';
  const stop = async () => {
    if (!window.confirm(t('picking.cancelHelp'))) return;
    if (await run('POST', `${path}/pick-lists/${id}/cancel`)) onClose(t('documents.cancelled', { number: data.number ?? '' }));
  };
  const again = async () => {
    if (await run('POST', `${path}/pick-lists/${id}/plan-again`)) {
      setMessage(t('picking.planned'));
      reload();
    }
  };
  return (
    <>
      <div className="row between">
        <div className="row">
          <h1>{data.number}</h1>
          <PickState state={data.state} />
        </div>
        <button type="button" onClick={() => onClose()}>
          {t('picking.back')}
        </button>
      </div>
      <p className="muted">
        {data.warehouse}: {data.orders.map((order) => `${order.party} ${order.number ?? ''}`).join(', ')}
      </p>
      <Done>{message}</Done>
      {open ? (
        <Picking
          key={data.rowVersion}
          list={data}
          manage={manage}
          onChanged={reload}
          onDone={() => {
            setMessage(t('picking.finished'));
            reload();
          }}
        />
      ) : (
        <Packing
          key={data.rowVersion}
          list={data}
          manage={manage}
          onSaved={(text) => {
            setMessage(text);
            reload();
          }}
        />
      )}
      <ErrorNote error={failed ?? error} />
      <div className="row">
        <button type="button" onClick={() => window.open(`/api/v1${path}/pick-lists/${id}/pdf?language=${locale}`, '_blank')}>
          {t('picking.printList')}
        </button>
        {manage && open ? (
          <button type="button" disabled={busy} onClick={() => void again()}>
            {t('picking.planAgain')}
          </button>
        ) : null}
        {manage && (open || data.state === 'done') ? (
          <button type="button" className="danger" disabled={busy} onClick={() => void stop()}>
            {t('picking.cancel')}
          </button>
        ) : null}
      </div>
    </>
  );
}

/** The code of an item says nothing about the batch, so someone has to look. */
function BatchQuestion({ line, onYes, onNo }: { line: PickLine; onYes: () => void; onNo: () => void }) {
  const t = useTranslations('picking');
  const batch = line.batch ?? '';
  return (
    <div className="note" role="alertdialog" aria-label={t('checkBatch')}>
      <strong>{t('isBatch', { name: line.item, batch })}</strong>
      <div className="row">
        <button type="button" className="primary" onClick={onYes}>
          {t('yesBatch', { batch })}
        </button>
        <button type="button" onClick={onNo}>
          {t('otherBatch')}
        </button>
      </div>
    </div>
  );
}

function Picking({ list, manage, onChanged, onDone }: { list: PickList; manage: boolean; onChanged: () => void; onDone: () => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const details = useDetails();
  const { error, run } = useChange();
  const [answer, setAnswer] = useState<ScanAnswer>();
  const [shelf, setShelf] = useState<string | null>(null);
  const [asked, setAsked] = useState<PickLine>();
  const [ending, setEnding] = useState(false);
  const [picked, setPicked] = useState<ReadonlyMap<string, string>>(() => new Map(list.lines.map((line) => [line.id, line.picked])));
  // The newest numbers at once: the next scan can come before the page is drawn or the server has answered.
  const now = useRef(picked);
  const queue = useRef(Promise.resolve());
  const waiting = useRef(0);
  const leftOf = (line: PickLine) => leftIn(line, now.current);

  const add = (line: PickLine, quantity: string) => {
    const put = (change: string) => {
      now.current = new Map(now.current).set(line.id, plus(now.current.get(line.id) ?? '0', change));
      setPicked(now.current);
    };
    put(quantity);
    waiting.current += 1;
    // One after the other, in the order they were scanned.
    queue.current = queue.current.then(async () => {
      const ok = await run(`POST`, `${path}/pick-lists/${list.id}/picks`, { lines: [{ lineId: line.id, add: quantity }] });
      waiting.current -= 1;
      if (ok) return;
      put(decimal(quantity).negated().toFixed());
      setAnswer({ ok: false, text: t('picking.notSaved', { name: line.item }) });
      if (navigator.vibrate) navigator.vibrate(300);
    });
    return leftOf(line);
  };
  const say = (line: PickLine, left: string) =>
    setAnswer({ ok: true, text: more(left) ? t('picking.got', { name: line.item, left: `${left} ${line.unit}` }) : t('picking.gotAll', { name: line.item }) });
  const take = (line: PickLine, quantity: string) => {
    setAsked(undefined);
    if (line.shelf) setShelf(line.shelf);
    say(line, add(line, quantity));
  };
  const scan = (code: string) => {
    const found = readScan(code, list.lines.map((line) => ({ ...line, left: leftOf(line) })), shelf);
    setAsked(undefined);
    if (found.is === 'line') return take(found.line, upToOne(found.line.left));
    if (found.is === 'batch') return setAsked(found.line);
    if (found.is === 'shelf') {
      setShelf(found.shelf);
      return setAnswer({ ok: true, text: t('picking.atShelf', { shelf: found.shelf }) });
    }
    setAnswer({ ok: false, text: t(`picking.scanned.${found.is}`, { code }) });
    if (navigator.vibrate) navigator.vibrate(300);
  };
  const finish = async () => {
    // Whatever is still on its way to the server belongs to this list.
    await queue.current;
    if (list.lines.some((line) => more(leftOf(line)))) return setEnding(true);
    if (await run('POST', `${path}/pick-lists/${list.id}/finish`, { short: [] })) onDone();
  };
  // Done lines go to the end, so the next thing to do is on top.
  const lines = list.lines.toSorted((a, b) => Number(!more(leftIn(a, picked))) - Number(!more(leftIn(b, picked))));
  const orderOf = (line: PickLine) => list.orders.find((order) => order.id === line.orderId);
  return (
    <>
      {manage ? <ScanBox label={t('picking.scan')} answer={answer} question={asked ? <BatchQuestion line={asked} onYes={() => take(asked, upToOne(leftOf(asked)))} onNo={() => setAsked(undefined)} /> : null} onCode={scan} /> : null}
      <ErrorNote error={error} onRetry={onChanged} />
      <ul className="list picks">
        {lines.map((line) => {
          const got = picked.get(line.id) ?? '0';
          const left = leftIn(line, picked);
          return (
            <li key={line.id} className={more(left) ? undefined : 'over'} aria-label={line.item}>
              <span className={`shelf ${line.shelf !== null && line.shelf === shelf ? 'here' : ''}`}>{line.shelf ?? t('shelves.unsorted')}</span>
              <span>
                <strong>{line.item}</strong>
                <span className="small muted block">{details(line)}</span>
                {list.orders.length > 1 ? <span className="small muted block">{[orderOf(line)?.party, orderOf(line)?.number].filter(Boolean).join(' ')}</span> : null}
              </span>
              <span className="count num">{t('picking.gotOf', { done: got, all: line.quantity, unit: line.unit })}</span>
              {manage ? (
                <span className="row">
                  {more(got) ? (
                    <button type="button" aria-label={t('picking.putBack', { name: line.item })} onClick={() => add(line, decimal(got).lessThan(1) ? `-${got}` : '-1')}>
                      −
                    </button>
                  ) : null}
                  {more(left) ? (
                    <>
                      <button type="button" aria-label={t('picking.takeOne', { name: line.item })} onClick={() => take(line, upToOne(left))}>
                        +
                      </button>
                      <button type="button" aria-label={t('picking.takeAllOf', { name: line.item })} onClick={() => take(line, left)}>
                        {t('picking.takeAll', { left })}
                      </button>
                    </>
                  ) : null}
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
      {manage ? (
        <div className="bar">
          <button type="button" className="primary" onClick={() => void finish()}>
            {t('picking.finish')}
          </button>
        </div>
      ) : null}
      {ending ? (
        <ShortDialog
          list={list}
          missing={list.lines.map((line) => ({ line, left: leftIn(line, picked) })).filter(({ left }) => more(left))}
          onClose={() => setEnding(false)}
          onDone={onDone}
        />
      ) : null}
    </>
  );
}

function ShortDialog(props: { list: PickList; missing: { line: PickLine; left: string }[]; onClose: () => void; onDone: () => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const [reasons, setReasons] = useState<ReadonlyMap<string, ShortReason>>(new Map());
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const short = props.missing.map(({ line }) => ({ lineId: line.id, reason: reasons.get(line.id) ?? 'not_found' }));
    if (await run('POST', `${path}/pick-lists/${props.list.id}/finish`, { short })) props.onDone();
  };
  return (
    <Dialog title={t('picking.missingTitle')} onClose={props.onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <p className="muted">{t('picking.missingHelp')}</p>
        {props.missing.map(({ line, left }) => (
          <label key={line.id} className="field">
            {`${line.item}: ${left} ${line.unit}`}
            <select value={reasons.get(line.id) ?? 'not_found'} onChange={(event) => setReasons(new Map(reasons).set(line.id, event.target.value as ShortReason))}>
              {SHORT_REASONS.map((reason) => (
                <option key={reason} value={reason}>
                  {t(`picking.reasons.${reason}`)}
                </option>
              ))}
            </select>
          </label>
        ))}
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy}>
          {t('picking.finish')}
        </button>
      </form>
    </Dialog>
  );
}

// Packing ------------------------------------------------------------------------------

function Packing({ list, manage, onSaved }: { list: PickList; manage: boolean; onSaved: (message: string) => void }) {
  const t = useTranslations();
  const locale = useLocale();
  const { path, can, company } = useCompany();
  const details = useDetails();
  const [at, setAt] = useState<string>();
  const [labels, setLabels] = useState<string>();
  const missing = list.lines.filter((line) => line.shortReason !== null);
  return (
    <>
      {list.orders.map((order) => {
        const lines = list.lines.filter((line) => line.orderId === order.id && more(line.picked));
        const name = `${order.party} ${order.number ?? ''}`;
        if (at === order.id) return <PackForm key={order.id} list={list} order={order} lines={lines} name={name} onClose={() => setAt(undefined)} onSaved={onSaved} />;
        const packed = order.boxes.length;
        return (
          <section key={order.id} className="panel stack" aria-label={name}>
            <div className="row between">
              <h2>{name}</h2>
              <span className="tag">{packed > 0 ? t('picking.boxes', { count: packed }) : t('picking.notPacked')}</span>
            </div>
            <ul className="list">
              {lines.map((line) => (
                <li key={line.id} className="row between">
                  <span>
                    {line.item} <span className="small muted">{details(line)}</span>
                  </span>
                  <span className="num">
                    {line.picked} {line.unit}
                  </span>
                </li>
              ))}
            </ul>
            <div className="row">
              {manage && lines.length > 0 && !order.sent && list.state === 'done' ? (
                <button type="button" className={packed ? undefined : 'primary'} onClick={() => setAt(order.id)}>
                  {t(packed ? 'picking.packAgain' : 'picking.pack')}
                </button>
              ) : null}
              {packed ? (
                <>
                  <button type="button" onClick={() => window.open(`/api/v1${path}/pick-lists/${list.id}/orders/${order.id}/packing-slip?language=${locale}`, '_blank')}>
                    {t('picking.slip')}
                  </button>
                  <button type="button" onClick={() => setLabels(order.id)}>
                    {t('picking.boxLabels')}
                  </button>
                </>
              ) : null}
              {!order.sent && can('invoices.create') ? (
                <Link className="button primary" href={`/c/${company.id}/invoices/new?order=${order.id}`}>
                  {t('sales.makeInvoice')}
                </Link>
              ) : null}
              {!order.sent && can('sales_orders.view') ? (
                <Link className="button" href={`/c/${company.id}/sales-orders?open=${order.id}`}>
                  {t('picking.openOrder')}
                </Link>
              ) : null}
            </div>
          </section>
        );
      })}
      {missing.length > 0 ? (
        <section className="stack tight">
          <h2>{t('picking.missingTitle')}</h2>
          <ul className="list">
            {missing.map((line) => (
              <li key={line.id} className="row between">
                <span>
                  {line.item}, {minus(line.quantity, line.picked)} {line.unit}
                </span>
                <span className="small muted">{line.shortReason ? t(`picking.reasons.${line.shortReason}`) : null}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {labels ? <LabelDialog title={t('picking.boxLabels')} from={`pick-lists/${list.id}/orders/${labels}/box-labels`} onClose={() => setLabels(undefined)} /> : null}
    </>
  );
}

type Box = ReadonlyMap<string, string>;

function PackForm(props: {
  list: PickList;
  order: PickList['orders'][number];
  lines: PickLine[];
  name: string;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const t = useTranslations();
  const { path } = useCompany();
  const details = useDetails();
  const { busy, error, run } = useChange();
  const { list, order, lines } = props;
  const [boxes, setBoxes] = useState<readonly Box[]>(() => (order.boxes.length ? order.boxes.map((box) => new Map(box.map((l) => [l.lineId, l.quantity]))) : [new Map()]));
  const [at, setAt] = useState(boxes.length - 1);
  const [answer, setAnswer] = useState<ScanAnswer>();
  const [asked, setAsked] = useState<PickLine>();
  const now = useRef(boxes);
  const change = (next: readonly Box[]) => {
    now.current = next;
    setBoxes(next);
  };
  const leftOf = (line: PickLine) => unpacked(line, now.current);
  const put = (line: PickLine, quantity: string) => {
    setAsked(undefined);
    change(now.current.map((box, index) => (index === at ? new Map(box).set(line.id, plus(box.get(line.id) ?? '0', quantity)) : box)));
    setAnswer({ ok: true, text: t('picking.packed', { name: line.item, box: at + 1 }) });
  };
  const scan = (code: string) => {
    const found = readScan(code, lines.map((line) => ({ ...line, shelf: null, left: leftOf(line) })));
    setAsked(undefined);
    if (found.is === 'line') return put(found.line, upToOne(found.line.left));
    if (found.is === 'batch') return setAsked(found.line);
    if (found.is !== 'shelf') setAnswer({ ok: false, text: t(`picking.packScanned.${found.is}`, { code }) });
    if (navigator.vibrate) navigator.vibrate(300);
  };
  const rest = lines.map((line) => ({ line, left: unpacked(line, boxes) })).filter(({ left }) => more(left));
  const box = boxes[at] ?? new Map<string, string>();
  const save = async () => {
    const input: PackInput = {
      boxes: boxes.map((each) => [...each].filter(([, quantity]) => quantitySchema.safeParse(quantity).success).map(([lineId, quantity]) => ({ lineId, quantity }))).filter((each) => each.length > 0),
      rowVersion: list.rowVersion,
    };
    if (await run('PUT', `${path}/pick-lists/${list.id}/orders/${order.id}/boxes`, input)) props.onSaved(t('picking.packSaved', { count: input.boxes.length }));
  };
  return (
    <section className="panel stack" aria-label={props.name}>
      <h2>{props.name}</h2>
      <ScanBox
        label={t('picking.scanBox', { box: at + 1 })}
        answer={answer}
        question={asked ? <BatchQuestion line={asked} onYes={() => put(asked, upToOne(leftOf(asked)))} onNo={() => setAsked(undefined)} /> : null}
        onCode={scan}
      />
      <div className="row" role="group" aria-label={t('picking.boxesTitle')}>
        {boxes.map((_, index) => (
          <button key={index} type="button" aria-pressed={index === at} className={index === at ? 'primary' : undefined} onClick={() => setAt(index)}>
            {t('picking.box', { box: index + 1 })}
          </button>
        ))}
        <button
          type="button"
          disabled={box.size === 0 || rest.length === 0}
          onClick={() => {
            change([...now.current, new Map()]);
            setAt(boxes.length);
          }}
        >
          {t('picking.nextBox')}
        </button>
      </div>
      <h3>{t('picking.inBox', { box: at + 1 })}</h3>
      {box.size === 0 ? <p className="muted">{t('picking.emptyBox')}</p> : null}
      {box.size > 0 ? (
        <ul className="list">
          {lines
            .filter((line) => box.has(line.id))
            .map((line) => (
              <li key={line.id} className="row between">
                <span>
                  {line.item} <span className="small muted">{details(line)}</span>
                </span>
                <span className="row num">
                  {box.get(line.id)} {line.unit}
                  <button
                    type="button"
                    aria-label={t('documents.removeLine', { name: line.item })}
                    onClick={() => change(now.current.map((each, index) => (index === at ? new Map([...each].filter(([key]) => key !== line.id)) : each)))}
                  >
                    <X aria-hidden className="size-5" />
                  </button>
                </span>
              </li>
            ))}
        </ul>
      ) : null}
      {rest.length > 0 ? (
        <>
          <h3>{t('picking.notInBox')}</h3>
          <ul className="list">
            {rest.map(({ line, left }) => (
              <li key={line.id} className="row between">
                <span>
                  {line.item} <span className="small muted">{details(line)}</span>
                </span>
                <button type="button" aria-label={t('picking.packAllOf', { name: line.item })} onClick={() => put(line, left)}>
                  {t('picking.takeAll', { left })}
                </button>
              </li>
            ))}
          </ul>
          <div>
            <button
              type="button"
              onClick={() => {
                change(now.current.map((each, index) => (index === at ? rest.reduce((sum, { line, left }) => new Map(sum).set(line.id, plus(sum.get(line.id) ?? '0', left)), each) : each)));
                setAnswer({ ok: true, text: t('picking.restPacked', { box: at + 1 }) });
              }}
            >
              {t('picking.packRest', { box: at + 1 })}
            </button>
          </div>
        </>
      ) : (
        <p>{t('picking.allPacked')}</p>
      )}
      <ErrorNote error={error} />
      <div className="bar row">
        <button type="button" className="primary" disabled={busy || boxes.every((each) => each.size === 0)} onClick={() => void save()}>
          {t('picking.savePacking')}
        </button>
        <button type="button" onClick={props.onClose}>
          {t('app.cancel')}
        </button>
      </div>
    </section>
  );
}
