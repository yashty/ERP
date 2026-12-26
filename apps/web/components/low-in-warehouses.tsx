'use client';
import type { LowInWarehouse } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { type ApiError, toApiError } from '../lib/api.ts';
import { useLoad } from '../lib/hooks.ts';
import { useCompany } from './company.tsx';
import { type DraftItem, draftsFrom } from './item-lines.tsx';
import { OrderDialog } from './purchases.tsx';
import { NewTransfer } from './transfers.tsx';
import { ErrorNote } from './ui.tsx';

type Row = LowInWarehouse[number];
type Start = { lines: DraftItem[]; toWarehouseId: string; fromWarehouseId: string | null };

function groups<T>(items: readonly T[], keyOf: (item: T) => string): T[][] {
  const found = new Map<string, T[]>();
  for (const item of items) found.set(keyOf(item), [...(found.get(keyOf(item)) ?? []), item]);
  return [...found.values()];
}

/** Goods under the minimum of a warehouse: bring them from another one, or buy them. */
export function LowInWarehouses({ onDone }: { onDone: (message: string) => void }) {
  const t = useTranslations();
  const { path, can } = useCompany();
  const { data, error, reload } = useLoad<LowInWarehouse>(can('stock.view') ? `${path}/low-in-warehouses` : null);
  const [start, setStart] = useState<Start>();
  const [failed, setFailed] = useState<ApiError>();
  if (!data?.length) return <ErrorNote error={error} onRetry={reload} />;
  const begin = async (rows: { row: Row; quantity: string }[], fromWarehouseId: string | null) => {
    const [first] = rows;
    if (!first) return;
    setFailed(undefined);
    try {
      const lines = await draftsFrom(path, rows.map(({ row, quantity }) => ({ id: row.itemId, itemId: row.itemId, unitId: row.unitId, quantity })));
      setStart({ lines: lines.map((line) => ({ ...line, sourceId: null })), toWarehouseId: first.row.warehouseId, fromWarehouseId });
    } catch (e) {
      setFailed(toApiError(e));
    }
  };
  const sends = groups(data.flatMap((row) => (row.from ? [{ row, from: row.from }] : [])), ({ row, from }) => from.warehouseId + row.warehouseId);
  const buys = groups(data.filter((row) => row.toBuy !== '0'), (row) => row.warehouseId);
  const finish = (message: string) => {
    setStart(undefined);
    reload();
    onDone(message);
  };
  return (
    <>
      <h2>{t('shelves.lowTitle')}</h2>
      <p className="muted">{t('shelves.lowHelp')}</p>
      <div className="scroll">
        <table className="cards">
          <thead>
            <tr>
              <th>{t('documents.item')}</th>
              <th>{t('fields.warehouse')}</th>
              <th className="num">{t('stock.inStock')}</th>
              <th className="num">{t('purchases.pending')}</th>
              <th className="num">{t('fields.warehouseMinimum')}</th>
              <th>{t('shelves.bring')}</th>
              <th className="num">{t('shelves.buy')}</th>
            </tr>
          </thead>
          <tbody>
            {data.map((row) => (
              <tr key={row.itemId + row.warehouseId}>
                <td>{row.item}</td>
                <td data-label={t('fields.warehouse')}>{row.warehouse}</td>
                <td className="num" data-label={t('stock.inStock')}>
                  {row.inStock} {row.unit}
                </td>
                <td className="num" data-label={t('purchases.pending')}>
                  {row.onTheWay}
                </td>
                <td className="num" data-label={t('fields.warehouseMinimum')}>
                  {row.minimum}
                </td>
                <td data-label={t('shelves.bring')}>{row.from ? t('shelves.bringFrom', { quantity: row.from.quantity, warehouse: row.from.warehouse }) : '–'}</td>
                <td className="num" data-label={t('shelves.buy')}>
                  {row.toBuy === '0' ? '–' : row.toBuy}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ErrorNote error={failed} />
      <div className="row">
        {can('stock.transfer')
          ? sends.map((list) => {
              const [first] = list;
              return first ? (
                <button
                  key={first.from.warehouseId + first.row.warehouseId}
                  type="button"
                  onClick={() => void begin(list.map(({ row, from }) => ({ row, quantity: from.quantity })), first.from.warehouseId)}
                >
                  {t('shelves.send', { from: first.from.warehouse, to: first.row.warehouse })}
                </button>
              ) : null;
            })
          : null}
        {can('purchase_orders.post')
          ? buys.map((list) => (
              <button key={list[0]?.warehouseId} type="button" onClick={() => void begin(list.map((row) => ({ row, quantity: row.toBuy })), null)}>
                {t('shelves.order', { to: list[0]?.warehouse ?? '' })}
              </button>
            ))
          : null}
      </div>
      {start?.fromWarehouseId ? <NewTransfer start={{ ...start, fromWarehouseId: start.fromWarehouseId }} onClose={() => setStart(undefined)} onDone={finish} /> : null}
      {start && !start.fromWarehouseId ? (
        <OrderDialog start={{ lines: start.lines, warehouseId: start.toWarehouseId }} onClose={() => setStart(undefined)} onDone={finish} />
      ) : null}
    </>
  );
}
