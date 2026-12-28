'use client';
import type { Company, Permission } from '@erp/shared';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useParams, usePathname, useRouter } from 'next/navigation';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Account } from '../../../components/account.tsx';
import { AccountNote, SupportNote } from '../../../components/account-note.tsx';
import { Bell } from '../../../components/bell.tsx';
import { CompanyContext, NAV } from '../../../components/company.tsx';
import { GlobalSearch } from '../../../components/search.tsx';
import { SessionGate } from '../../../components/session.tsx';
import { SideMenu, useWide } from '../../../components/side-menu.tsx';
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
  const wide = useWide();
  const [open, setMenuOpen] = useState(false);
  // A window that grows wide shows the menu at the side, so nothing stays open over the page.
  const menuOpen = open && !wide;
  const menuButton = useRef<HTMLButtonElement>(null);
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  // Back to the button that opened the menu, once the page behind it can be used again.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !menuOpen) menuButton.current?.focus();
    wasOpen.current = menuOpen;
  }, [menuOpen]);
  const switcher = (
    <Link href="/companies" className="small">
      {t('companies.switch')}
    </Link>
  );
  return (
    <>
      <header className="top app-header" inert={menuOpen}>
        <div className="row between">
          <div className="row">
            <button
              type="button"
              ref={menuButton}
              className="menu-button"
              aria-expanded={menuOpen}
              aria-controls="side-menu"
              onClick={() => setMenuOpen(true)}
            >
              <span aria-hidden>☰</span>
              {t('nav.menu')}
            </button>
            <strong>{company?.name}</strong>
            {wide ? switcher : null}
          </div>
          {company ? <GlobalSearch companyId={companyId} /> : null}
          <div className="row">
            {company ? <Bell companyId={companyId} /> : null}
            {wide ? <Account /> : null}
          </div>
        </div>
      </header>
      <div className="shell">
        <SideMenu
          companyId={companyId}
          sections={sections}
          path={path}
          open={menuOpen}
          onClose={closeMenu}
          foot={
            wide ? null : (
              <>
                {switcher}
                <Account />
              </>
            )
          }
        />
        <main id="main" inert={menuOpen}>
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
      </div>
    </>
  );
}
