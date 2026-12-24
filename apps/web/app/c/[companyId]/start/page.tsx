'use client';
import type { CompanyDetails, OpeningStatus, Setup, SetupStep } from '@erp/shared';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { DetailsForm } from '../../../../components/company-details.tsx';
import { STEP_PAGES } from '../../../../components/setup.tsx';
import { Done, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { useChange, useLoad } from '../../../../lib/hooks.ts';

/** A new company, one step at a time. Any step can be left for later. */
export default function StartPage() {
  const t = useTranslations('start');
  const router = useRouter();
  const { path, company } = useCompany();
  const { data, error, reload } = useLoad<Setup>(`${path}/setup`);
  const { busy, error: failed, run } = useChange();
  const [chosen, setChosen] = useState<SetupStep>();
  if (!data) return error ? <ErrorNote error={error} onRetry={reload} /> : <Loading />;
  const open = chosen ?? data.steps.find((step) => !step.done)?.key;
  const after = (key: SetupStep) => {
    const place = data.steps.findIndex((step) => step.key === key);
    return data.steps.slice(place + 1).find((step) => !step.done)?.key;
  };
  const hide = async () => {
    if (await run('PUT', `${path}/setup`, { hidden: true })) router.push(`/c/${company.id}/home`);
  };
  return (
    <>
      <h1>{t('title')}</h1>
      <p>{t('help')}</p>
      {data.steps.every((step) => step.done) ? <Done>{t('allDone')}</Done> : null}
      <ol className="steps">
        {data.steps.map(({ key, done }) => (
          <li key={key} className={done ? 'panel done' : 'panel'}>
            <button type="button" className="link" aria-expanded={open === key} onClick={() => setChosen(key)}>
              {t(`steps.${key}.name`)}
            </button>
            {done ? <span className="tag">{t('done')}</span> : null}
            {open === key ? (
              <div className="stack inside">
                <p>{t(`steps.${key}.why`)}</p>
                {key === 'company' ? <CompanyStep onDone={() => { setChosen(after('company')); reload(); }} /> : <StepLinks step={key} />}
                {done || !after(key) ? null : (
                  <div>
                    <button type="button" className="link" onClick={() => setChosen(after(key))}>
                      {t('later')}
                    </button>
                  </div>
                )}
              </div>
            ) : null}
          </li>
        ))}
      </ol>
      <ErrorNote error={failed} />
      <div>
        <button type="button" disabled={busy} onClick={() => void hide()}>
          {t('hide')}
        </button>
      </div>
    </>
  );
}

function StepLinks({ step }: { step: SetupStep }) {
  const t = useTranslations('start');
  const { company } = useCompany();
  const { page, importKind } = STEP_PAGES[step];
  return (
    <div className="row">
      {importKind ? (
        <Link className="button primary" href={`/c/${company.id}/import?kind=${importKind}`}>
          {t('fromExcel')}
        </Link>
      ) : null}
      <Link className={importKind ? 'button' : 'button primary'} href={`/c/${company.id}/${page}`}>
        {t(importKind ? 'byHand' : 'open')}
      </Link>
    </div>
  );
}

function CompanyStep({ onDone }: { onDone: () => void }) {
  const { path } = useCompany();
  const { data, error, reload } = useLoad<CompanyDetails>(`${path}/details`);
  if (!data) return error ? <ErrorNote error={error} onRetry={reload} /> : <Loading />;
  return (
    <>
      <BooksStart />
      <DetailsForm key={data.rowVersion} details={data} onDone={onDone} />
    </>
  );
}

/** The day the books start. It can move only while there are no entries. */
function BooksStart() {
  const t = useTranslations();
  const { path } = useCompany();
  const { data, reload } = useLoad<OpeningStatus>(`${path}/opening`);
  const { busy, error, run } = useChange();
  const [date, setDate] = useState<string>();
  if (!data?.canMoveStart) return null;
  const value = date ?? data.booksFrom;
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (await run('PUT', `${path}/opening/start`, { booksFrom: value, rowVersion: data.rowVersion })) reload();
  };
  return (
    <form className="stack tight" onSubmit={(event) => void save(event)}>
      <label className="row">
        {t('start.booksFrom')}
        <input type="date" required value={value} onChange={(event) => setDate(event.target.value)} />
        {value === data.booksFrom ? null : (
          <button type="submit" disabled={busy || !value}>
            {t('app.save')}
          </button>
        )}
      </label>
      <p className="small muted">{t('start.booksFromHelp')}</p>
      <ErrorNote error={error} />
    </form>
  );
}
