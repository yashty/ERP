'use client';
import type { SearchResult } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';
import { api } from '../lib/api.ts';

type Result = SearchResult[number];

/** Suggestions while typing. Arrow keys move, Enter picks, Escape closes. */
export function SuggestBox(props: {
  label: string;
  hint?: string;
  /** Pressing `/` anywhere jumps here. */
  shortcut?: boolean;
  /** Lets a label point at the box. */
  inputId?: string;
  find: (text: string) => Promise<Result[]>;
  onPick: (result: Result) => void;
  /** Enter while nothing is typed. */
  onEmptyEnter?: () => void;
}) {
  const t = useTranslations('search');
  const types = useTranslations('series');
  const { find } = props;
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [found, setFound] = useState<{ text: string; results: Result[] }>();
  const [at, setAt] = useState(0);
  const [open, setOpen] = useState(false);
  const query = text.trim();

  // Always call the newest `find` without searching again each time the parent draws.
  const latest = useRef(find);
  useEffect(() => {
    latest.current = find;
  });
  useEffect(() => {
    if (!query) return;
    let current = true;
    const timer = setTimeout(() => {
      latest.current(query).then(
        (results) => {
          if (!current) return;
          setFound({ text: query, results });
          setAt(0);
        },
        () => current && setFound({ text: query, results: [] }),
      );
    }, 150);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query]);

  const { shortcut } = props;
  useEffect(() => {
    if (!shortcut) return;
    const jump = (event: KeyboardEvent) => {
      const typing = event.target instanceof Element && event.target.closest('input, select, textarea, dialog');
      if (event.key !== '/' || typing || event.ctrlKey || event.metaKey || event.altKey) return;
      event.preventDefault();
      input.current?.focus();
    };
    document.addEventListener('keydown', jump);
    return () => document.removeEventListener('keydown', jump);
  }, [shortcut]);

  const results = query && found?.text === query ? found.results : undefined;
  const show = open && results !== undefined;
  const pick = (result: Result | undefined) => {
    if (!result) return;
    setText('');
    setOpen(false);
    props.onPick(result);
  };
  const id = useId();
  return (
    <div className="search">
      <input
        ref={input}
        id={props.inputId}
        type="search"
        role="combobox"
        aria-label={props.inputId ? undefined : props.label}
        aria-expanded={show}
        aria-controls={`${id}-list`}
        aria-activedescendant={show && results[at] ? `${id}-${at}` : undefined}
        placeholder={props.hint ? `${props.label} (${props.hint})` : props.label}
        autoComplete="off"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setOpen(true);
        }}
        onBlur={() => setOpen(false)}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && open) {
            // Close the list, not the dialog around it.
            event.preventDefault();
            setOpen(false);
          }
          if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !query && props.onEmptyEnter) {
            event.preventDefault();
            props.onEmptyEnter();
          }
          if (!show) return;
          if (event.key === 'Enter') {
            event.preventDefault();
            pick(results[at]);
          }
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const step = event.key === 'ArrowDown' ? 1 : -1;
            setAt((at + step + results.length) % Math.max(1, results.length));
          }
        }}
      />
      {show ? (
        <ul id={`${id}-list`} role="listbox" aria-label={props.label}>
          {results.length === 0 ? <li className="muted">{t('none')}</li> : null}
          {results.map((result, index) => (
            <li
              key={`${result.kind}-${result.id}`}
              id={`${id}-${index}`}
              role="option"
              aria-selected={index === at}
              // Before the box loses focus and closes the list.
              onMouseDown={(event) => {
                event.preventDefault();
                pick(result);
              }}
            >
              <span>
                {result.name} <span className="small muted">{result.detail}</span>
              </span>
              <span className="tag">
                {result.kind === 'customer' || result.kind === 'supplier' || result.kind === 'item' ? t(result.kind) : types(`types.${result.kind}`)}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

const PAGE: Record<Result['kind'], string> = {
  customer: 'customers',
  supplier: 'suppliers',
  item: 'items',
  sales_invoice: 'invoices',
  sales_order: 'sales-orders',
  quotation: 'quotations',
  delivery: 'deliveries',
  credit_note: 'sales-notes',
  debit_note: 'sales-notes',
  purchase_order: 'purchase-orders',
  goods_receipt: 'goods-receipts',
  supplier_bill: 'bills',
  purchase_return: 'purchase-returns',
};

export function GlobalSearch({ companyId }: { companyId: string }) {
  const t = useTranslations('search');
  const router = useRouter();
  return (
    <SuggestBox
      shortcut
      label={t('label')}
      hint="/"
      find={(q) => api<SearchResult>(`/companies/${companyId}/search?${new URLSearchParams({ q })}`)}
      onPick={({ kind, id }) => router.push(`/c/${companyId}/${PAGE[kind]}?open=${id}`)}
    />
  );
}
