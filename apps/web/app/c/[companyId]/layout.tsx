'use client';
import type { Company, Permission } from '@erp/shared';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useParams, usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { Account } from '../../../components/account.tsx';
import { CompanyContext, NAV } from '../../../components/company.tsx';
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
        </nav>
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
