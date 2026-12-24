'use client';
import type { Company, Permission } from '@erp/shared';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useParams, usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { Account } from '../../../components/account.tsx';
import { CompanyContext, NAV, SETTINGS_NAV } from '../../../components/company.tsx';
import { GlobalSearch } from '../../../components/search.tsx';
import { SessionGate } from '../../../components/session.tsx';
import { ErrorNote, Loading } from '../../../components/ui.tsx';
import { useLoad } from '../../../lib/hooks.ts';

export default function CompanyLayout({ children }: { children: ReactNode }) {
  return (
    <SessionGate>
      <Shell>{children}</Shell>
    </SessionGate>
  );
}

function Shell({ children }: { children: ReactNode }) {
  const t = useTranslations();
  const { companyId } = useParams<{ companyId: string }>();
  const path = usePathname();
  const { data: company, error, reload } = useLoad<Company>(`/companies/${companyId}`);
  const settings = SETTINGS_NAV.filter((item) => company?.permissions.includes(item.permission));
  const inSettings = settings.some((item) => path === `/c/${companyId}/${item.key}`);
  const can = (permission: Permission) => company?.permissions.includes(permission) ?? false;
  return (
    <>
      <header className="top">
        <div className="row between">
          <div className="row">
            <strong>{company?.name}</strong>
            <Link href="/companies" className="small">
              {t('companies.switch')}
            </Link>
          </div>
          {company ? <GlobalSearch companyId={companyId} /> : null}
          <Account />
        </div>
        <nav>
          {NAV.filter((item) => can(item.permission)).map((item) => {
            const href = `/c/${companyId}/${item.key}`;
            return (
              <Link key={item.key} href={href} aria-current={path === href ? 'page' : undefined}>
                {t(`nav.${item.key}`)}
              </Link>
            );
          })}
          {settings[0] ? (
            <Link href={`/c/${companyId}/${settings[0].key}`} aria-current={inSettings ? 'true' : undefined}>
              {t('nav.settings')}
            </Link>
          ) : null}
        </nav>
        {inSettings ? (
          <nav className="second" aria-label={t('nav.settings')}>
            {settings.map((item) => {
              const href = `/c/${companyId}/${item.key}`;
              return (
                <Link key={item.key} href={href} aria-current={path === href ? 'page' : undefined}>
                  {t(`nav.${'label' in item ? item.label : item.key}`)}
                </Link>
              );
            })}
          </nav>
        ) : null}
      </header>
      <main id="main">
        {company ? (
          <CompanyContext value={{ company, can, path: `/companies/${companyId}` }}>
            {children}
          </CompanyContext>
        ) : error ? (
          <ErrorNote error={error} onRetry={reload} />
        ) : (
          <Loading />
        )}
      </main>
    </>
  );
}
