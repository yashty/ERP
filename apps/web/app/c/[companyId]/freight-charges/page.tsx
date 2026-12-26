'use client';
import { createFreightChargeSchema, type FreightCharge, type FreightChoices, todayInIndia } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { CancelDocument, DocumentDialog, DocumentPage, LinesTable, Totals } from '../../../../components/documents.tsx';
import { SelectField, TextField, useForm } from '../../../../components/form.tsx';
import { useSavedMessage } from '../../../../components/purchases.tsx';
import { Dialog, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { rupees, useFormat } from '../../../../lib/format.ts';
import { useChange, useLoad } from '../../../../lib/hooks.ts';

export default function FreightPage() {
  const t = useTranslations();
  return (
    <DocumentPage
      title={t('nav.freightCharges')}
      resource="freight-charges"
      empty={t('freight.empty')}
      add={{ label: t('freight.add'), permission: 'bills.post' }}
      above={<p className="muted">{t('freight.help')}</p>}
      form={(close, done) => <FreightDialog onClose={close} onDone={done} />}
      view={(id, close, done) => <View key={id} id={id} onClose={close} onDone={done} />}
    />
  );
}

function FreightDialog({ onClose, onDone }: { onClose: () => void; onDone: (message: string) => void }) {
  const t = useTranslations();
  const format = useFormat();
  const { path } = useCompany();
  const saved = useSavedMessage();
  const choices = useLoad<FreightChoices>(`${path}/freight-choices`);
  const { busy, error, run } = useChange();
  const { values, set, wrong, check } = useForm({ date: todayInIndia(), freightSource: '', freightGoods: '', amount: '', notes: '' });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const [type, goods] = values.freightGoods.split(':');
    const input = {
      date: values.date,
      sourceLineId: values.freightSource,
      receiptId: type === 'receipt' ? goods : null,
      billId: type === 'bill' ? goods : null,
      amount: values.amount,
      notes: values.notes || null,
    };
    if (!check(createFreightChargeSchema, input)) return;
    const result = await run<{ number: string | null }>('POST', `${path}/freight-charges`, input);
    if (result) onDone(saved(result));
  };
  const data = choices.data;
  return (
    <Dialog wide title={t('freight.add')} onClose={onClose}>
      {!data ? (
        choices.error ? <ErrorNote error={choices.error} onRetry={choices.reload} /> : <Loading />
      ) : (
        <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
          {data.sources.length === 0 ? <p className="note">{t('freight.none')}</p> : null}
          <SelectField
            name="freightSource"
            value={values.freightSource}
            empty="—"
            onEmpty={() => set({ freightSource: '', amount: '' })}
            wrong={wrong.has('sourceLineId')}
            options={data.sources.map((row) => ({
              value: row.lineId,
              label: `${t('freight.for', { party: row.party, number: row.supplierNumber })}: ${row.description}, ${t('freight.left', { amount: rupees(row.left) })}`,
            }))}
            onPick={(freightSource) => set({ freightSource, amount: data.sources.find((row) => row.lineId === freightSource)?.left ?? '' })}
          />
          <SelectField
            name="freightGoods"
            value={values.freightGoods}
            empty="—"
            onEmpty={() => set({ freightGoods: '' })}
            wrong={wrong.has('receiptId') || wrong.has('billId')}
            options={data.targets.map((row) => ({
              value: `${row.type}:${row.id}`,
              label: `${t(`freight.${row.type}`, { number: row.number ?? '' })}, ${row.party}, ${format.date(row.date)}, ₹${rupees(row.value)}`,
            }))}
            onPick={(freightGoods) => set({ freightGoods })}
          />
          <div className="grid2">
            <TextField name="amount" value={values.amount} wrong={wrong.has('amount')} onText={(amount) => set({ amount })} />
            <TextField name="date" type="date" max={todayInIndia()} value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
          </div>
          <TextField name="note" value={values.notes} wrong={wrong.has('notes')} onText={(notes) => set({ notes })} />
          <ErrorNote error={error} />
          <div className="row">
            <button type="submit" className="primary" disabled={busy}>
              {t('app.save')}
            </button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

function View({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: (message: string) => void }) {
  const t = useTranslations();
  const { can } = useCompany();
  return (
    <DocumentDialog<FreightCharge> path={`freight-charges/${id}`} title={(row) => row.party} onClose={onClose}>
      {(row) => (
        <>
          <p>
            {t('freight.for', { party: row.party, number: row.supplierNumber })}. {t('freight.against', { number: row.goods ?? '' })}
          </p>
          {row.notes ? <p className="small">{row.notes}</p> : null}
          <LinesTable
            lines={row.lines}
            name={(line) => line.name}
            columns={[
              { label: t('fields.quantity'), cell: (line) => `${line.quantity} ${line.unit}` },
              { label: t('fields.amount'), cell: (line) => rupees(line.amount) },
            ]}
          />
          <Totals rows={[[t('dues.total'), row.amount]]} />
          {row.state === 'posted' && can('bills.post') ? <CancelDocument path={`freight-charges/${id}`} number={row.number} from={row.date} onDone={onDone} /> : null}
        </>
      )}
    </DocumentDialog>
  );
}
