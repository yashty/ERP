'use client';
import {
  createProductionOrderSchema,
  type JobWorkStatus,
  type PostResult,
  productionEntryInputSchema,
  type ProductionOrder,
  todayInIndia,
} from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, type ReactNode, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { CancelDocument, DocumentDialog, DocumentPage, LinesTable, StateTag, Totals } from '../../../../components/documents.tsx';
import { CheckField, TextField, useForm } from '../../../../components/form.tsx';
import { batchOf, type DraftItem, draftsFrom, ItemLines, useWarehouses, WarehouseField } from '../../../../components/item-lines.tsx';
import { ChallanForm, type ChallanStart, readWorkerChallan, WorkerChallanFields } from '../../../../components/job-work.tsx';
import { PartyField, type Picked } from '../../../../components/pickers.tsx';
import { AmountFields, draftsOf, EntryLines, ownQuantity, RecipeField, Shortages, useEdits, useNeed } from '../../../../components/production.tsx';
import { OrderDialog, useSavedMessage } from '../../../../components/purchases.tsx';
import { Dialog, Done, ErrorNote } from '../../../../components/ui.tsx';
import { type ApiError, toApiError } from '../../../../lib/api.ts';
import { rupees, useFormat } from '../../../../lib/format.ts';
import { useChange, useLoad } from '../../../../lib/hooks.ts';

interface Props {
  onClose: () => void;
  onDone: (message: string) => void;
}

export default function ProductionOrdersPage() {
  const t = useTranslations();
  return (
    <DocumentPage
      canBeOpen
      title={t('nav.productionOrders')}
      resource="production-orders"
      empty={t('production.ordersEmpty')}
      add={{ label: t('production.addOrder'), permission: 'production.manage' }}
      form={(close, done) => <OrderForm onClose={close} onDone={done} />}
      view={(id, close, done) => <View key={id} id={id} onClose={close} onDone={done} />}
    />
  );
}

