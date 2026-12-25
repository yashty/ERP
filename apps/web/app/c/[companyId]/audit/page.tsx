'use client';
import {
  type Adjustment,
  type AccountCategory,
  type ApprovalTrigger,
  type ApprovalType,
  type AuditEvent,
  AUDITED_TABLES,
  type DocumentType,
  type GST_SCHEMES,
  type ImportKind,
  type Item,
  type Party,
  type RoleCode,
  type StateCode,
  type VoucherKind,
} from '@erp/shared';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { ErrorNote, Loading } from '../../../../components/ui.tsx';
import { api, type ApiError, toApiError } from '../../../../lib/api.ts';
import { useFormat } from '../../../../lib/format.ts';
import { useLoad } from '../../../../lib/hooks.ts';

interface Page {
  items: AuditEvent[];
  nextBefore: string | null;
}

export default function AuditPage() {
  const t = useTranslations('audit');
  const [table, setTable] = useState('');
  return (
    <>
      <h1>{t('title')}</h1>
      <p>{t('help')}</p>
      <label className="row">
        {t('filter')}
        <select value={table} onChange={(event) => setTable(event.target.value)}>
          <option value="">{t('all')}</option>
          {AUDITED_TABLES.map((name) => (
            <option key={name} value={name}>
              {t(`tables.${name}`)}
            </option>
          ))}
        </select>
      </label>
      <AuditList key={table} table={table} />
    </>
  );
}

function AuditList({ table }: { table: string }) {
  const t = useTranslations('audit');
  const { path } = useCompany();
  const base = `${path}/audit-events?limit=30${table ? `&table=${table}` : ''}`;
  const first = useLoad<Page>(base);
  const [older, setOlder] = useState<Page[]>([]);
  const [error, setError] = useState<ApiError>();
  if (first.error) return <ErrorNote error={first.error} onRetry={first.reload} />;
  if (!first.data) return <Loading />;
  const pages = [first.data, ...older];
  const next = pages.at(-1)?.nextBefore;
  const items = pages.flatMap((page) => page.items);
  const more = async () => {
    setError(undefined);
    try {
      const page = await api<Page>(`${base}&before=${next}`);
      setOlder((current) => [...current, page]);
    } catch (e) {
      setError(toApiError(e));
    }
  };
  if (items.length === 0) return <p>{t('empty')}</p>;
  return (
    <>
      <ul className="list">
        {items.map((event) => (
          <Entry key={event.seq} event={event} />
        ))}
      </ul>
      <ErrorNote error={error} />
      {next ? (
        <div>
          <button type="button" onClick={() => void more()}>
            {t('more')}
          </button>
        </div>
      ) : null}
    </>
  );
}

/** Fields worth showing. Ids, versions and creation stamps add nothing for a reader. */
const FIELDS = [
  'joined_on',
  'left_on',
  'from_month',
  'hidden_changes',
  'commission',
  'revoked_at',
  'plan_code',
  'withdrawn_at',
  'staff_name',
  'users',
  'paid_until',
  'trial_ends_at',
  'ends_at_period_end',
  'change_pending',
  'year',
  'finished_at',
  'setup_hidden',
  'effective_from',
  'treatment',
  'gst_rate',
  'cess_rate',
  'round_total',
  'overdue_days',
  'reminders',
  'is_enabled',
  'by_email',
  'by_whatsapp',
  'after_days',
  'every_days',
  'minimum',
  'language',
  'terms',
  'bank_details',
  'e_invoice',
  'due_date',
  'delivery_date',
  'invoice_date',
  'note_date',
  'payment_date',
  'goods_total',
  'cgst',
  'sgst',
  'igst',
  'cess',
  'with_gst',
  'accepted_on',
  'accept_note',
  'month',
  'gst',
  'reverse_charge',
  'interest',
  'reference_number',
  'problem',
  'cancel_reason',
  'allow_negative_stock',
  'batch_number',
  'expiry_date',
  'level',
  'order_quantity',
  'order_date',
  'receipt_date',
  'return_date',
  'transfer_date',
  'received_date',
  'count_date',
  'adjustment_date',
  'supplier_number',
  'total',
  'reason',
  'notes',
  'is_cancelled',
  'is_closed',
  'name',
  'email',
  'status',
  'role_codes',
  'permissions',
  'expires_at',
  'document_type',
  'prefix',
  'pad_width',
  'is_default',
  'is_active',
  'code',
  'file_name',
  'legal_name',
  'scheme',
  'is_customer',
  'is_supplier',
  'gst_treatment',
  'gstin',
  'contact_name',
  'phone',
  'label',
  'line1',
  'line2',
  'city',
  'state_code',
  'pincode',
  'credit_limit',
  'credit_days',
  'kind',
  'sku',
  'barcode',
  'hsn_code',
  'mrp',
  'sale_price',
  'track_batch',
  'track_expiry',
  'quantity',
  'price',
  'decimals',
  'trigger',
  'type',
  'enabled',
  'threshold',
  'note',
  'category',
  'books_from',
  'posting_date',
  'voucher_date',
  'narration',
  'reference',
  'amount',
  'discount',
  'buy_quantity',
  'free_quantity',
  'valid_from',
  'valid_to',
  'tds',
  'holder_name',
  'ifsc',
  'last4',
] as const;
type Field = (typeof FIELDS)[number];
type Status =
  | 'active'
  | 'removed'
  | 'pending'
  | 'accepted'
  | 'cancelled'
  | 'mapping'
  | 'review'
  | 'importing'
  | 'done'
  | 'open'
  | 'soft_closed'
  | 'closed'
  | 'waiting'
  | 'approved'
  | 'rejected'
  | 'withdrawn'
  | 'posted'
  | 'refused'
  | 'cancelling';

