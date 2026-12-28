'use client';
import { type Notification, type notificationListSchema } from '@erp/shared';
import { Bell as BellIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import type { z } from 'zod';
import { rupees, useFormat } from '../lib/format.ts';
import { useChange, useLoad } from '../lib/hooks.ts';
import { Dialog, ErrorNote } from './ui.tsx';

const PAGES: Partial<Record<Notification['type'], string>> = {
  export_ready: 'exports',
  trial_ending: 'billing',
  payment_late: 'billing',
  account_read_only: 'billing',
  order_request: 'order-requests',
  collection_waiting: 'collections',
  supplier_quote: 'rfqs',
  pay_run_waiting: 'payroll',
  pay_run_approved: 'payroll',
  pay_run_rejected: 'payroll',
};
type List = z.infer<typeof notificationListSchema>;

/** New messages, and a way to them. Loads again whenever the person moves to another page. */
export function Bell({ companyId }: { companyId: string }) {
  const t = useTranslations();
  const router = useRouter();
  const path = usePathname();
  const format = useFormat();
  const base = `/companies/${companyId}/notifications`;
  const { data, error, reload } = useLoad<List>(base);
  const { run } = useChange();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    reload();
  }, [path, reload]);
  const show = async () => {
    setOpen(true);
    // Something may have come in since this page was opened.
    await run('POST', `${base}/read`);
    reload();
  };
  const describe = ({ type, documentType, name, amount }: Notification) => {
    const what = [
      documentType ? t(`approvals.types.${documentType}`) : null,
      // A pay run is known by its month.
      name && type.startsWith('pay_run') ? format.month(name) : name,
      amount ? `₹${rupees(amount)}` : null,
    ].filter(Boolean);
    return t(`bell.${type}`, { what: what.join(', ') });
  };
  return (
    <>
      <button
        type="button"
        className="plain"
        aria-label={data?.unread ? t('bell.unread', { count: data.unread }) : t('bell.title')}
        onClick={() => void show()}
      >
        <BellIcon aria-hidden className="size-5" />
        {data?.unread ? <span className="badge">{data.unread}</span> : null}
      </button>
      {open ? (
        <Dialog title={t('bell.title')} onClose={() => setOpen(false)}>
          <ErrorNote error={error} onRetry={reload} />
          {data?.items.length === 0 ? <p className="muted">{t('bell.none')}</p> : null}
          <ul className="list">
            {data?.items.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    setOpen(false);
                    router.push(`/c/${companyId}/${PAGES[item.type] ?? 'approvals'}`);
                  }}
                >
                  {describe(item)}
                </button>
                <div className="small muted">{format.moment(item.createdAt)}</div>
              </li>
            ))}
          </ul>
        </Dialog>
      ) : null}
    </>
  );
}