/** A new order, or a draft that is changed. */
function OrderForm({ order, onClose, onDone }: Props & { order?: ProductionOrder }) {
  const t = useTranslations();
  const { path } = useCompany();
  const saved = useSavedMessage();
  const { busy, error, run } = useChange();
  const warehouses = useWarehouses();
  const { values, set, wrong, check } = useForm({
    recipe: order ? { id: order.recipe.id, name: order.recipe.name } : (null as Picked | null),
    quantity: order?.entered.quantity ?? '',
    unitId: order?.entered.unitId ?? (null as string | null),
    warehouseId: order?.warehouseId ?? (null as string | null),
    date: order?.date ?? todayInIndia(),
    dueDate: order?.dueDate ?? '',
    notes: order?.notes ?? '',
    outside: Boolean(order?.jobWork),
    worker: order?.jobWork ? { id: order.jobWork.partyId, name: order.jobWork.party } : (null as Picked | null),
    rate: order?.jobWork?.rate ?? '',
    nature: order?.jobWork?.nature ?? '',
  });
  const jobWork = useLoad<JobWorkStatus>(`${path}/job-work`);
  const warehouseId = values.warehouseId ?? warehouses.usual;
  const { recipe, unitId, key, need, error: failed } = useNeed(values.recipe?.id, warehouseId, values.quantity, values.unitId);
  const edits = useEdits();
  const kept = order && order.recipe.id === values.recipe?.id && order.entered.quantity === values.quantity && order.entered.unitId === unitId;
  // Of a draft that was not changed yet, its own materials and not the recipe's.
  const materials = edits.linesFor(key, () =>
    draftsOf(kept ? order.materials.map((line) => ({ ...line, quantity: line.planned })) : (need?.lines.filter((line) => line.role === 'material') ?? [])));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const body = {
      date: values.date, dueDate: values.dueDate, warehouseId, recipeId: values.recipe?.id, unitId, quantity: values.quantity, notes: values.notes,
      jobWork: values.outside ? { partyId: values.worker?.id, rate: values.rate, nature: values.nature } : null,
      materials: kept || edits.isEdited(key) ? materials.map(({ itemId, unitId: unit, quantity }) => ({ itemId, unitId: unit, quantity })) : null,
    };
    if (!check(createProductionOrderSchema, body)) return;
    if (order) {
      if (await run('PUT', `${path}/production-orders/${order.id}`, { ...body, rowVersion: order.rowVersion })) onDone(saved({ number: order.number }));
      return;
    }
    const result = await run<PostResult>('POST', `${path}/production-orders`, body);
    if (result) onDone(saved(result));
  };
  return (
    <Dialog wide title={t(order ? 'production.changeOrder' : 'production.addOrder')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <RecipeField kind="make" value={values.recipe} wrong={wrong.has('recipeId') && !values.recipe} onPick={(next) => set({ recipe: next, unitId: null })} />
        {recipe ? (
          <>
            <p className="muted">{t('production.makeHelp', { item: recipe.item })}</p>
            <div className="grid2">
              <AmountFields itemId={recipe.itemId} quantity={values.quantity} unitId={unitId} wrong={wrong} onChange={set} />
              <WarehouseField warehouses={warehouses.list ?? []} value={warehouseId} wrong={wrong.has('warehouseId')} onPick={(id) => set({ warehouseId: id })} />
              <TextField name="date" type="date" value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
              <TextField name="finishBy" type="date" min={values.date} value={values.dueDate} wrong={wrong.has('dueDate')} onText={(dueDate) => set({ dueDate })} />
              <TextField name="narration" value={values.notes} wrong={wrong.has('notes')} onText={(notes) => set({ notes })} />
            </div>
            {jobWork.data?.allowed || order?.jobWork ? <CheckField label={t('jobWork.madeOutside')} checked={values.outside} onCheck={(outside) => set({ outside })} /> : null}
            {values.outside ? (
              <fieldset className="stack tight">
                <legend>{t('nav.jobWork')}</legend>
                <PartyField name="jobWorker" kind="supplier" value={values.worker} wrong={wrong.has('jobWork.partyId')} onPick={(worker) => set({ worker })} />
                <div className="grid2">
                  <TextField name="jobNature" value={values.nature} wrong={wrong.has('jobWork.nature')} onText={(nature) => set({ nature })} />
                  <TextField name="jobRate" inputMode="decimal" className="num" value={values.rate} wrong={wrong.has('jobWork.rate')} onText={(rate) => set({ rate })} />
                </div>
                <p className="small muted">{t('jobWork.orderHelp')}</p>
              </fieldset>
            ) : null}
          </>
        ) : null}
        {need ? (
          <fieldset className="stack tight">
            <legend>{t('production.materials')}</legend>
            <ItemLines lines={materials} wrong={wrong} prefix="materials" show={['stock']} warehouseId={warehouseId} onChange={(lines) => edits.edit(key, lines)} />
            <p className="small muted">{t('production.materialsHelp')}</p>
          </fieldset>
        ) : null}
        {need && !values.outside ? <Shortages lines={need.lines} /> : null}
        <ErrorNote error={failed ?? warehouses.error ?? jobWork.error} />
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy || !need}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}

