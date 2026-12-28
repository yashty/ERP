'use client';
import { bookCustomers, bookOffers, bookPrice, type FieldCustomers, type FieldDueList, type FieldOrders, type Offers, type OrderBook, type PricedCart, todayInIndia } from '@erp/shared';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { Cart } from '../../../../components/cart.tsx';
import { useCompany } from '../../../../components/company.tsx';
import { FieldMoney, MyCollections } from '../../../../components/field-money.tsx';
import { StateTag } from '../../../../components/documents.tsx';
import { useSession } from '../../../../components/session.tsx';
import { ErrorNote, Loading } from '../../../../components/ui.tsx';
import { UnsentOrders } from '../../../../components/unsent.tsx';
import { api, ApiError, isAway, toApiError } from '../../../../lib/api.ts';
import { readDraft, writeDraft } from '../../../../lib/drafts.ts';
import { rupees, useFormat } from '../../../../lib/format.ts';
import { useLoad } from '../../../../lib/hooks.ts';
import { dropUnsent, keepPage, saveUnsent, type UnsentOrder, type Wanted } from '../../../../lib/offline.ts';
import { postOrder, sendOrders, tellSent } from '../../../../lib/send-orders.ts';

type Customer = Pick<FieldCustomers['customers'][number], 'id' | 'name'> & { phone?: string | null };
const WAIT_MS = 8000;
const REST_MS = 30_000;

/** Asks the server, or the copy on the phone while the server is away. */
function useBook() {
  const { path, company } = useCompany();
  const { support } = useSession();
  const locale = useLocale();
  // Much larger than other answers.
  const book = useLoad<OrderBook>(`${path}/field/book`, { keep: !support, timeout: 60_000 });
  const [away, setAway] = useState(false);
  // After one long wait for nothing, the next question does not wait again.
  const until = useRef(0);
  const fetched = book.data !== undefined && !book.kept && !support;
  useEffect(() => {
    if (fetched) void keepPage(`/c/${company.id}/field`);
  }, [fetched, company.id, locale]);
  const ask = async <T,>(server: (options: { timeout?: number }) => Promise<T>, phone: (book: OrderBook) => T): Promise<T> => {
    const { data } = book;
    if (data && (!navigator.onLine || Date.now() < until.current)) {
      setAway(true);
      return phone(data);
    }
    try {
      const answer = await server(data ? { timeout: WAIT_MS } : {});
      setAway(false);
      return answer;
    } catch (e) {
      if (!data || !isAway(toApiError(e))) throw e;
      until.current = Date.now() + REST_MS;
      setAway(true);
      return phone(data);
    }
  };
  return { book: book.data, away: away || book.kept, ready: fetched, ask };
}

