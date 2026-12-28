'use client';
import type { Session } from '@erp/shared';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { Account } from '../../components/account.tsx';
import { SessionGate, useSession } from '../../components/session.tsx';
import { ErrorNote } from '../../components/ui.tsx';
import { useChange } from '../../lib/hooks.ts';

export default function CompaniesPage() {
  return (
    <SessionGate>
      <header className="top">
        <div className="top-row">
          <strong>ERP</strong>
          <div className="tools">
            <Account />
          </div>
        </div>
      </header>
      <Companies />
    </SessionGate>
  );
}

function Companies() {
  const t = useTranslations('companies');
  const router = useRouter();
  const { companies } = useSession();
  const [name, setName] = useState('');
  const { busy, error, run } = useChange();
  const create = async (event: FormEvent) => {
    event.preventDefault();
    const company = await run<Session['companies'][number]>('POST', '/companies', { name });
    if (company) router.push(`/c/${company.id}/start`);
  };
  return (
    <main id="main">
      <h1>{t('title')}</h1>
      {companies.length === 0 ? (
        <p>{t('empty')}</p>
      ) : (
        <ul className="list">
          {companies.map((company) => (
            <li key={company.id}>
              <Link href={`/c/${company.id}`}>{company.name}</Link>
            </li>
          ))}
        </ul>
      )}
      <form className="panel stack" onSubmit={(event) => void create(event)}>
        <h2>{t('new')}</h2>
        <label className="field">
          {t('name')}
          <input
            required
            minLength={2}
            maxLength={200}
            autoComplete="organization"
            autoFocus={companies.length === 0}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <ErrorNote error={error} />
        <div>
          <button type="submit" className="primary" disabled={busy}>
            {t('create')}
          </button>
        </div>
      </form>
    </main>
  );
}
