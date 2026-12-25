'use client';
import type { Company, Permission } from '@erp/shared';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useParams, usePathname, useRouter } from 'next/navigation';
import { type ReactNode, useEffect } from 'react';
import { Account } from '../../../components/account.tsx';
import { AccountNote, SupportNote } from '../../../components/account-note.tsx';
import { Bell } from '../../../components/bell.tsx';
import { CompanyContext, NAV } from '../../../components/company.tsx';
import { GlobalSearch } from '../../../components/search.tsx';
import { SessionGate } from '../../../components/session.tsx';
import { ErrorNote, Loading } from '../../../components/ui.tsx';
import { UnsentNote } from '../../../components/unsent.tsx';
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
  const { data: company, error, reload } = useLoad<Company>(`/companies/${companyId}`, { keep: true });
  const can = (permission: Permission) => company?.permissions.includes(permission) ?? false;
  const sections = NAV.map(({ section, pages }) => ({
    section,
    pages: pages.filter(
      (page) =>
        company &&
        (page.permission === null || can(page.permission)) &&
        !('part' in page && !company.parts.includes(page.part)) &&
        !(page.key === 'billing' && company.account.state === 'off'),
    ),
  })).filter(({ pages }) => pages.length > 0);
  const router = useRouter();
  const sells = can('invoices.create');
  useEffect(() => {
    if (!sells) return;
    // By place on the keyboard: with Alt held, the letter differs between systems.
    const jump = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.code !== 'KeyN' || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      router.push(`/c/${companyId}/invoices/new`);
    };
    document.addEventListener('keydown', jump);
    return () => document.removeEventListener('keydown', jump);
  }, [sells, companyId, router]);
  const current = sections.find(({ pages }) => pages.some((page) => `${path}/`.startsWith(`/c/${companyId}/${page.key}/`)));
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
          <div className="row">
            {company ? <Bell companyId={companyId} /> : null}
            <Account />
          </div>
        </div>
        <nav aria-label={t('nav.menu')}>
          {sections.map(({ section, pages }) => (
            <Link
              key={section}
              href={`/c/${companyId}/${pages[0]?.key}`}
              aria-current={current?.section === section ? 'true' : undefined}
            >
              {t(`nav.sections.${section}`)}
            </Link>
          ))}
        </nav>
        {current && current.pages.length > 1 ? (
          <nav className="second" aria-label={t(`nav.sections.${current.section}`)}>
            {current.pages.map((page) => {
              const href = `/c/${companyId}/${page.key}`;
              return (
                <Link key={page.key} href={href} aria-current={`${path}/`.startsWith(`${href}/`) ? 'page' : undefined}>
                  {t(`nav.${'label' in page ? page.label : page.key}`)}
                </Link>
              );
            })}
          </nav>
        ) : null}
      </header>
      <main id="main">
        {company ? (
          <CompanyContext value={{ company, can, path: `/companies/${companyId}` }}>
            <SupportNote />
            <AccountNote />
            <UnsentNote />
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
