'use client';
import { createChallanSchema, type PostResult, todayInIndia } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { useChange } from '../lib/hooks.ts';
import { useCompany } from './company.tsx';
import { TextField, useForm } from './form.tsx';
import { type DraftItem, ItemLines, useWarehouses, WarehouseField } from './item-lines.tsx';
import { PartyField, type Picked } from './pickers.tsx';
import { useSavedMessage } from './purchases.tsx';
import { Dialog, ErrorNote } from './ui.tsx';

export interface ChallanStart {
  party: Picked;
  warehouseId: string;
  lines: DraftItem[];
}

/** Sends goods to a job worker. */
export function ChallanForm({ start, onClose, onDone }: { start?: ChallanStart; onClose: () => void; onDone: (message: string) => void }) {
  const t = useTranslations();
  const { path, can } = useCompany();
  const saved = useSavedMessage();
  const { busy, error, run } = useChange();
  const warehouses = useWarehouses();
  const { values, set, wrong, check } = useForm({
    date: todayInIndia(),
    party: start?.party ?? null,
    warehouseId: start?.warehouseId ?? (null as string | null),
    notes: '',
    lines: start?.lines ?? [],
  });
  const [noValue, setNoValue] = useState(false);
  const warehouseId = values.warehouseId ?? warehouses.usual;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const body = {
      date: values.date, partyId: values.party?.id, warehouseId, notes: values.notes,
      lines: values.lines.map(({ itemId, unitId, quantity, batchId, price }) => ({ itemId, unitId, quantity, batchId, price })),
    };
    // Those who may not see costs type the value themselves.
    const missing = !can('costs.view') && values.lines.some((line) => !line.price.trim());
    setNoValue(missing);
    if (!check(createChallanSchema, body) || missing) return;
    const result = await run<PostResult>('POST', `${path}/job-work-challans`, body);
    if (result) onDone(saved(result));
  };
  return (
    <Dialog wide title={t('jobWork.send')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <p className="muted">{t('jobWork.sendHelp')}</p>
        <PartyField name="jobWorker" kind="supplier" value={values.party} wrong={wrong.has('partyId')} onPick={(party) => set({ party })} />
        <div className="grid2">
          <WarehouseField name="fromWarehouse" warehouses={warehouses.list ?? []} value={warehouseId} wrong={wrong.has('warehouseId')} onPick={(id) => set({ warehouseId: id })} />
          <TextField name="date" type="date" max={todayInIndia()} value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
        </div>
        <ItemLines lines={values.lines} wrong={wrong} show={['batch', 'price']} warehouseId={warehouseId} onChange={(lines) => set({ lines })} />
        <p className={noValue ? 'hint-error' : 'small muted'}>{t(can('costs.view') ? 'jobWork.valueHelp' : 'jobWork.valueNeeded')}</p>
        <TextField name="narration" value={values.notes} wrong={wrong.has('notes')} onText={(notes) => set({ notes })} />
        <p className="small muted">{t('jobWork.ewayHelp')}</p>
        <ErrorNote error={warehouses.error} onRetry={warehouses.reload} />
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy || !warehouses.list}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}

interface WorkerChallan {
  challanNumber: string;
  challanDate: string;
}
export const readWorkerChallan = ({ challanNumber, challanDate }: WorkerChallan) => (challanNumber.trim() || challanDate ? { number: challanNumber, date: challanDate } : null);
/** The paper that came with the goods, if there was one. */
export function WorkerChallanFields({ values, wrong, set }: { values: WorkerChallan; wrong: ReadonlySet<string>; set: (part: Partial<WorkerChallan>) => void }) {
  return (
    <>
      <TextField name="workerChallan" value={values.challanNumber} wrong={wrong.has('workerChallan.number')} onText={(challanNumber) => set({ challanNumber })} />
      <TextField name="workerChallanDate" type="date" max={todayInIndia()} value={values.challanDate} wrong={wrong.has('workerChallan.date')} onText={(challanDate) => set({ challanDate })} />
    </>
  );
}
