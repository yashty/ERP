'use client';
import { itemLabelQuerySchema, LABEL_SIZES, type LabelSize, LABELS_ON_SHEET, type StockCard } from '@erp/shared';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { useLoad } from '../lib/hooks.ts';
import { useCompany } from './company.tsx';
import { SelectField, TextField } from './form.tsx';
import { Dialog } from './ui.tsx';

const KEPT = 'erp-label-size';
/** Most places have one kind of printer, so this browser remembers it. */
function keptSize(): LabelSize {
  return LABEL_SIZES.find((size) => size === localStorage.getItem(KEPT)) ?? 'sheet';
}

/** Asks which paper is in the printer, and for goods how many labels. Opens the file to print. */
export function LabelDialog({ title, from, item, onClose }: { title: string; /** API path under the company. */ from: string; item?: { id: string; trackBatch: boolean }; onClose: () => void }) {
  const t = useTranslations();
  const { path, can } = useCompany();
  const locale = useLocale();
  const [size, setSize] = useState(keptSize);
  const [copies, setCopies] = useState(String(LABELS_ON_SHEET));
  const [batchId, setBatchId] = useState<string | null>(null);
  const stock = useLoad<StockCard>(item?.trackBatch && can('stock.view') ? `${path}/stock/${item.id}` : null);
  const batches = new Map((stock.data?.places ?? []).flatMap((place) => (place.batchId ? [[place.batchId, place.number ?? '']] : [])));
  const ok = itemLabelQuerySchema.shape.copies.safeParse(copies).success;
  const query = new URLSearchParams({ size, language: locale, ...(item ? { copies } : {}), ...(batchId ? { batchId } : {}) });
  const url = `/api/v1${path}/${from}${from.includes('?') ? '&' : '?'}${query}`;
  return (
    <Dialog title={title} onClose={onClose}>
      <form
        className="stack"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (item && !ok) return;
          localStorage.setItem(KEPT, size);
          window.open(url, '_blank');
          onClose();
        }}
      >
        <SelectField name="labelSize" value={size} options={LABEL_SIZES.map((value) => ({ value, label: t(`labels.${value}`) }))} onPick={setSize} />
        {item ? <TextField name="copies" inputMode="numeric" value={copies} wrong={!ok} onText={setCopies} /> : null}
        {batches.size > 0 ? (
          <SelectField
            name="batch"
            value={batchId}
            empty={t('labels.noBatch')}
            onEmpty={() => setBatchId(null)}
            options={[...batches].map(([value, label]) => ({ value, label }))}
            onPick={setBatchId}
          />
        ) : null}
        <p className="small muted">{t('labels.help')}</p>
        <button type="submit" className="primary">
          {t('sales.print')}
        </button>
      </form>
    </Dialog>
  );
}
