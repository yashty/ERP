'use client';
import type { Company, Permission } from '@erp/shared';
import { BookOpen, ChartColumn, ChevronsUpDown, CircleCheck, Factory, House, type LucideIcon, Package, Percent, Receipt, Settings, ShoppingBag, Users } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useParams, usePathname, useRouter } from 'next/navigation';
import { Fragment, type ReactNode, useEffect } from 'react';
import { Account } from '../../../components/account.tsx';
import { AccountNote, SupportNote } from '../../../components/account-note.tsx';
import { Bell } from '../../../components/bell.tsx';
import { CompanyContext, NAV } from '../../../components/company.tsx';
import { GlobalSearch } from '../../../components/search.tsx';
import { SessionGate } from '../../../components/session.tsx';
import { ErrorNote, Loading } from '../../../components/ui.tsx';
import { UnsentNote } from '../../../components/unsent.tsx';
import { useLoad } from '../../../lib/hooks.ts';

const SECTION_ICONS: Record<(typeof NAV)[number]['section'], LucideIcon> = {
  home: House,
  sales: Receipt,
  purchases: ShoppingBag,
  stock: Package,
  production: Factory,
  payroll: Users,
  accounts: BookOpen,
  gst: Percent,
  reports: ChartColumn,
  approvals: CircleCheck,
  settings: Settings,
};

function SectionIcon({ section }: { section: keyof typeof SECTION_ICONS }) {
  const Icon = SECTION_ICONS[section];
  return <Icon aria-hidden className="size-4" />;
}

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
  // Settings is in the account menu, not among the tabs.
  const settings = sections.find(({ section }) => section === 'settings')?.pages[0];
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
  const side = current !== undefined && current.pages.length > 1;
  return (
    <>
      <header className="top">
        <div className="top-row">
          <div className="brand">
            {/* The name beside it says where you are. */}
            <img src="/icon.svg" alt="" className="size-7" />
            <strong>{company?.name}</strong>
            <Link href="/companies" className="icon-link" aria-label={t('companies.switch')} title={t('companies.switch')}>
              <ChevronsUpDown aria-hidden className="size-4" />
            </Link>
          </div>
          {company ? <GlobalSearch companyId={companyId} /> : null}
          <div className="tools">
            {company ? <Bell companyId={companyId} /> : null}
            <Account {...(settings ? { settingsHref: `/c/${companyId}/${settings.key}`, inSettings: current?.section === 'settings' } : {})} />
          </div>
        </div>
        <nav aria-label={t('nav.menu')}>
          {sections.filter(({ section }) => section !== 'settings').map(({ section, pages }) => (
            <Link
              key={section}
              href={`/c/${companyId}/${pages[0]?.key}`}
              aria-current={current?.section === section ? 'true' : undefined}
            >
              <SectionIcon section={section} />
              {t(`nav.sections.${section}`)}
            </Link>
          ))}
        </nav>
      </header>
      <div className={side ? 'lg:grid lg:grid-cols-[220px_minmax(0,1fr)]' : undefined}>
        {side && current ? (
          <div className="border-b border-line bg-white lg:border-r lg:border-b-0">
            <nav
              aria-label={t(`nav.sections.${current.section}`)}
              className="flex gap-1 overflow-x-auto px-3 py-2 lg:sticky lg:top-0 lg:max-h-dvh lg:flex-col lg:overflow-y-auto lg:py-5"
            >
              {current.pages.map((page, at) => {
                const href = `/c/${companyId}/${page.key}`;
                const group = 'group' in page ? page.group : undefined;
                const before = current.pages[at - 1];
                const starts = group !== undefined && (before === undefined || !('group' in before) || before.group !== group);
                return (
                  <Fragment key={page.key}>
                    {starts ? (
                      // In the row on a phone, headings would only take room.
                      <h2 className="hidden px-3 pt-4 pb-1 text-[0.8125rem] font-semibold text-muted first:pt-0 lg:block">
                        {t(`nav.groups.${group}`)}
                      </h2>
                    ) : null}
                    <Link
                    href={href}
                    aria-current={`${path}/`.startsWith(`${href}/`) ? 'page' : undefined}
                    className="shrink-0 rounded-lg px-3 py-2 text-[0.9375rem] whitespace-nowrap text-muted no-underline hover:bg-hover hover:text-ink aria-[current]:bg-chosen aria-[current]:font-semibold aria-[current]:text-accent-dark"
                  >
                    {t(`nav.${'label' in page ? page.label : page.key}`)}
                    </Link>
                  </Fragment>
                );
              })}
            </nav>
          </div>
        ) : null}
        <main id="main" className="w-full min-w-0">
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
