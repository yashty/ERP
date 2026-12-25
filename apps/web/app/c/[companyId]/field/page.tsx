'use client';
import type { FieldCustomers, FieldOrders, Offers, PricedCart } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { Cart } from '../../../../components/cart.tsx';
import { useCompany } from '../../../../components/company.tsx';
import { StateTag } from '../../../../components/documents.tsx';
import { useSession } from '../../../../components/session.tsx';
import { Done, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { api } from '../../../../lib/api.ts';
import { rupees, useFormat } from '../../../../lib/format.ts';
import { useLoad } from '../../../../lib/hooks.ts';

type Customer = FieldCustomers['customers'][number];

/** For a salesperson in the shop, on a phone: choose the customer, add goods, send. */
export default function FieldPage() {
  const t = useTranslations();
  const { path, company } = useCompany();
  const { user } = useSession();
  const [customer, setCustomer] = useState<Customer>();
  const [sent, setSent] = useState<string>();
  if (!customer) {
    return (
      <Customers
        sent={sent}
        onPick={(picked) => {
          setSent(undefined);
          setCustomer(picked);
        }}
      />
    );
  }
  return (
    <>
      <div className="row between">
        <h1>{customer.name}</h1>
        <button type="button" onClick={() => setCustomer(undefined)}>
          {t('field.other')}
        </button>
      </div>
      <Cart
        draftKey={`${company.id}:${user.id}:field:${customer.id}`}
        find={(q) => api<Offers>(`${path}/field/customers/${customer.id}/items?${new URLSearchParams({ q })}`)}
        price={(lines) => api<PricedCart>(`${path}/field/price`, { method: 'POST', body: { partyId: customer.id, lines } })}
        send={async ({ id, notes, lines }) => {
          const { number } = await api<{ number: string | null }>(`${path}/field/orders`, { method: 'POST', key: id, body: { partyId: customer.id, notes, lines } });
          setSent(t('field.saved', { number: number ?? '', name: customer.name }));
          setCustomer(undefined);
        }}
        sendLabel={t('field.send')}
      />
    </>
  );
}

function Customers({ sent, onPick }: { sent: string | undefined; onPick: (customer: Customer) => void }) {
  const t = useTranslations();
  const format = useFormat();
  const { path } = useCompany();
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(timer);
  }, [text]);
  const { data, error, reload } = useLoad<FieldCustomers>(`${path}/field/customers?${new URLSearchParams({ q })}`);
  const orders = useLoad<FieldOrders>(`${path}/field/orders`);
  if (data?.salesperson === null) {
    return (
      <>
        <h1>{t('nav.field')}</h1>
        <p>{t('field.notLinked')}</p>
      </>
    );
  }
  return (
    <>
      <h1>{t('nav.field')}</h1>
      <Done>{sent}</Done>
      <input type="search" aria-label={t('field.find')} placeholder={t('field.find')} value={text} onChange={(event) => setText(event.target.value)} />
      <ErrorNote error={error} onRetry={reload} />
      {!data && !error ? <Loading /> : null}
      {data?.customers.length === 0 ? <p className="muted">{t(q ? 'masters.none' : 'field.noCustomers')}</p> : null}
      <ul className="list">
        {data?.customers.map((customer) => (
          <li key={customer.id}>
            <button type="button" className="link" onClick={() => onPick(customer)}>
              {customer.name}
            </button>
            <div className="small muted">{[customer.route, customer.city, customer.phone].filter(Boolean).join(', ')}</div>
          </li>
        ))}
      </ul>
      {data?.more ? <p className="muted">{t('shop.more')}</p> : null}
      {orders.data?.length ? (
        <section className="stack tight">
          <h2>{t('field.mine')}</h2>
          <ul className="list">
            {orders.data.map((order) => (
              <li key={order.id} className="row between">
                <span>
                  <strong>{order.customer}</strong> <StateTag state={order.state} />
                  <span className="small muted block">
                    {order.number}, {format.date(order.date)}
                  </span>
                </span>
                <span className="code">₹{rupees(order.total)}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}
