'use client';
import type { PickListRow, WaitingOrder } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { Suspense, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { CheckField } from '../../../../components/form.tsx';
import { useWarehouses } from '../../../../components/item-lines.tsx';
import { useOpenRecord } from '../../../../components/master-list.tsx';
import { PickListView, PickState } from '../../../../components/picking.tsx';
import { Done, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { useFormat } from '../../../../lib/format.ts';
import { useChange, useLoad, usePages } from '../../../../lib/hooks.ts';

export default function PickingPage() {
  return (
    <Suspense>
      <Picking />
    </Suspense>
  );
}

function Picking() {
  const { open, show, close } = useOpenRecord();
  const [message, setMessage] = useState<string>();
  if (open) {
    return (
      <PickListView
        key={open}
        id={open}
        onClose={(text) => {
          setMessage(text);
          close();
        }}
      />
    );
  }
  return <Overview message={message} onOpen={show} />;
}

function Overview({ message, onOpen }: { message: string | undefined; onOpen: (id: string) => void }) {
  const t = useTranslations();
  const format = useFormat();
  const { path, can } = useCompany();
  const [picked, setPicked] = useState<string>();
  const { list: warehouses, usual, error, reload } = useWarehouses();
  const warehouseId = picked ?? usual;
  const [all, setAll] = useState(false);
  const lists = usePages<PickListRow>(`${path}/pick-lists?show=${all ? 'all' : 'open'}`);
  return (
    <>
      <div className="row between">
        <h1>{t('nav.picking')}</h1>
        {warehouses && warehouses.length > 1 ? (
          <select aria-label={t('fields.warehouse')} value={warehouseId ?? ''} onChange={(event) => setPicked(event.target.value)}>
            {warehouses.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        ) : null}
      </div>
      <p className="muted">{t('picking.help')}</p>
      <Done>{message}</Done>
      <ErrorNote error={error} onRetry={reload} />
      {warehouseId ? <Waiting key={warehouseId} warehouseId={warehouseId} onOpen={onOpen} /> : null}
      <div className="row between">
        <h2>{t('picking.lists')}</h2>
        <CheckField label={t('picking.showAll')} checked={all} onCheck={setAll} />
      </div>
      <ErrorNote error={lists.error} onRetry={lists.reload} />
      {!lists.items && !lists.error ? <Loading /> : null}
      {lists.items?.length === 0 ? <p className="muted">{t('picking.noLists')}</p> : null}
      {lists.items?.length ? (
        <div className="scroll">
          <table className="cards">
            <thead>
              <tr>
                <th>{t('money.number')}</th>
                <th>{t('picking.for')}</th>
                <th>{t('fields.warehouse')}</th>
                <th className="num">{t('picking.progress')}</th>
                <th>{t('fields.date')}</th>
              </tr>
            </thead>
            <tbody>
              {lists.items.map((row) => (
                <tr key={row.id}>
                  <td>
                    <span className="row">
                      <button type="button" className="link code" onClick={() => onOpen(row.id)}>
                        {row.number}
                      </button>
                      <PickState state={row.state} />
                    </span>
                  </td>
                  <td data-label={t('picking.for')}>{row.orders}</td>
                  <td data-label={t('fields.warehouse')}>{row.warehouse}</td>
                  <td className="num" data-label={t('picking.progress')}>
                    {t('picking.of', { done: row.ready, all: row.lines })}
                  </td>
                  <td data-label={t('fields.date')}>
                    <span>
                      {format.moment(row.at)} <span className="small muted">{row.who}</span>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {lists.more ? (
        <div>
          <button type="button" onClick={lists.more}>
            {t('masters.more')}
          </button>
        </div>
      ) : null}
      {can('picking.manage') ? null : <p className="small muted">{t('picking.onlyLook')}</p>}
    </>
  );
}

/** Orders whose goods nobody was asked to pick yet. Several can go on one list. */
function Waiting({ warehouseId, onOpen }: { warehouseId: string; onOpen: (id: string) => void }) {
  const t = useTranslations();
  const format = useFormat();
  const { path, can } = useCompany();
  const { data, error, reload } = useLoad<WaitingOrder[]>(`${path}/pick-lists/waiting?warehouseId=${warehouseId}`);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const change = useChange();
  const manage = can('picking.manage');
  const start = async () => {
    const made = await change.run<{ id: string }>('POST', `${path}/pick-lists`, { warehouseId, orderIds: [...chosen] });
    if (made) onOpen(made.id);
  };
  return (
    <>
      <h2>{t('picking.waiting')}</h2>
      <ErrorNote error={error} onRetry={reload} />
      {!data && !error ? <Loading /> : null}
      {data?.length === 0 ? <p className="muted">{t('picking.noneWaiting')}</p> : null}
      {data?.length ? (
        <ul className="list">
          {data.map((order) => {
            const details = [
              t('picking.items', { count: order.items }),
              order.dueDate ? t('sales.wanted', { date: format.date(order.dueDate) }) : format.date(order.date),
            ].join(', ');
            const name = `${order.party} ${order.number ?? ''}`;
            return (
              <li key={order.id} className="row between">
                {manage && order.stock !== 'none' ? (
                  <CheckField
                    label={name}
                    checked={chosen.has(order.id)}
                    onCheck={(on) => setChosen((ids) => new Set(on ? [...ids, order.id] : [...ids].filter((id) => id !== order.id)))}
                  />
                ) : (
                  <span>{name}</span>
                )}
                <span className="row small muted">
                  {details}
                  {order.stock === 'all' ? null : <span className="tag">{t(`picking.stock.${order.stock}`)}</span>}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
      <ErrorNote error={change.error} />
      {manage && data?.length ? (
        <div>
          <button type="button" className="primary" disabled={change.busy || chosen.size === 0} onClick={() => void start()}>
            {t('picking.start')}
          </button>
        </div>
      ) : null}
    </>
  );
}
