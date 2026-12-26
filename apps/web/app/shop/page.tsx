'use client';
import type { Offers, PricedCart, Shop } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useState } from 'react';
import { Cart } from '../../components/cart.tsx';
import { LanguagePicker } from '../../components/language.tsx';
import { Done, ErrorNote, Loading } from '../../components/ui.tsx';
import { api, type ApiError, toApiError } from '../../lib/api.ts';
import { rupees, useFormat } from '../../lib/format.ts';
import type { Wanted } from '../../lib/offline.ts';

/** A customer orders with the link they were given. The part after # is the key, and never leaves in an address. */
export default function ShopPage() {
  const t = useTranslations();
  const [token, setToken] = useState<string>();
  const [shop, setShop] = useState<Shop>();
  const [error, setError] = useState<ApiError>();
  const [sent, setSent] = useState(false);
  const [again, setAgain] = useState<{ round: number; lines?: Wanted[] }>({ round: 0 });
  const load = useCallback(async (key: string) => {
    try {
      setShop(await api<Shop>('/shop/open', { method: 'POST', body: { token: key } }));
      setError(undefined);
    } catch (e) {
      setError(toApiError(e));
    }
  }, []);
  useEffect(() => {
    const read = () => {
      const key = window.location.hash.slice(1) || '-';
      setShop(undefined);
      setToken(key);
      void load(key);
    };
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, [load]);
  if (!token || !shop) {
    return (
      <main id="main" className="narrow">
        <LanguagePicker />
        {error?.code === 'link_invalid' ? <p>{t('shop.badLink')}</p> : error && token ? <ErrorNote error={error} onRetry={() => void load(token)} /> : <Loading />}
      </main>
    );
  }
  const post = <T,>(path: string, body: object) => api<T>(`/shop/${path}`, { method: 'POST', body: { token, ...body } });
  return (
    <main id="main">
      <div className="row between">
        <h1>{shop.seller.name}</h1>
        <LanguagePicker />
      </div>
      <p className="muted">
        {t('shop.for', { name: shop.customer })} {shop.seller.phone ? <a href={`tel:${shop.seller.phone}`}>{shop.seller.phone}</a> : null}
      </p>
      <Done>{sent ? t('shop.sent', { name: shop.seller.name }) : undefined}</Done>
      <ErrorNote error={error} />
      <Cart
        key={again.round}
        draftKey={`shop:${token.split('.')[1] ?? ''}`}
        start={again.lines}
        find={(q) => post<Offers>('items', { q })}
        price={(lines) => post<PricedCart>('price', { lines })}
        send={async (order) => {
          await post('order', order);
          setSent(true);
          setAgain(({ round }) => ({ round: round + 1, lines: [] }));
          window.scrollTo(0, 0);
          await load(token);
        }}
        sendLabel={t('shop.send')}
      />
      {shop.orders.length > 0 ? (
        <Orders
          orders={shop.orders}
          onAgain={(lines) => {
            setSent(false);
            setAgain(({ round }) => ({ round: round + 1, lines }));
            window.scrollTo(0, 0);
          }}
        />
      ) : null}
    </main>
  );
}

function Orders({ orders, onAgain }: { orders: Shop['orders']; onAgain: (lines: Wanted[]) => void }) {
  const t = useTranslations('shop');
  const format = useFormat();
  return (
    <section className="stack tight">
      <h2>{t('before')}</h2>
      <ul className="list">
        {orders.map((order) => (
          <li key={order.id} className="stack tight">
            <div className="row between">
              <span>
                {format.date(order.date)} <span className="tag">{t(`states.${order.state}`)}</span>
              </span>
              <strong className="code">₹{rupees(order.total)}</strong>
            </div>
            <span className="small muted">
              {order.number ? `${order.number}: ` : ''}
              {order.lines.map((line) => `${line.item} ${line.quantity} ${line.unit}${line.free ? ` (${t('free')})` : ''}`).join(', ')}
            </span>
            <div>
              <button
                type="button"
                className="link"
                onClick={() => onAgain(order.lines.filter((line) => !line.free).map(({ itemId, item, unitId, unit, quantity }) => ({ itemId, name: item, unitId, unit, quantity })))}
              >
                {t('again')}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
