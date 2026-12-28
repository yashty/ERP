'use client';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { Fragment, type ReactNode, useEffect, useRef, useSyncExternalStore } from 'react';
import type { NAV } from './company.tsx';

/** The same width is in globals.css. */
const WIDE = '(min-width: 1024px)';

function watch(changed: () => void) {
  const query = window.matchMedia(WIDE);
  query.addEventListener('change', changed);
  return () => query.removeEventListener('change', changed);
}

/** Whether the menu has room beside the page. */
export function useWide(): boolean {
  return useSyncExternalStore(
    watch,
    () => window.matchMedia(WIDE).matches,
    () => true,
  );
}

interface Props {
  companyId: string;
  /** The sections and pages this person may open. */
  sections: readonly { section: (typeof NAV)[number]['section']; pages: readonly (typeof NAV)[number]['pages'][number][] }[];
  path: string;
  /** Narrow screens only: the menu is over the page. */
  open: boolean;
  onClose: () => void;
  /** What else a narrow screen keeps in the menu. */
  foot: ReactNode;
}

export function SideMenu({ companyId, sections, path, open, onClose, foot }: Props) {
  const t = useTranslations();
  const menu = useRef<HTMLDivElement>(null);
  const href = (key: string) => `/c/${companyId}/${key}`;
  const isAt = (key: string) => `${path}/`.startsWith(`${href(key)}/`);
  const current = sections.find(({ pages }) => pages.some((page) => isAt(page.key)));

  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector('a')?.focus();
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector('dialog[open]')) onClose();
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [open, onClose]);

  return (
    <>
      {open ? <button type="button" className="scrim" aria-label={t('nav.closeMenu')} tabIndex={-1} onClick={onClose} /> : null}
      <div id="side-menu" ref={menu} className={open ? 'side open' : 'side'}>
        <div className="side-scroll">
          <nav className="sections" aria-label={t('nav.menu')}>
            {sections.map(({ section, pages }) => (
              <Link
                key={section}
                href={href(pages[0]?.key ?? '')}
                aria-current={current?.section === section ? 'true' : undefined}
                // With more pages to pick from, the menu stays open.
                onClick={pages.length === 1 ? onClose : undefined}
              >
                {t(`nav.sections.${section}`)}
              </Link>
            ))}
          </nav>
          {current && current.pages.length > 1 ? (
            <nav className="pages" aria-label={t(`nav.sections.${current.section}`)}>
              {current.pages.map((page, index) => {
                const group = 'group' in page ? page.group : undefined;
                const before = current.pages[index - 1];
                return (
                  <Fragment key={page.key}>
                    {group && !(before && 'group' in before && before.group === group) ? <h2>{t(`nav.groups.${group}`)}</h2> : null}
                    <Link href={href(page.key)} aria-current={isAt(page.key) ? 'page' : undefined} onClick={onClose}>
                      {t(`nav.${'label' in page ? page.label : page.key}`)}
                    </Link>
                  </Fragment>
                );
              })}
            </nav>
          ) : null}
        </div>
        {foot ? <div className="side-foot">{foot}</div> : null}
      </div>
    </>
  );
}
