'use client';
import { STATUS_FILTERS } from '@erp/shared';
import { Download } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { type ReactNode, useEffect, useState } from 'react';
import { type ApiError, download, toApiError } from '../lib/api.ts';
import { usePages } from '../lib/hooks.ts';
import { useCompany } from './company.tsx';
import { Done, ErrorNote, Loading } from './ui.tsx';

type Status = (typeof STATUS_FILTERS)[number];

/** The record named in the address (`?open=`), so links and the Back button work. */
export function useOpenRecord() {
  const router = useRouter();
  const path = usePathname();
  const open = useSearchParams().get('open') ?? undefined;
  return {
    open,
    show: (id: string) => router.push(`${path}?open=${id}`, { scroll: false }),
    close: () => router.replace(path, { scroll: false }),
  };
}

const isStatus = (text: string | null): text is Status => STATUS_FILTERS.some((status) => status === text);

/** Search, filter, Excel and paging, shared by the lists of parties and items. */
export function MasterList<T extends { id: string; name: string; isActive: boolean }>(props: {
  title: string;
  /** API path under the company, for example `parties`. */
  resource: string;
  /** Extra query values, such as the kind of party. */
  query?: Record<string, string>;
  filters?: ReactNode;
  action?: ReactNode;
  empty: string;
  saved: string | undefined;
  /** Changes when the list must load again. */
  version: number;
  columns: { label: string; number?: boolean; cell: (row: T) => ReactNode }[];
  onOpen: (id: string) => void;
}) {
  const t = useTranslations();
  const { path, can, company } = useCompany();
  const remembered = `erp:${company.id}:${props.title}:status`;
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<Status>('active');
  const [failed, setFailed] = useState<ApiError>();
  useEffect(() => {
    const last = localStorage.getItem(remembered);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- only the browser knows this value
    if (isStatus(last)) setStatus(last);
  }, [remembered]);
  useEffect(() => {
    const timer = setTimeout(() => setQ(text.trim()), 200);
    return () => clearTimeout(timer);
  }, [text]);
  const query = new URLSearchParams({ ...props.query, q, status }).toString();
  const list = usePages<T>(`${path}/${props.resource}?${query}&limit=50`);
  const { reload } = list;
  const { version } = props;
  useEffect(() => {
    if (version > 0) reload();
  }, [version, reload]);
  const exportFile = async () => {
    setFailed(undefined);
    try {
      await download(`${path}/${props.resource}/export?${query}`);
    } catch (e) {
      setFailed(toApiError(e));
    }
  };
  return (
    <>
      <div className="row between">
        <h1>{props.title}</h1>
        <div className="row">
          {can('data.export') ? (
            <button type="button" onClick={() => void exportFile()}>
              <Download aria-hidden className="size-4" />
              {t('masters.export')}
            </button>
          ) : null}
          {props.action}
        </div>
      </div>
      <Done>{props.saved ? t('masters.saved', { name: props.saved }) : undefined}</Done>
      <div className="row">
        <input
          type="search"
          aria-label={t('masters.search')}
          placeholder={t('masters.search')}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <select
          aria-label={t('masters.status')}
          value={status}
          onChange={(event) => {
            const value = event.target.value;
            if (!isStatus(value)) return;
            setStatus(value);
            localStorage.setItem(remembered, value);
          }}
        >
          {STATUS_FILTERS.map((value) => (
            <option key={value} value={value}>
              {t(`masters.${value}`)}
            </option>
          ))}
        </select>
        {props.filters}
      </div>
      <ErrorNote error={failed} />
      <ErrorNote error={list.error} onRetry={reload} />
      {!list.items ? (
        list.error ? null : (
          <Loading />
        )
      ) : list.items.length === 0 ? (
        <p className="muted">{q || status !== 'active' ? t('masters.none') : props.empty}</p>
      ) : (
        <div className="scroll">
          <table className="cards">
            <thead>
              <tr>
                <th>{t('fields.name')}</th>
                {props.columns.map((column) => (
                  <th key={column.label} className={column.number ? 'num' : undefined}>
                    {column.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {list.items.map((row) => (
                <tr key={row.id}>
                  <td>
                    <button type="button" className="link" onClick={() => props.onOpen(row.id)}>
                      {row.name}
                    </button>
                    {row.isActive ? null : <span className="tag">{t('masters.off')}</span>}
                  </td>
                  {props.columns.map((column) => (
                    <td key={column.label} data-label={column.label} className={[column.number ? 'num' : '', column.cell(row) ? '' : 'blank'].join(' ').trim() || undefined}>
                      {column.cell(row) || '–'}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {list.more ? (
        <div>
          <button type="button" onClick={list.more}>
            {t('masters.more')}
          </button>
        </div>
      ) : null}
    </>
  );
}