type Doing = 'change' | 'use' | 'back' | 'finish';
function View({ id, onClose, onDone }: Props & { id: string }) {
  const t = useTranslations();
  const format = useFormat();
  const { path, can } = useCompany();
  const { busy, error, run } = useChange();
  const [doing, setDoing] = useState<Doing>();
  const [message, setMessage] = useState<string>();
  const [buying, setBuying] = useState<{ warehouseId: string; lines: DraftItem[] }>();
  const [sending, setSending] = useState<ChallanStart>();
  const [failed, setFailed] = useState<ApiError>();
  /** What is missing goes to the job worker, or is ordered from a supplier. */
  const getMissing = async (order: ProductionOrder) => {
    setFailed(undefined);
    try {
      const found = await draftsFrom(path, order.materials.filter((line) => line.short !== '0').map((line) => ({ id: line.itemId, itemId: line.itemId, unitId: line.unitId, quantity: line.short })));
      const lines = found.map((line) => ({ ...line, sourceId: null }));
      if (order.jobWork) setSending({ party: { id: order.jobWork.partyId, name: order.jobWork.party }, warehouseId: order.warehouseId, lines });
      else setBuying({ warehouseId: order.warehouseId, lines });
    } catch (e) {
      setFailed(toApiError(e));
    }
  };
  return (
    <DocumentDialog<ProductionOrder> path={`production-orders/${id}`} title={(row) => row.item} onClose={onClose}>
      {(row, reload) => {
        const manages = can('production.manage');
        const running = row.state === 'released' || row.state === 'started';
        const open = running || row.state === 'draft';
        const last = row.entries.filter((entry) => entry.state === 'posted').at(-1);
        const button = (to: Doing, label: string, first = false) => (
          <button type="button" className={first ? 'primary' : undefined} onClick={() => setDoing(to)}>
            {label}
          </button>
        );
        const done = (text: string) => {
          setDoing(undefined);
          setBuying(undefined);
          setSending(undefined);
          setMessage(text);
          reload();
        };
        const act = async (what: 'release' | 'cancel', text: string) => {
          if (await run('POST', `${path}/production-orders/${id}/${what}`)) done(text);
        };
        return (
          <>
            <Done>{message}</Done>
            <p>
              <strong>{t('production.progress', { made: row.made, quantity: row.quantity, unit: row.unit })}</strong> {row.warehouse}
              {row.dueDate ? `, ${t('production.finishBy', { date: format.date(row.dueDate) })}` : null}
            </p>
            <p className="small muted">{t('production.fromRecipe', { name: row.recipe.name, version: row.recipe.version })}</p>
            {row.jobWork ? <p>{t('jobWork.madeBy', { name: row.jobWork.party, nature: row.jobWork.nature, amount: rupees(row.jobWork.rate), unit: row.unit })}</p> : null}
            {open ? <p className="muted">{t(`production.stageHelp.${row.state === 'draft' ? 'draft' : row.state === 'released' ? 'released' : 'started'}`)}</p> : null}
            {open ? <Shortages lines={row.materials} outside={row.jobWork !== null} /> : null}
            {manages && open ? (
              <div className="row">
                {row.state === 'draft' ? (
                  <>
                    <button type="button" className="primary" disabled={busy} onClick={() => void act('release', t('production.released'))}>
                      {t('production.release')}
                    </button>
                    {button('change', t('production.changeOrder'))}
                  </>
                ) : null}
                {running ? button('use', t('production.useMaterials'), row.state === 'released') : null}
                {row.state === 'started' ? button('finish', t('production.finish'), true) : null}
                {row.materials.some((line) => line.batches.length > 0) && running ? button('back', t('production.bringBack')) : null}
                {row.jobWork && running && row.materials.some((line) => line.short !== '0') ? (
                  <button type="button" onClick={() => void getMissing(row)}>
                    {t('jobWork.sendMaterials')}
                  </button>
                ) : null}
                {!row.jobWork && can('purchase_orders.post') && row.materials.some((line) => line.short !== '0') ? (
                  <button type="button" onClick={() => void getMissing(row)}>
                    {t('production.orderMissing')}
                  </button>
                ) : null}
                {row.state === 'started' ? null : (
                  <button type="button" className="danger" disabled={busy} onClick={() => void act('cancel', t('documents.cancelled', { number: row.number ?? '' }))}>
                    {t('production.cancelOrder')}
                  </button>
                )}
              </div>
            ) : null}
            <ErrorNote error={error ?? failed} />
            <h3>{t('production.materials')}</h3>
            <LinesTable
              lines={row.materials.map((line) => ({ ...line, id: line.itemId }))}
              name={(line) => line.item}
              columns={[
                { label: t('production.planned'), cell: (line) => `${line.planned} ${line.unit}` },
                { label: t('production.usedSoFar'), cell: (line) => line.used },
                open && { label: t('production.stillNeeded'), cell: (line) => line.left },
                open && { label: t(row.jobWork ? 'jobWork.there' : 'production.free'), cell: (line) => line.free },
                open && { label: t('production.short'), cell: (line) => (line.short === '0' ? '–' : <strong className="hint-error">{line.short}</strong>) },
              ]}
            />
            {row.byproducts.length > 0 ? (
              <>
                <h3>{t('production.byproducts')}</h3>
                <LinesTable
                  lines={row.byproducts.map((line) => ({ ...line, id: line.itemId }))}
                  name={(line) => line.item}
                  columns={[
                    { label: t('production.planned'), cell: (line) => `${line.planned} ${line.unit}` },
                    { label: t('production.soFar'), cell: (line) => line.made },
                  ]}
                />
              </>
            ) : null}
            {row.cost && row.entries.length > 0 ? (
              <Totals
                rows={[
                  [t('production.cost.materials'), row.cost.materials],
                  row.cost.work !== '0.00' && [t(row.jobWork ? 'jobWork.charge' : 'production.cost.work'), row.cost.work],
                  row.cost.byproducts !== '0.00' && [t('production.cost.byproducts'), row.cost.byproducts],
                  row.cost.loss !== '0.00' && [t('production.cost.loss'), row.cost.loss],
                  [t('production.cost.goods'), row.cost.goods],
                  row.cost.inWork !== '0.00' && [t('production.cost.inWork'), row.cost.inWork],
                ]}
              />
            ) : null}
            {row.cost?.perUnit ? <p>{t('production.perUnit', { amount: rupees(row.cost.perUnit), unit: row.unit })}</p> : null}
            {row.entries.length > 0 ? <h3>{t('production.entries')}</h3> : null}
            {row.entries.toReversed().map((entry) => (
              <details key={entry.id}>
                <summary>
                  {entry.number}, {format.date(entry.date)} {entry.state === 'cancelled' ? <StateTag state="cancelled" /> : null}
                </summary>
                <div className="stack tight inside">
                  <EntryLines entry={entry} outside={row.jobWork !== null} />
                  {entry.workerChallan ? <p>{t('jobWork.theirChallan', { number: entry.workerChallan.number, date: format.date(entry.workerChallan.date) })}</p> : null}
                  {entry.lostQuantity === '0' ? null : <p>{t('production.spoiled', { quantity: entry.lostQuantity, unit: row.unit })}</p>}
                  {entry.notes ? <p>{entry.notes}</p> : null}
                  {manages && entry.id === last?.id ? (
                    <CancelDocument path={`production-entries/${entry.id}`} number={entry.number} from={entry.date} onDone={done} />
                  ) : null}
                </div>
              </details>
            ))}
            {doing === 'change' ? <OrderForm order={row} onClose={() => setDoing(undefined)} onDone={done} /> : null}
            {doing === 'use' ? <UseForm order={row} onClose={() => setDoing(undefined)} onDone={done} /> : null}
            {doing === 'back' ? <BackForm order={row} onClose={() => setDoing(undefined)} onDone={done} /> : null}
            {doing === 'finish' ? <FinishForm order={row} onClose={() => setDoing(undefined)} onDone={done} /> : null}
            {sending ? <ChallanForm start={sending} onClose={() => setSending(undefined)} onDone={done} /> : null}
            {buying ? <OrderDialog start={buying} onClose={() => setBuying(undefined)} onDone={(text) => { onDone(text); }} /> : null}
          </>
        );
      }}
    </DocumentDialog>
  );
}

