'use client';
import type { Journal } from '@erp/shared';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { JournalDialog, JournalLines, JournalNotes, NewJournalDialog } from '../../../../components/journal.tsx';
import { RangePicker } from '../../../../components/pickers.tsx';
import { Done, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { presetRange, rupees, useFormat } from '../../../../lib/format.ts';
import { usePages } from '../../../../lib/hooks.ts';

export default function DayBookPage() {
  const t = useTranslations();
  const format = useFormat();
  const { path, can } = useCompany();
  const [range, setRange] = useState(() => presetRange('thisMonth'));
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<string>();
  const [message, setMessage] = useState<string>();
  const list = usePages<Journal>(`${path}/journals?${new URLSearchParams({ ...range })}`);
  return (
    <>
      <div className="row between">
        <h1>{t('nav.dayBook')}</h1>
        {can('journals.post') ? (
          <button type="button" className="primary" onClick={() => setAdding(true)}>
            <Plus aria-hidden className="size-4" />
            {t('journals.add')}
          </button>
        ) : null}
      </div>
      <Done>{message}</Done>
      <RangePicker value={range} start="thisMonth" onChange={setRange} />
      <ErrorNote error={list.error} onRetry={list.reload} />
      {!list.items && !list.error ? <Loading /> : null}
      {list.items?.length === 0 ? <p className="muted">{t('journals.empty')}</p> : null}
      {list.items?.length ? (
        <ul className="list">
          {list.items.map((journal) => (
            <li key={journal.id}>
              <details>
                <summary>
                  {format.date(journal.date)}, {t(`journals.sources.${journal.source}`)}{' '}
                  <span className="code">{journal.number}</span> <strong>₹{rupees(journal.total)}</strong>
                  {journal.reversedBy ? <span className="tag">{t('money.cancelled')}</span> : null}
                </summary>
                <div className="stack inside">
                  <JournalLines journal={journal} />
                  <JournalNotes journal={journal} />
                  <div>
                    <button type="button" onClick={() => setOpen(journal.id)}>
                      {t('masters.open')}
                    </button>
                  </div>
                </div>
              </details>
            </li>
          ))}
        </ul>
      ) : null}
      {list.more ? (
        <div>
          <button type="button" onClick={list.more}>
            {t('masters.more')}
          </button>
        </div>
      ) : null}
      {adding ? (
        <NewJournalDialog
          onClose={() => setAdding(false)}
          onDone={(result) => {
            setAdding(false);
            setMessage(result.status === 'posted' ? t('money.saved', { number: result.number ?? '' }) : t('money.sent'));
            list.reload();
          }}
        />
      ) : null}
      {open ? (
        <JournalDialog
          id={open}
          onClose={() => setOpen(undefined)}
          onChanged={() => {
            setOpen(undefined);
            list.reload();
          }}
        />
      ) : null}
    </>
  );
}
