'use client';
import { type Expiring, todayInIndia } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { ErrorNote, Loading } from '../../../../components/ui.tsx';
import { useFormat } from '../../../../lib/format.ts';
import { useLoad } from '../../../../lib/hooks.ts';

const DAYS = [30, 90, 180, 365] as const;

export default function ExpiringPage() {
  const t = useTranslations();
  const format = useFormat();
  const { path } = useCompany();
  const [days, setDays] = useState(90);
  const { data, error, reload } = useLoad<Expiring>(`${path}/stock/expiring?days=${days}`);
  const today = todayInIndia();
  return (
    <>
      <h1>{t('nav.expiring')}</h1>
      <label className="row">
        {t('stock.days')}
        <select value={days} onChange={(event) => setDays(Number(event.target.value))}>
          {DAYS.map((value) => (
            <option key={value} value={value}>
              {t('stock.withinDays', { days: value })}
            </option>
          ))}
        </select>
      </label>
      <ErrorNote error={error} onRetry={reload} />
      {!data && !error ? <Loading /> : null}
      {data?.length === 0 ? <p className="muted">{t('stock.noneExpiring')}</p> : null}
      {data?.length ? (
        <div className="scroll">
          <table className="cards">
            <thead>
              <tr>
                <th>{t('documents.item')}</th>
                <th>{t('fields.batch')}</th>
                <th>{t('fields.expiryDate')}</th>
                <th>{t('fields.warehouse')}</th>
                <th className="num">{t('fields.quantity')}</th>
              </tr>
            </thead>
            <tbody>
              {data.map((row) => (
                <tr key={`${row.itemId}${row.batch}${row.warehouse}`}>
                  <td>{row.item}</td>
                  <td data-label={t('fields.batch')}>{row.batch}</td>
                  <td data-label={t('fields.expiryDate')}>
                    <span>
                      {format.date(row.expiryDate)} {row.expiryDate < today ? <span className="tag">{t('stock.expired')}</span> : null}
                    </span>
                  </td>
                  <td data-label={t('fields.warehouse')}>{row.warehouse}</td>
                  <td className="num" data-label={t('fields.quantity')}>
                    {row.quantity} {row.unit}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </>
  );
}