type EntryProps = Props & { order: ProductionOrder };
/** Sends one entry, checked first with the same rules as the server. */
function useEntry({ order, onDone }: EntryProps) {
  const { path } = useCompany();
  const saved = useSavedMessage();
  const { busy, error, run } = useChange();
  const send = async (check: (schema: typeof productionEntryInputSchema, input: unknown) => boolean, body: object) => {
    if (!check(productionEntryInputSchema, body)) return;
    const result = await run<PostResult>('POST', `${path}/production-orders/${order.id}/entries`, body);
    if (result) onDone(saved(result));
  };
  return { busy, error, send };
}

function EntryDialog(props: { title: string; help: string; onClose: () => void; busy: boolean; error: ApiError | undefined; onSubmit: () => Promise<void>; children: ReactNode }) {
  const t = useTranslations();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void props.onSubmit();
  };
  return (
    <Dialog wide title={props.title} onClose={props.onClose}>
      <form className="stack" noValidate onSubmit={submit}>
        <p className="muted">{props.help}</p>
        {props.children}
        <ErrorNote error={props.error} />
        <button type="submit" className="primary" disabled={props.busy}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}

/** The day, and a note. Not before the last entry, because each one's cost follows from those before. */
function DayFields({ order, values, wrong, set }: { order: ProductionOrder; values: { date: string; notes: string }; wrong: ReadonlySet<string>; set: (part: { date?: string; notes?: string }) => void }) {
  return (
    <div className="grid2">
      <TextField name="date" type="date" min={order.entries.filter((entry) => entry.state === 'posted').at(-1)?.date ?? order.date} max={todayInIndia()} value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
      <TextField name="narration" value={values.notes} wrong={wrong.has('notes')} onText={(notes) => set({ notes })} />
    </div>
  );
}