/** For a salesperson in the shop, on a phone: choose the customer, add goods, send. Works without internet too. */
export default function FieldPage() {
  const t = useTranslations();
  const format = useFormat();
  const { path, company, can } = useCompany();
  const { user } = useSession();
  const { book, away, ready, ask } = useBook();
  const collects = can('field.collect') && company.account.features.includes('salesman_pro');
  const [view, setView] = useState<'order' | 'money'>('order');
  const [customer, setCustomer] = useState<Customer>();
  const draftOf = (partyId: string) => `${company.id}:${user.id}:field:${partyId}`;
  const edit = async ({ id, order, customer: name, lines }: UnsentOrder) => {
    // What was begun for this customer meanwhile is kept with it.
    const begun = readDraft(draftOf(order.partyId));
    const others = Array.isArray(begun) ? (begun as Wanted[]).filter((line) => !lines.some(({ itemId }) => itemId === line.itemId)) : [];
    writeDraft(draftOf(order.partyId), [...lines, ...others]);
    await dropUnsent(id);
    setView('order');
    setCustomer({ id: order.partyId, name });
  };
  const note = away && book ? <p className="note">{t('field.away', { time: format.moment(book.takenAt) })}</p> : null;
  if (!customer) {
    return (
      <>
        <h1>{t('nav.field')}</h1>
        {note}
        <UnsentOrders onEdit={(row) => void edit(row)} />
        <Customers
          book={book}
          collects={collects}
          onPick={(picked) => {
            setView('order');
            setCustomer(picked);
          }}
        />
        {collects ? <MyCollections /> : null}
        {ready ? <p className="small muted">{t(book?.more ? 'field.readyPart' : 'field.ready')}</p> : null}
      </>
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
      {note}
      {collects ? (
        <div className="row">
          {(['order', 'money'] as const).map((tab) => (
            <button key={tab} type="button" aria-pressed={view === tab} className={view === tab ? 'primary' : undefined} onClick={() => setView(tab)}>
              {t(tab === 'order' ? 'collect.order' : 'collect.money')}
            </button>
          ))}
        </div>
      ) : null}
      {collects && view === 'money' ? <FieldMoney key={customer.id} customer={customer} /> : null}
      {collects && view === 'money' ? null : (
      <Cart
        draftKey={draftOf(customer.id)}
        find={(q) =>
          ask(
            (options) => api<Offers>(`${path}/field/customers/${customer.id}/items?${new URLSearchParams({ q })}`, options),
            (copy) => bookOffers(copy, customer.id, q, todayInIndia()),
          )
        }
        price={(lines) =>
          ask(
            (options) => api<PricedCart>(`${path}/field/price`, { method: 'POST', body: { partyId: customer.id, lines }, ...options }),
            (copy) => bookPrice(copy, customer.id, lines, todayInIndia(), (at) => new ApiError('validation_failed', undefined, [{ path: at, message: '' }])),
          )
        }
        send={async ({ id, notes, lines }, shown) => {
          const row: UnsentOrder = {
            id,
            owner: `${company.id}:${user.id}`,
            customer: customer.name,
            order: { partyId: customer.id, notes, lines, takenOn: todayInIndia() },
            takenAt: new Date().toISOString(),
            ...shown,
          };
          // First onto the phone, then to the server: whatever happens in between, it is not lost.
          const stored = await saveUnsent(row).then(
            () => true,
            () => false,
          );
          if (stored) {
            const error = (await sendOrders(user.id)).refused.get(id);
            if (error) {
              // It is still in the cart, where it can be put right.
              await dropUnsent(id);
              throw error;
            }
          } else {
            tellSent({ order: row, result: await postOrder(company.id, row) });
          }
          setCustomer(undefined);
          window.scrollTo(0, 0);
        }}
        sendLabel={t('field.send')}
      />
      )}
    </>
  );
}

function Customers({ book, collects, onPick }: { book: OrderBook | undefined; collects: boolean; onPick: (customer: Customer) => void }) {
  const t = useTranslations();
  const format = useFormat();
  const { path } = useCompany();
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(timer);
  }, [text]);
  const answer = useLoad<FieldCustomers>(`${path}/field/customers?${new URLSearchParams({ q })}`);
  // Until the server answers, and when it cannot, the copy on the phone does.
  const phone = book && (!answer.error || isAway(answer.error)) ? { salesperson: null, all: true, customers: bookCustomers(book, q), more: false } : undefined;
  const data = answer.data ?? phone;
  const error = phone ? undefined : answer.error;
  const { reload } = answer;
  const orders = useLoad<FieldOrders>(`${path}/field/orders`);
  // Not kept on the phone: what people owe stays on the server.
  const dues = useLoad<FieldDueList>(collects ? `${path}/field/dues` : null);
  const overdue = new Map(dues.data?.map((row) => [row.partyId, row.overdue]));
  if (data?.salesperson === null && !data.all) return <p>{t('field.notLinked')}</p>;
  return (
    <>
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
            {Number(overdue.get(customer.id) ?? 0) > 0 ? <div className="small hint-error">{t('collect.overdue', { amount: rupees(overdue.get(customer.id) ?? '0') })}</div> : null}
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
