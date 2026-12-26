'use client';
import type { Setup, SetupStep } from '@erp/shared';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useCompany } from './company.tsx';

/** Where each step is done. The first one is a form on the page itself. */
export const STEP_PAGES: Record<SetupStep, { page: string; importKind?: string }> = {
  company: { page: 'start' },
  items: { page: 'items', importKind: 'items' },
  customers: { page: 'customers', importKind: 'customers' },
  opening: { page: 'opening', importKind: 'customer_dues' },
  stock: { page: 'adjustments', importKind: 'opening_stock' },
  rates: { page: 'gst-rates' },
  team: { page: 'users' },
  invoice: { page: 'invoices/new' },
};

/** On the home page, until every step is done or the person hides it. */
export function SetupCard({ setup }: { setup: Setup }) {
  const t = useTranslations('start');
  const { company } = useCompany();
  const done = setup.steps.filter((step) => step.done).length;
  if (setup.hidden || done === setup.steps.length) return null;
  const next = setup.steps.find((step) => !step.done);
  return (
    <section className="panel stack tight">
      <h2>{t('title')}</h2>
      <p>{t('progress', { done, all: setup.steps.length })}</p>
      <div>
        <Link className="button primary" href={`/c/${company.id}/start`}>
          {next ? t(`steps.${next.key}.name`) : t('title')}
        </Link>
      </div>
    </section>
  );
}