function UseForm(props: EntryProps) {
  const t = useTranslations('production');
  const { order } = props;
  const { busy, error, send } = useEntry(props);
  const { values, set, wrong, check } = useForm({ date: todayInIndia(), notes: '', used: draftsOf(order.materials.filter((line) => line.left !== '0').map((line) => ({ ...line, quantity: line.left }))) });
  const submit = () => send(check, { ...values, used: values.used.map((line) => ({ itemId: line.itemId, quantity: ownQuantity(line), batchId: line.batchId })) });
  return (
    <EntryDialog title={t('useMaterials')} help={t(order.jobWork ? 'useHelpOutside' : 'useHelp')} onClose={props.onClose} busy={busy} error={error} onSubmit={submit}>
      <ItemLines lines={values.used} wrong={wrong} prefix="used" show={['batch', 'stock']} warehouseId={order.jobWork?.placeId ?? order.warehouseId} onChange={(used) => set({ used })} />
      <DayFields order={order} values={values} wrong={wrong} set={set} />
    </EntryDialog>
  );
}

const NONE: Record<string, string> = {};
function BackForm(props: EntryProps) {
  const t = useTranslations();
  const { order } = props;
  const { busy, error, send } = useEntry(props);
  const rows = order.materials.flatMap((line) => line.batches.map((batch) => ({ ...batch, itemId: line.itemId, item: line.item, unit: line.unit, id: `${line.itemId}|${batch.batchId}` })));
  const { values, set, wrong, check } = useForm({ date: todayInIndia(), notes: '', counts: NONE });
  const filled = rows.filter((row) => values.counts[row.id]?.trim());
  const submit = () => send(check, { date: values.date, notes: values.notes, returned: filled.map((row) => ({ itemId: row.itemId, batchId: row.batchId, quantity: values.counts[row.id] })) });
  return (
    <EntryDialog title={t('production.bringBack')} help={t(order.jobWork ? 'production.backHelpOutside' : 'production.backHelp')} onClose={props.onClose} busy={busy} error={error} onSubmit={submit}>
      <LinesTable
        lines={rows}
        name={(row) => (
          <>
            {row.item} {row.number ? <span className="small muted">{row.number}</span> : null}
          </>
        )}
        columns={[
          { label: t('production.usedSoFar'), cell: (row) => `${row.quantity} ${row.unit}` },
          {
            label: t('production.comesBack'),
            cell: (row) => (
              <input
                className="num"
                inputMode="decimal"
                autoComplete="off"
                aria-label={t('documents.of', { field: t('production.comesBack'), name: `${row.item} ${row.number ?? ''}`.trim() })}
                aria-invalid={wrong.has(`returned.${filled.indexOf(row)}.quantity`)}
                value={values.counts[row.id] ?? ''}
                onChange={(event) => set({ counts: { ...values.counts, [row.id]: event.target.value } })}
              />
            ),
          },
        ]}
      />
      {wrong.size > 0 ? <p className="hint-error">{t(wrong.has('used') ? 'production.nothingEntered' : 'masters.fixFields')}</p> : null}
      <DayFields order={order} values={values} wrong={wrong} set={set} />
    </EntryDialog>
  );
}