function useShow() {
  const t = useTranslations();
  const format = useFormat();
  return (table: AuditEvent['table'], field: Field, raw: unknown): string => {
    if (raw === null || raw === undefined) return '–';
    const value = raw as string | number | boolean | string[];
    if (typeof value === 'boolean') return t(value ? 'audit.values.yes' : 'audit.values.no');
    if (field === 'expires_at' || field === 'finished_at' || field === 'paid_until' || field === 'withdrawn_at' || field === 'trial_ends_at') return format.day(value as string);
    if (table === 'share_link' && field === 'document_type') return t(`audit.tables.${value as 'sales_order'}`);
    if (field === 'kind' && table === 'export_job') return t(`exports.${value as 'full'}`);
    if (field === 'kind' && table === 'sales_order') return t(`audit.values.${value as 'order'}`);
    if (field === 'kind' && table === 'sales_note') return t(`sales.noteKinds.${value as 'credit'}`);
    if (field === 'reason' && table === 'sales_note') return t(`sales.reasons.${value as 'return'}`);
    if (field === 'kind' && table === 'e_document') return t(`eDocuments.kinds.${value as 'e_invoice'}`);
    if (field === 'treatment') return t(`gst.treatments.${value as 'nil'}`);
    if (field === 'document_type') return t(`series.types.${value as DocumentType}`);
    if (field === 'status' && table === 'subscription') return t(`billing.statuses.${value as 'active'}`);
    if (field === 'status') return t(`audit.values.${value as Status}`);
    if (field === 'code' && table === 'role') return t(`roles.${value as RoleCode}`);
    if (field === 'state_code') return t(`states.${value as StateCode}`);
    if (field === 'gst_treatment') return t(`gstTypes.${value as Party['gstTreatment']}`);
    if (field === 'scheme') return t(`gstSchemes.${value as (typeof GST_SCHEMES)[number]}`);
    if (field === 'kind' && table === 'item') return t(`items.${value as Item['kind']}`);
    if (field === 'kind' && table === 'import_job') return t(`nav.${value as ImportKind}`);
    if (field === 'kind' && table === 'money_voucher') return t(`approvals.types.${value as VoucherKind}`);
    if (field === 'reason' && table === 'stock_adjustment') return t(`adjustments.reasons.${value as Adjustment['reason']}`);
    if (field === 'trigger') return t(`limits.names.${value as ApprovalTrigger}`);
    if (field === 'type') return t(`approvals.types.${value as ApprovalType}`);
    if (field === 'category') return t(`chart.categories.${value as AccountCategory}`);
    if (field === 'role_codes') return (value as RoleCode[]).map((r) => t(`roles.${r}`)).join(', ');
    return Array.isArray(value) ? value.join(', ') : String(value);
  };
}

function Entry({ event }: { event: AuditEvent }) {
  const t = useTranslations();
  const format = useFormat();
  const show = useShow();
  const fields = FIELDS.filter(
    (field) =>
      !(field === 'kind' && event.table === 'journal') &&
      JSON.stringify(event.before?.[field]) !== JSON.stringify(event.after?.[field]),
  );
  const { name, role } = event.subject;
  const subject = [name, role ? t(`roles.${role}`) : null].filter(Boolean).join(', ');
  const line = (
    <>
      {t('audit.line', {
        actor: event.actorName ?? t('audit.system'),
        action: event.action,
        what: `${t(`audit.tables.${event.table}`)}${subject ? ` (${subject})` : ''}`,
      })}{' '}
      <span className="muted small">
        {format.moment(event.occurredAt)}
      </span>
    </>
  );
  if (fields.length === 0) return <li>{line}</li>;
  return (
    <li>
      <details>
        <summary>{line}</summary>
        <table className="small">
          <thead>
            <tr>
              <th>{t('audit.field')}</th>
              <th>{t('audit.before')}</th>
              <th>{t('audit.after')}</th>
            </tr>
          </thead>
          <tbody>
            {fields.map((field) => (
              <tr key={field}>
                <td>{field === 'code' && event.table === 'unit' ? t('fields.code') : t(`audit.fields.${field}`)}</td>
                <td>{show(event.table, field, event.before?.[field])}</td>
                <td>{show(event.table, field, event.after?.[field])}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </li>
  );
}
