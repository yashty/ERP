'use client';
import type { ReorderList } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { draftsFrom } from '../../../../components/item-lines.tsx';
import { LowInWarehouses } from '../../../../components/low-in-warehouses.tsx';
import { OrderDialog, type OrderStart } from '../../../../components/purchases.tsx';
import { Done, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { type ApiError, toApiError } from '../../../../lib/api.ts';
import { useLoad } from '../../../../lib/hooks.ts';

export default function ReorderPage() {
  const t = useTranslations();
  const { path, can } = useCompany();
  const { data, error, reload } = useLoad<ReorderList>(`${path}/reorder`);
  const [start, setStart] = useState<OrderStart>();
  const [message, setMessage] = useState<string>();
  const [failed, setFailed] = useState<ApiError>();
  const suppliers = new Map((data ?? []).map((row) => [row.lastSupplier?.id, row.lastSupplier?.name]));
  const order = async (supplierId: string | undefined) => {
    const rows = (data ?? []).filter((row) => row.lastSupplier?.id === supplierId);
    setFailed(undefined);
    try {
      const lines = await draftsFrom(
        path,
        rows.map((row) => ({ id: row.itemId, itemId: row.itemId, unitId: row.unitId, quantity: row.orderQuantity, price: row.lastSupplier?.price ?? '' })),
      );
      const supplier = rows[0]?.lastSupplier;
      setStart({ lines, ...(supplier ? { party: { id: supplier.id, name: supplier.name } } : {}) });
    } catch (e) {
      setFailed(toApiError(e));
    }
  };
  return (
    <>
      <h1>{t('nav.reorder')}</h1>
      <p className="muted">{t('purchases.reorderHelp')}</p>
      <Done>{message}</Done>
      <ErrorNote error={error ?? failed} onRetry={reload} />
      {!data && !error ? <Loading /> : null}
      {data?.length === 0 ? <p>{t('purchases.reorderNone')}</p> : null}
      {data?.length ? (
        <>
          <div className="scroll">
            <table className="cards">
              <thead>
                <tr>
                  <th>{t('documents.item')}</th>
                  <th className="num">{t('stock.inStock')}</th>
                  <th className="num">{t('purchases.onOrder')}</th>
                  <th className="num">{t('stock.reorderLevel')}</th>
                  <th className="num">{t('fields.orderQuantity')}</th>
                  <th>{t('purchases.lastSupplier')}</th>
                </tr>
              </thead>
              <tbody>
                {data.map((row) => (
                  <tr key={row.itemId}>
                    <td>{row.name}</td>
                    <td className="num" data-label={t('stock.inStock')}>
                      {row.inStock} {row.unit}
                    </td>
                    <td className="num" data-label={t('purchases.onOrder')}>
                      {row.onOrder}
                    </td>
                    <td className="num" data-label={t('stock.reorderLevel')}>
                      {row.level}
                    </td>
                    <td className="num" data-label={t('fields.orderQuantity')}>
                      {row.orderQuantity}
                    </td>
                    <td data-label={t('purchases.lastSupplier')}>{row.lastSupplier?.name ?? '–'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {can('purchase_orders.post') ? (
            <div className="row">
              {[...suppliers].map(([id, name]) => (
                <button key={id ?? 'none'} type="button" className="primary" onClick={() => void order(id)}>
                  {name ? t('purchases.orderThese', { name }) : t(suppliers.size > 1 ? 'purchases.orderOthers' : 'purchases.addOrder')}
                </button>
              ))}
            </div>
          ) : null}
        </>
      ) : null}
      <LowInWarehouses onDone={setMessage} />
      {start ? (
        <OrderDialog
          start={{ ...start, lines: start.lines?.map((line) => ({ ...line, sourceId: null })) ?? [] }}
          onClose={() => setStart(undefined)}
          onDone={(text) => {
            setStart(undefined);
            setMessage(text);
            reload();
          }}
        />
      ) : null}
    </>
  );
}
