'use client';
import type { StatementGroup } from '@erp/shared';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { rupees } from '../lib/format.ts';
import { useCompany } from './company.tsx';

interface Pair {
  amount: string;
  previous: string;
}

/** Two columns of amounts, this time and a year before, used by the profit and loss and the balance sheet. */
export function StatementTable({ now, before, children }: { now: string; before: string; children: ReactNode }) {
  const t = useTranslations();
  return (
    <div className="scroll">
      <table className="statement">
        <thead>
          <tr>
            <th>{t('fields.account')}</th>
            <th className="num">{now}</th>
            <th className="num">{before}</th>
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export function Groups({ groups }: { groups: readonly StatementGroup[] }) {
  const t = useTranslations('chart');
  const { company } = useCompany();
  return groups
    .filter((group) => group.rows.length > 0)
    .map((group) => [
      <tr key={group.category}>
        <th colSpan={3}>{t(`categories.${group.category}`)}</th>
      </tr>,
      ...group.rows.map((row) => (
        <tr key={row.accountId}>
          <td>
            <Link href={`/c/${company.id}/ledger?accountId=${row.accountId}`}>{row.account}</Link>
          </td>
          <td className="num">{rupees(row.amount)}</td>
          <td className="num muted">{rupees(row.previous)}</td>
        </tr>
      )),
      <Sum key={`${group.category}-total`} label={t('totalOf', { name: t(`categories.${group.category}`) })} pair={{ amount: group.total, previous: group.previous }} />,
    ]);
}

export function Sum({ label, pair, strong }: { label: string; pair: Pair; strong?: boolean }) {
  return (
    <tr className={strong ? 'sum strong' : 'sum'}>
      <td>{label}</td>
      <td className="num">{rupees(pair.amount)}</td>
      <td className="num">{rupees(pair.previous)}</td>
    </tr>
  );
}
