'use client';
import { createTransferSchema, GST_PARTS, todayInIndia, type Transfer } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { CancelDocument, DocumentDialog, DocumentPage, ItemName, LinesTable, Totals } from '../../../../components/documents.tsx';
import { CheckField, TextField, useForm } from '../../../../components/form.tsx';
import { type DraftItem, ItemLines, useWarehouses, WarehouseField } from '../../../../components/item-lines.tsx';
import { useSavedMessage } from '../../../../components/purchases.tsx';
import { EDocuments, useSharing } from '../../../../components/sales.tsx';
import { Dialog, ErrorNote } from '../../../../components/ui.tsx';
import { rupees, useFormat } from '../../../../lib/format.ts';
import { useChange } from '../../../../lib/hooks.ts';

interface Props {
  onClose: () => void;
  onDone: (message: string) => void;
}

export default function TransfersPage() {
  const t = useTranslations();
  return (
    <DocumentPage
      title={t('nav.stockTransfers')}
      resource="transfers"
      empty={t('transfers.empty')}
      canBeOpen
      add={{ label: t('transfers.add'), permission: 'stock.transfer' }}
      form={(close, done) => <NewTransfer onClose={close} onDone={done} />}
      view={(id, close, done) => <View key={id} id={id} onClose={close} onDone={done} />}
    />
  );
}

function NewTransfer({ onClose, onDone }: Props) {
  const t = useTranslations();
  const { path } = useCompany();
  const saved = useSavedMessage();
  const { busy, error, run } = useChange();
  const { list = [], usual, error: failed, reload } = useWarehouses();
  const { values, set, wrong, check } = useForm({
    date: todayInIndia(),
    fromWarehouseId: null as string | null,
    toWarehouseId: null as string | null,
    received: true,
    notes: '',
    lines: [] as DraftItem[],
  });
  const fromWarehouseId = values.fromWarehouseId ?? usual;
  const gstinOf = (id: string | null) => list.find((warehouse) => warehouse.id === id)?.gstRegistrationId ?? null;
  const taxed = values.toWarehouseId !== null && gstinOf(fromWarehouseId) !== gstinOf(values.toWarehouseId);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = {
      ...values,
      fromWarehouseId,
      lines: values.lines.map(({ itemId, unitId, quantity, batchId, price }) => ({ itemId, unitId, quantity, batchId, price: taxed ? price : null })),
    };
    if (!check(createTransferSchema, input)) return;
    const result = await run<{ number: string | null }>('POST', `${path}/transfers`, input);
    if (result) onDone(saved(result));
  };
  return (
    <Dialog wide title={t('transfers.add')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        {list.length === 1 ? <p className="hint-error">{t('transfers.oneWarehouse')}</p> : null}
        <div className="grid2">
          <WarehouseField name="fromWarehouse" warehouses={list} value={fromWarehouseId} wrong={wrong.has('fromWarehouseId')} onPick={(id) => set({ fromWarehouseId: id })} />
          <WarehouseField name="toWarehouse" warehouses={list} value={values.toWarehouseId} wrong={wrong.has('toWarehouseId')} onPick={(id) => set({ toWarehouseId: id })} />
        </div>
        {taxed ? <p className="note">{t('transfers.taxed')}</p> : null}
        <ItemLines lines={values.lines} wrong={wrong} show={taxed ? ['batch', 'price'] : ['batch']} warehouseId={fromWarehouseId} onChange={(lines) => set({ lines })} />
        <div className="grid2">
          <TextField name="date" type="date" max={todayInIndia()} value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
          <TextField name="narration" value={values.notes} wrong={wrong.has('notes')} onText={(notes) => set({ notes })} />
        </div>
        <CheckField label={t('transfers.arrived')} checked={values.received} onCheck={(received) => set({ received })} />
        <ErrorNote error={failed} onRetry={reload} />
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}

function View({ id, onClose, onDone }: Props & { id: string }) {
  const t = useTranslations();
  const format = useFormat();
  const { path, can } = useCompany();
  const saved = useSavedMessage();
  const { busy, error, run } = useChange();
  const { print } = useSharing('transfers');
  const [date, setDate] = useState(todayInIndia());
  return (
    <DocumentDialog<Transfer> path={`transfers/${id}`} title={(row) => `${row.from} → ${row.to}`} onClose={onClose}>
      {(row) => (
        <>
          {row.receivedDate ? <p>{t('transfers.arrivedOn', { date: format.date(row.receivedDate) })}</p> : null}
          <LinesTable
            lines={row.lines}
            name={(line) => <ItemName line={line} />}
            columns={[
              { label: t('fields.quantity'), cell: (line) => `${line.quantity} ${line.unit}` },
              row.supply !== null && { label: t('fields.price'), cell: (line) => rupees(line.price ?? '0') },
              row.supply !== null && { label: 'GST %', cell: (line) => line.gstRate ?? '–' },
              row.supply !== null && { label: t('fields.amount'), cell: (line) => rupees(line.amount ?? '0') },
            ]}
          />
          {row.supply ? <Supply id={id} supply={row.supply} onPrint={() => print(id, 'all')} /> : null}
          <ErrorNote error={error} />
          {row.state === 'sent' && can('stock.transfer') ? (
            <div className="row">
              <input type="date" aria-label={t('fields.date')} min={row.date} max={todayInIndia()} value={date} onChange={(event) => setDate(event.target.value)} />
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => void run('POST', `${path}/transfers/${id}/receive`, { date }).then((ok) => ok && onDone(saved(row)))}
              >
                {t('transfers.receive')}
              </button>
              <CancelDocument path={`transfers/${id}`} number={row.number} from={row.date} onDone={onDone} />
            </div>
          ) : null}
        </>
      )}
    </DocumentDialog>
  );
}

/** Goods for another GSTIN travel with a tax invoice. */
function Supply({ id, supply, onPrint }: { id: string; supply: NonNullable<Transfer['supply']>; onPrint: () => void }) {
  const t = useTranslations();
  return (
    <>
      <p className="small muted">{t('transfers.between', { from: supply.fromGstin ?? '', to: supply.toGstin ?? '' })}</p>
      <Totals
        rows={[
          [t('sales.goods'), supply.goodsTotal],
          ...GST_PARTS.map((part): [string, string] | false => supply[part] !== '0.00' && [t(`gst.parts.${part}`), supply[part]]),
          [t('dues.total'), supply.total],
        ]}
      />
      <EDocuments sourceId={id} />
      <div>
        <button type="button" onClick={onPrint}>
          {t('sales.printAll')}
        </button>
      </div>
    </>
  );
}
