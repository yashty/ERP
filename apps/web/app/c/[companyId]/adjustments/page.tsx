'use client';
import {
  type Adjustment,
  ADJUSTMENT_REASONS,
  createAdjustmentSchema,
  GST_PARTS,
  INCOMING_REASONS,
  type PostResult,
  todayInIndia,
} from '@erp/shared';
import { useTranslations } from 'next-intl';
import type { FormEvent } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { CancelDocument, DocumentDialog, DocumentPage, ItemName, LinesTable, Totals } from '../../../../components/documents.tsx';
import { SelectField, TextField, useForm } from '../../../../components/form.tsx';
import { batchOf, type DraftItem, ItemLines, useWarehouses, WarehouseField } from '../../../../components/item-lines.tsx';
import { useSavedMessage } from '../../../../components/purchases.tsx';
import { Dialog, ErrorNote } from '../../../../components/ui.tsx';
import { rupees } from '../../../../lib/format.ts';
import { useChange } from '../../../../lib/hooks.ts';

interface Props {
  onClose: () => void;
  onDone: (message: string) => void;
}

export default function AdjustmentsPage() {
  const t = useTranslations();
  return (
    <DocumentPage
      title={t('nav.adjustments')}
      resource="adjustments"
      empty={t('adjustments.empty')}
      reference={(row) => t(`adjustments.reasons.${row.reference as Adjustment['reason']}`)}
      add={{ label: t('adjustments.add'), permission: 'stock.count' }}
      form={(close, done) => <NewAdjustment onClose={close} onDone={done} />}
      view={(id, close, done) => <View key={id} id={id} onClose={close} onDone={done} />}
    />
  );
}

function NewAdjustment({ onClose, onDone }: Props) {
  const t = useTranslations();
  const { path, can } = useCompany();
  const saved = useSavedMessage();
  const { busy, error, run } = useChange();
  const { list = [], usual, error: failed, reload } = useWarehouses();
  const { values, set, wrong, check } = useForm({
    date: todayInIndia(),
    warehouseId: null as string | null,
    reason: 'lost',
    notes: '',
    cgst: '',
    sgst: '',
    igst: '',
    cess: '',
    lines: [] as DraftItem[],
  });
  const warehouseId = values.warehouseId ?? usual;
  const incoming = INCOMING_REASONS.includes(values.reason);
  const reasons = ADJUSTMENT_REASONS.filter((reason) => reason !== 'opening' || can('accounts.manage') || can('stock.approve'));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = {
      date: values.date,
      warehouseId,
      reason: values.reason,
      notes: values.notes,
      ...Object.fromEntries(GST_PARTS.map((part) => [part, incoming ? '0' : values[part] || '0'])),
      lines: values.lines.map((line) => ({
        itemId: line.itemId,
        unitId: line.unitId,
        quantity: line.quantity,
        ...(incoming ? { batch: batchOf(line), unitCost: line.price } : { batchId: line.batchId }),
      })),
    };
    if (!check(createAdjustmentSchema, input)) return;
    const result = await run<PostResult>('POST', `${path}/adjustments`, input);
    if (result) onDone(saved(result));
  };
  return (
    <Dialog wide title={t('adjustments.add')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <div className="grid2">
          <SelectField
            name="adjustmentReason"
            value={values.reason}
            options={reasons.map((value) => ({ value, label: t(`adjustments.reasons.${value}`) }))}
            onPick={(reason) => set({ reason })}
          />
          <WarehouseField warehouses={list} value={warehouseId} wrong={wrong.has('warehouseId')} onPick={(id) => set({ warehouseId: id })} />
        </div>
        <ItemLines
          lines={values.lines}
          wrong={wrong}
          show={incoming ? ['unitCost', 'newBatch'] : ['batch']}
          warehouseId={warehouseId}
          onChange={(lines) => set({ lines })}
        />
        {values.reason === 'found' ? <p className="small muted">{t('adjustments.costHelp')}</p> : null}
        <div className="grid2">
          {values.reason === 'opening' ? null : (
            <TextField name="date" type="date" max={todayInIndia()} value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
          )}
          <TextField name="narration" value={values.notes} wrong={wrong.has('notes')} onText={(notes) => set({ notes })} />
        </div>
        {incoming ? null : (
          <details>
            <summary>{t('adjustments.gst')}</summary>
            <div className="stack tight inside">
              <p className="small muted">{t('adjustments.gstHelp')}</p>
              <div className="grid2">
                {GST_PARTS.map((part) => (
                  <TextField key={part} name={part} inputMode="decimal" className="num" value={values[part]} wrong={wrong.has(part)} onText={(text) => set({ [part]: text })} />
                ))}
              </div>
            </div>
          </details>
        )}
        <ErrorNote error={failed} onRetry={reload} />
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy || list.length === 0}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}

function View({ id, onClose, onDone }: Props & { id: string }) {
  const t = useTranslations();
  const { can } = useCompany();
  return (
    <DocumentDialog<Adjustment> path={`adjustments/${id}`} title={(row) => t(`adjustments.reasons.${row.reason}`)} onClose={onClose}>
      {(row) => (
        <>
          <p>{row.warehouse}</p>
          <LinesTable
            lines={row.lines}
            name={(line) => <ItemName line={line} />}
            columns={[
              { label: t('stock.change'), cell: (line) => `${line.quantity} ${line.unit}` },
              row.total !== null && { label: t('stock.value'), cell: (line) => rupees(line.value ?? '0') },
            ]}
          />
          {row.total === null ? null : <Totals rows={[[t('dues.total'), row.total]]} />}
          {row.state === 'posted' && can('stock.adjust') ? (
            <div className="row">
              <CancelDocument path={`adjustments/${id}`} number={row.number} from={row.date} onDone={onDone} />
            </div>
          ) : null}
        </>
      )}
    </DocumentDialog>
  );
}