function FinishForm(props: EntryProps) {
  const t = useTranslations();
  const { order } = props;
  const { busy, error, send } = useEntry(props);
  const rest = Number(order.quantity) - Number(order.made);
  const { values, set, wrong, check } = useForm({
    date: todayInIndia(), notes: '', quantity: rest > 0 ? String(Number(rest.toFixed(3))) : '', batchNumber: order.number?.replaceAll('/', '-') ?? '', expiryDate: '',
    close: false, lost: '', challanNumber: '', challanDate: '',
    byproducts: draftsOf(order.byproducts.map((line) => ({ ...line, quantity: '' })), { batchNumber: order.number?.replaceAll('/', '-') ?? '' }),
  });
  const unused = order.materials.some((line) => line.left !== '0');
  const submit = () =>
    send(check, {
      date: values.date,
      notes: values.notes,
      // Empty when an order is closed: nothing more was made.
      made: values.quantity.trim() || !values.close
        ? { quantity: values.quantity, batch: order.trackBatch ? { number: values.batchNumber, expiryDate: values.expiryDate || null, mrp: null } : null }
        : null,
      byproducts: values.byproducts.filter((line) => line.quantity.trim()).map((line) => ({ itemId: line.itemId, quantity: ownQuantity(line), batch: batchOf(line) })),
      close: values.close,
      lost: values.close ? values.lost : null,
      workerChallan: order.jobWork ? readWorkerChallan(values) : null,
    });
  return (
    <EntryDialog title={t('production.finish')} help={t('production.finishHelp', { item: order.item, unit: order.unit })} onClose={props.onClose} busy={busy} error={error} onSubmit={submit}>
      <div className="grid2">
        <TextField name="quantity" inputMode="decimal" className="num" value={values.quantity} wrong={wrong.has('made.quantity')} onText={(quantity) => set({ quantity })} />
        {order.trackBatch ? (
          <>
            <TextField name="batchNumber" value={values.batchNumber} wrong={wrong.has('made.batch.number')} onText={(batchNumber) => set({ batchNumber })} />
            <TextField name="expiryDate" type="date" value={values.expiryDate} wrong={wrong.has('made.batch.expiryDate')} onText={(expiryDate) => set({ expiryDate })} />
          </>
        ) : null}
        {order.jobWork ? <WorkerChallanFields values={values} wrong={wrong} set={set} /> : null}
      </div>
      {order.byproducts.length > 0 ? (
        <fieldset className="stack tight">
          <legend>{t('production.byproducts')}</legend>
          <ItemLines fixed lines={values.byproducts} wrong={wrong} prefix="byproducts" show={['newBatch']} onChange={(byproducts) => set({ byproducts })} />
        </fieldset>
      ) : null}
      <CheckField label={t('production.close')} checked={values.close} onCheck={(close) => set({ close })} />
      {values.close ? (
        <>
          <p className="muted">{t('production.closeHelp')}</p>
          {unused ? <p className="note">{t('production.unusedNote')}</p> : null}
          <TextField name="lostGoods" inputMode="decimal" className="num" value={values.lost} wrong={wrong.has('lost')} onText={(lost) => set({ lost })} />
        </>
      ) : null}
      <DayFields order={order} values={values} wrong={wrong} set={set} />
    </EntryDialog>
  );
}
