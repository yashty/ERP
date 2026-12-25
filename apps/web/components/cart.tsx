'use client';
import { type CartLine, type Offer, type Offers, type PricedCart, quantitySchema } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { type ApiError, toApiError } from '../lib/api.ts';
import { readDraft, writeDraft } from '../lib/drafts.ts';
import { rupees } from '../lib/format.ts';
import type { Wanted } from '../lib/offline.ts';
import { LinesTable, Totals } from './documents.tsx';
import { ErrorNote, Loading } from './ui.tsx';

const isWanted = (value: unknown): value is Wanted[] => Array.isArray(value) && value.every((line) => typeof (line as Wanted | null)?.itemId === 'string');
const cartOf = (lines: readonly Wanted[]): CartLine[] => lines.map(({ itemId, unitId, quantity }) => ({ itemId, unitId, quantity }));

/**
 * Ordering on a phone, in two steps: say how many, then look at prices and send. Everything about
 * money comes from the outside in the second step.
 */
export function Cart(props: {
  /** Where the unfinished order is kept in this browser. */
  draftKey: string;
  start?: Wanted[] | undefined;
  find: (q: string) => Promise<Offers>;
  price: (lines: CartLine[]) => Promise<PricedCart>;
  /** `id` stays the same when the same order is sent again. */
  send: (order: { id: string; notes: string; lines: CartLine[] }, shown: { lines: Wanted[]; total: string }) => Promise<void>;
  sendLabel: string;
}) {
  const t = useTranslations();
  const [lines, setLines] = useState<Wanted[]>(() => {
    const kept = props.start ?? readDraft(props.draftKey);
    return isWanted(kept) ? kept : [];
  });
  const [text, setText] = useState('');
  const [found, setFound] = useState<Offers>();
  const [error, setError] = useState<ApiError>();
  const [checked, setChecked] = useState<{ id: string; cart: PricedCart }>();
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const top = useRef<HTMLHeadingElement>(null);
  const find = useRef(props.find);
  useEffect(() => {
    find.current = props.find;
  });
  useEffect(() => {
    let current = true;
    const timer = setTimeout(
      () => {
        find.current(text.trim()).then(
          (offers) => {
            if (!current) return;
            setError(undefined);
            setFound(offers);
          },
          (e: unknown) => current && setError(toApiError(e)),
        );
      },
      text ? 350 : 0,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [text]);
  useEffect(() => writeDraft(props.draftKey, lines.length > 0 ? lines : null), [props.draftKey, lines]);
  const step = checked !== undefined;
  useEffect(() => {
    if (step) top.current?.focus();
  }, [step]);

  const ready = lines.filter((line) => quantitySchema.safeParse(line.quantity).success);
  const change = (item: Offer, part: Partial<Wanted>) =>
    setLines((all) => {
      const before = all.find((line) => line.itemId === item.itemId);
      const next = { itemId: item.itemId, name: item.name, unitId: item.units[0]?.unitId ?? '', unit: item.units[0]?.code ?? '', quantity: '', ...before, ...part };
      const rest = before ? all.map((line) => (line === before ? next : line)) : [...all, next];
      return rest.filter((line) => line !== next || line.quantity !== '' || before?.quantity !== '');
    });
  const attempt = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await work();
    } catch (e) {
      setError(toApiError(e));
    } finally {
      setBusy(false);
    }
  };
  const check = () => attempt(async () => setChecked({ id: crypto.randomUUID(), cart: await props.price(cartOf(ready)) }));
  const send = ({ id, cart }: { id: string; cart: PricedCart }) =>
    attempt(async () => {
      await props.send({ id, notes, lines: cartOf(ready) }, { lines: ready, total: cart.total });
      setLines([]);
      writeDraft(props.draftKey, null);
    });

  // "lines.2.itemId": the third of the lines that were sent cannot be ordered like this.
  const wrong = error?.code === 'validation_failed' ? ready[Number(/^lines\.(\d+)/.exec(error.fields[0]?.path ?? '')?.[1] ?? -1)] : undefined;
  const problem = wrong ? (
    <div className="note error" role="alert">
      <p>{t(error?.fields[0]?.path.endsWith('.quantity') ? 'shop.wrongQuantity' : 'shop.gone', { name: wrong.name })}</p>
      <button
        type="button"
        onClick={() => {
          setLines((all) => all.filter((line) => line.itemId !== wrong.itemId));
          setError(undefined);
          setChecked(undefined);
        }}
      >
        {t('masters.remove')}
      </button>
    </div>
  ) : (
    <ErrorNote error={error} />
  );

  if (checked) {
    return (
      <div className="stack">
        <h2 ref={top} tabIndex={-1}>
          {t('shop.check')}
        </h2>
        <LinesTable
          lines={checked.cart.lines.map((line, index) => ({ ...line, id: String(index) }))}
          name={(line) => line.item}
          columns={[
            { label: t('fields.quantity'), cell: (line) => `${line.quantity} ${line.unit}` },
            { label: t('fields.price'), cell: (line) => (line.free ? t('documents.free') : rupees(line.price)) },
            { label: t('fields.discountPercent'), cell: (line) => line.discount },
            { label: t('fields.amount'), cell: (line) => rupees(line.amount) },
          ]}
        />
        <Totals rows={[[t('shop.beforeGst'), checked.cart.total]]} />
        <label className="field">
          {t('shop.note')}
          <input maxLength={500} value={notes} onChange={(event) => setNotes(event.target.value)} />
        </label>
        {problem}
        <div className="bar row between">
          <button type="button" onClick={() => setChecked(undefined)}>
            {t('shop.back')}
          </button>
          <button type="button" className="primary" disabled={busy} onClick={() => void send(checked)}>
            {props.sendLabel}
          </button>
        </div>
      </div>
    );
  }
  // Goods chosen before stay in sight, also when the search shows others.
  const shown = found?.items ?? [];
  const others = lines.filter((line) => !shown.some((item) => item.itemId === line.itemId));
  return (
    <div className="stack">
      <input type="search" aria-label={t('shop.find')} placeholder={t('shop.find')} value={text} onChange={(event) => setText(event.target.value)} />
      {others.length > 0 ? (
        <ul className="list">
          {others.map((line) => (
            <li key={line.itemId} className="row between">
              <span>
                {line.name}: {line.quantity} {line.unit}
              </span>
              <button type="button" className="link" onClick={() => setLines((all) => all.filter((l) => l.itemId !== line.itemId))}>
                {t('masters.remove')}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {!found && !error ? <Loading /> : null}
      {found && shown.length === 0 ? <p className="muted">{t('masters.none')}</p> : null}
      <ul className="list">
        {shown.map((item) => (
          <li key={item.itemId}>
            <OfferRow item={item} line={lines.find((line) => line.itemId === item.itemId)} onChange={(part) => change(item, part)} />
          </li>
        ))}
      </ul>
      {found?.more ? <p className="muted">{t('shop.more')}</p> : null}
      {problem}
      <div className="bar row between">
        <span>{t('shop.count', { count: ready.length })}</span>
        <button type="button" className="primary" disabled={busy || ready.length === 0} onClick={() => void check()}>
          {t('shop.toCheck')}
        </button>
      </div>
    </div>
  );
}

function OfferRow({ item, line, onChange }: { item: Offer; line: Wanted | undefined; onChange: (part: Partial<Wanted>) => void }) {
  const t = useTranslations();
  const [first] = item.units;
  const unit = item.units.find(({ unitId }) => unitId === line?.unitId) ?? first;
  const quantity = line?.quantity ?? '';
  const add = (by: number) => {
    const next = Math.max(0, (Number(quantity) || 0) + by);
    onChange({ quantity: next === 0 ? '' : String(Number(next.toFixed(3))) });
  };
  return (
    <div className="stack tight">
      <div className="row between">
        <strong>{item.name}</strong>
        <span className="code">{t('shop.each', { price: rupees(unit?.price ?? '0'), unit: unit?.code ?? '' })}</span>
      </div>
      {item.schemes.map((scheme) => {
        const { buyQuantity: buy, freeQuantity, freeItem, freeUnit, discount } = scheme;
        const code = first?.code ?? '';
        return (
          <span key={`${buy}-${freeItem ?? ''}-${discount ?? ''}`} className="small offer">
            {discount !== null
              ? t('schemes.offerDiscount', { buy, unit: code, discount })
              : freeItem === null
                ? t('schemes.offerSame', { buy, unit: code, free: freeQuantity ?? '' })
                : t('schemes.offerOther', { buy, unit: code, free: freeQuantity ?? '', freeUnit: freeUnit ?? '', item: freeItem })}
          </span>
        );
      })}
      <div className="row between">
        <span className="small muted">{item.inStock ? null : t('shop.out')}</span>
        <div className="row stepper">
          {item.units.length > 1 ? (
            <select
              aria-label={t('documents.of', { field: t('fields.unit'), name: item.name })}
              value={unit?.unitId}
              onChange={(event) => {
                const next = item.units.find(({ unitId }) => unitId === event.target.value);
                if (next) onChange({ unitId: next.unitId, unit: next.code });
              }}
            >
              {item.units.map(({ unitId, code }) => (
                <option key={unitId} value={unitId}>
                  {code}
                </option>
              ))}
            </select>
          ) : null}
          <button type="button" aria-label={t('shop.less', { name: item.name })} disabled={quantity === ''} onClick={() => add(-1)}>
            −
          </button>
          <input
            className="num"
            inputMode="decimal"
            autoComplete="off"
            aria-label={t('documents.of', { field: t('fields.quantity'), name: item.name })}
            value={quantity}
            onChange={(event) => onChange({ quantity: event.target.value.replace(',', '.').trim() })}
          />
          <button type="button" aria-label={t('shop.plus', { name: item.name })} onClick={() => add(1)}>
            +
          </button>
        </div>
      </div>
    </div>
  );
}
