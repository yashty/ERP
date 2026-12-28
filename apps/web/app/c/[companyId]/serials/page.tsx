'use client';
import { type Item, type MissingSerials, openingSerialsSchema, type SerialList, todayInIndia } from '@erp/shared';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { type FormEvent, useRef, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { Field, TextField, useForm } from '../../../../components/form.tsx';
import { SuggestBox } from '../../../../components/search.tsx';
import { numbersIn, SERIAL_PAGES } from '../../../../components/serials.tsx';
import { Dialog, Done, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { api } from '../../../../lib/api.ts';
import { useFormat } from '../../../../lib/format.ts';
import { useChange, useLoad } from '../../../../lib/hooks.ts';

export default function SerialsPage() {
  const t = useTranslations();
  const format = useFormat();
  const { path, can, company } = useCompany();
  const [q, setQ] = useState('');
  const found = useLoad<SerialList>(`${path}/serials?q=${encodeURIComponent(q.trim())}`);
  const missing = useLoad<MissingSerials>(`${path}/serials/missing`);
  const [adding, setAdding] = useState(false);
  const [message, setMessage] = useState<string>();
  const day = (date: string | null) => (date ? format.date(date) : '');
  return (
    <>
      <div className="row between">
        <h1>{t('nav.serials')}</h1>
        {can('stock.adjust') ? (
          <button type="button" onClick={() => setAdding(true)}>
            {t('serials.opening')}
          </button>
        ) : null}
      </div>
      <p className="muted">{t('serials.help')}</p>
      <Done>{message}</Done>
      <TextField name="findSerial" value={q} maxLength={60} onText={setQ} />
      <ErrorNote error={found.error} onRetry={found.reload} />
      {q.trim() && found.data?.length === 0 ? <p className="muted">{t('serials.none')}</p> : null}
      <ul className="list">
        {(found.data ?? []).map((piece) => (
          <li key={`${piece.itemId}${piece.serial}`}>
            <strong className="code">{piece.serial}</strong> {piece.item} <span className="tag">{t(`serials.${piece.state}`)}</span>
            <div className="small">
              {piece.supplier ? <div>{t('serials.from', { name: piece.supplier, number: piece.boughtNumber ?? '', date: day(piece.boughtOn) })}</div> : null}
              {piece.customer ? <div>{t('serials.to', { name: piece.customer, number: piece.soldNumber ?? '', date: day(piece.soldOn) })}</div> : null}
              {piece.warrantyUntil ? (
                <div>
                  <strong>{t(piece.warrantyUntil >= todayInIndia() ? 'serials.warranty' : 'serials.over', { date: day(piece.warrantyUntil) })}</strong>
                </div>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
      <h2>{t('serials.missing')}</h2>
      {!missing.data ? (
        missing.error ? <ErrorNote error={missing.error} onRetry={missing.reload} /> : <Loading />
      ) : (
        <ul className="list">
          {missing.data.map((row) => (
            <li key={`${row.recordId}${row.item}`} className="row between">
              <Link href={`/c/${company.id}/${SERIAL_PAGES[row.recordType].page}?open=${row.recordId}`}>
                {t(`serials.records.${row.recordType}`)} {row.number}
              </Link>
              <span className="small muted">{format.date(row.date)}</span>
              <span>{t('serials.missingRow', { count: row.missing, item: row.item })}</span>
            </li>
          ))}
        </ul>
      )}
      {adding ? (
        <OpeningDialog
          onClose={() => setAdding(false)}
          onDone={() => {
            setAdding(false);
            setMessage(t('serials.saved'));
            found.reload();
          }}
        />
      ) : null}
    </>
  );
}

function OpeningDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const items = useRef(new Map<string, string>());
  const { values, set, wrong, check } = useForm({ item: null as { id: string; name: string } | null, serials: '' });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = { itemId: values.item?.id, serials: numbersIn(values.serials) };
    if (!check(openingSerialsSchema, input)) return;
    if (await run('POST', `${path}/serials/opening`, input)) onDone();
  };
  return (
    <Dialog title={t('serials.opening')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <p className="muted">{t('serials.openingHelp')}</p>
        <SuggestBox
          label={t('documents.addItem')}
          find={async (text) => {
            const page = await api<{ items: Item[] }>(`${path}/items?${new URLSearchParams({ q: text, limit: '8' })}`);
            const tracked = page.items.filter((item) => item.trackSerial);
            for (const item of tracked) items.current.set(item.id, item.name);
            return tracked.map((item) => ({ kind: 'item' as const, id: item.id, name: item.name, detail: item.sku ?? '' }));
          }}
          onPick={({ id }) => set({ item: { id, name: items.current.get(id) ?? '' } })}
        />
        {values.item ? <strong>{values.item.name}</strong> : wrong.has('itemId') ? <p className="hint-error">{t('documents.noLines')}</p> : null}
        <Field name="serialNumbers" wrong={[...wrong].some((at) => at.startsWith('serials'))} note={t('serials.scan')}>
          {(control) => <textarea {...control} rows={8} value={values.serials} onChange={(event) => set({ serials: event.target.value })} />}
        </Field>
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}
