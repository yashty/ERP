'use client';
import type { Home } from '@erp/shared';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type ReactNode, useEffect } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { SetupCard } from '../../../../components/setup.tsx';
import { ErrorNote, Loading } from '../../../../components/ui.tsx';
import { rupees } from '../../../../lib/format.ts';
import { useLoad } from '../../../../lib/hooks.ts';

export default function HomePage() {
  const t = useTranslations();
  const { path, company, can } = useCompany();
  const router = useRouter();
  // Someone who only takes orders starts there.
  const onlyField = can('field.order') && !can('sales_orders.view');
  useEffect(() => {
    if (onlyField) router.replace(`/c/${company.id}/field`);
  }, [onlyField, router, company.id]);
  const { data, error, reload } = useLoad<Home>(onlyField ? null : `${path}/home`);
  if (!data) return error ? <ErrorNote error={error} onRetry={reload} /> : <Loading />;
  const tasks = [
    { key: 'approvals', page: 'approvals', count: data.approvals },
    { key: 'failedEDocuments', page: 'e-documents', count: data.failedEDocuments ?? 0 },
    { key: 'chequesToDeposit', page: 'cheques-received', count: data.chequesToDeposit ?? 0 },
    { key: 'chequesFalling', page: 'cheques-issued', count: data.chequesFalling ?? 0 },
    { key: 'jobWorkFalling', page: 'job-work', count: data.jobWorkFalling ?? 0 },
    { key: 'selfInvoicesDue', page: 'self-invoices', count: data.selfInvoicesDue ?? 0 },
    { key: 'selfInvoiceNumbers', page: 'self-invoices', count: data.selfInvoiceNumbers ?? 0 },
    { key: 'smallSuppliersFalling', page: 'small-suppliers', count: data.smallSuppliersFalling ?? 0 },
    { key: 'lowStock', page: 'reorder', count: data.lowStock ?? 0 },
  ] as const;
  const open = tasks.filter((task) => task.count > 0);
  return (
    <>
      <div className="row between">
        <h1>{t('nav.home')}</h1>
        {can('invoices.create') ? (
          <Link className="button primary" href={`/c/${company.id}/invoices/new`}>
            <Plus aria-hidden className="size-4" />
            {t('sales.newInvoice')}
          </Link>
        ) : null}
      </div>
      {data.setup ? <SetupCard setup={data.setup} /> : null}
      <dl className="facts">
        {data.sales ? (
          <>
            <Fact label={t('home.salesToday')} page="invoices">{data.sales.today}</Fact>
            <Fact label={t('home.salesMonth')} page="reports" note={t('home.lastMonth', { amount: rupees(data.sales.lastMonth) })}>
              {data.sales.month}
            </Fact>
          </>
        ) : null}
        {data.receivable ? (
          <Fact label={t('home.receivable')} page="customer-dues" note={t('home.overdue', { amount: rupees(data.receivable.overdue) })}>
            {data.receivable.total}
          </Fact>
        ) : null}
        {data.payable ? (
          <Fact label={t('home.payable')} page="supplier-dues" note={t('home.dueSoon', { amount: rupees(data.payable.dueSoon) })}>
            {data.payable.total}
          </Fact>
        ) : null}
        {data.money ? (
          <Fact label={t('home.bank')} page="bank" note={t('home.cash', { amount: rupees(data.money.cash) })}>
            {data.money.bank}
          </Fact>
        ) : null}
      </dl>
      <section className="stack tight">
        <h2>{t('home.toDo')}</h2>
        {open.length === 0 ? <p className="muted">{t('home.nothing')}</p> : null}
        <ul className="list">
          {open.map(({ key, page, count }) => (
            <li key={key}>
              <Link href={`/c/${company.id}/${page}`}>{t(`home.${key}`, { count })}</Link>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

function Fact({ label, page, note, children }: { label: string; page: string; note?: string; children: string }): ReactNode {
  const { company } = useCompany();
  return (
    <div>
      <dt>
        <Link href={`/c/${company.id}/${page}`}>{label}</Link>
      </dt>
      <dd>₹{rupees(children)}</dd>
      {note ? <dd className="note-line">{note}</dd> : null}
    </div>
  );
}
