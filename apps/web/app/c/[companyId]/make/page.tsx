'use client';
import { makeGoodsSchema, type PostResult, type ProductionEntry, todayInIndia } from '@erp/shared';
import { useTranslations } from 'next-intl';
import type { FormEvent } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { CancelDocument, DocumentDialog, DocumentPage } from '../../../../components/documents.tsx';
import { TextField, useForm } from '../../../../components/form.tsx';
import { batchOf, type DraftItem, ItemLines, useWarehouses, WarehouseField } from '../../../../components/item-lines.tsx';
import type { Picked } from '../../../../components/pickers.tsx';
import { AmountFields, draftsOf, EntryLines, ownQuantity, RecipeField, Shortages, useEdits, useNeed } from '../../../../components/production.tsx';
import { useSavedMessage } from '../../../../components/purchases.tsx';
import { Dialog, ErrorNote } from '../../../../components/ui.tsx';
import { useChange } from '../../../../lib/hooks.ts';

interface Props {
  onClose: () => void;
  onDone: (message: string) => void;
}

export default function MakePage() {
  const t = useTranslations();
  return (
    <DocumentPage
      title={t('nav.make')}
      resource="production-entries"
      empty={t('production.makeEmpty')}
      add={{ label: t('production.make'), permission: 'production.manage' }}
      form={(close, done) => <MakeForm onClose={close} onDone={done} />}
      view={(id, close, done) => <View key={id} id={id} onClose={close} onDone={done} />}
    />
  );
}

/** Choose a recipe and a number. The rest is filled in, and can be changed to what really happened. */
function MakeForm({ onClose, onDone }: Props) {
  const t = useTranslations();
  const { path } = useCompany();
  const saved = useSavedMessage();
  const { busy, error, run } = useChange();
  const warehouses = useWarehouses();
  const today = todayInIndia();
  const { values, set, wrong, check } = useForm({
    recipe: null as Picked | null, quantity: '', unitId: null as string | null, warehouseId: null as string | null, date: today, notes: '',
    batchId: null as string | null, batchNumber: today.replaceAll('-', ''), expiryDate: '',
  });
  const warehouseId = values.warehouseId ?? warehouses.usual;
  const { recipe, unitId, key, need, error: failed } = useNeed(values.recipe?.id, warehouseId, values.quantity, values.unitId);
  const usedEdits = useEdits();
  const gainedEdits = useEdits();
  const apart = recipe?.kind === 'apart';
  const main = need?.main;
  // Taken apart: the one item that goes in, for its batch. Its quantity is above.
  const used = usedEdits.linesFor(key, () => (need ? draftsOf(apart && main ? [main] : need.lines.filter((line) => line.role === 'material')) : []));
  const gained = gainedEdits.linesFor(key, () =>
    draftsOf(need?.lines.filter((line) => line.role !== 'material' && line.quantity !== '0') ?? [], { batchNumber: values.batchNumber }));
  const body = {
    date: values.date,
    warehouseId,
    recipeId: values.recipe?.id,
    unitId,
    quantity: values.quantity,
    notes: values.notes,
    batch: !apart && main?.trackBatch ? { number: values.batchNumber, expiryDate: values.expiryDate || null, mrp: null } : null,
    batchId: apart ? (used[0]?.batchId ?? null) : null,
    used: apart || !need ? null : used.map((line) => ({ itemId: line.itemId, quantity: ownQuantity(line), batchId: line.batchId })),
    gained: need ? gained.map((line) => ({ itemId: line.itemId, quantity: ownQuantity(line), batch: batchOf(line) })) : null,
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!check(makeGoodsSchema, body)) return;
    const result = await run<PostResult>('POST', `${path}/production-entries`, body);
    if (result) onDone(saved(result));
  };
  const lines = (title: string, prefix: 'used' | 'gained', list: DraftItem[], edit: (lines: DraftItem[]) => void) => (
    <fieldset className="stack tight">
      <legend>{title}</legend>
      <ItemLines
        lines={list}
        wrong={wrong}
        prefix={prefix}
        show={prefix === 'used' ? ['batch', 'stock'] : ['newBatch']}
        // Only what the recipe names can come out. A missing one is taken off the list.
        fixed={apart || prefix === 'gained'}
        warehouseId={warehouseId}
        onChange={edit}
      />
    </fieldset>
  );
  return (
    <Dialog wide title={t('production.make')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <RecipeField value={values.recipe} wrong={wrong.has('recipeId') && !values.recipe} onPick={(next) => set({ recipe: next, unitId: null })} />
        {recipe ? (
          <>
            <p className="muted">{t(apart ? 'production.apartHelp' : 'production.makeHelp', { item: recipe.item })}</p>
            <div className="grid2">
              <AmountFields itemId={recipe.itemId} quantity={values.quantity} unitId={unitId} wrong={wrong} onChange={set} />
              <WarehouseField warehouses={warehouses.list ?? []} value={warehouseId} wrong={wrong.has('warehouseId')} onPick={(id) => set({ warehouseId: id })} />
              <TextField name="date" type="date" max={today} value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
              {!apart && main?.trackBatch ? (
                <>
                  <TextField name="batchNumber" value={values.batchNumber} wrong={wrong.has('batch.number')} onText={(batchNumber) => set({ batchNumber })} />
                  <TextField name="expiryDate" type="date" value={values.expiryDate} wrong={wrong.has('batch.expiryDate')} onText={(expiryDate) => set({ expiryDate })} />
                </>
              ) : null}
            </div>
          </>
        ) : null}
        {need && main ? (
          <>
            <Shortages lines={apart ? [main] : need.lines} />
            {apart ? (main.trackBatch ? lines(t('production.takenApart'), 'used', used, (next) => usedEdits.edit(key, next)) : null) : lines(t('production.used'), 'used', used, (next) => usedEdits.edit(key, next))}
            {gained.length > 0 || apart ? lines(t(apart ? 'production.parts' : 'production.byproducts'), 'gained', gained, (next) => gainedEdits.edit(key, next)) : null}
            <TextField name="narration" value={values.notes} wrong={wrong.has('notes')} onText={(notes) => set({ notes })} />
          </>
        ) : null}
        <ErrorNote error={failed ?? warehouses.error} />
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy || !need}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}

function View({ id, onClose, onDone }: Props & { id: string }) {
  const { can } = useCompany();
  return (
    <DocumentDialog<ProductionEntry> path={`production-entries/${id}`} title={(row) => row.recipe} onClose={onClose}>
      {(row) => (
        <>
          <p>{row.warehouse}</p>
          <EntryLines entry={row} />
          {row.state === 'posted' && can('production.manage') ? (
            <div className="row">
              <CancelDocument path={`production-entries/${id}`} number={row.number} from={row.date} onDone={onDone} />
            </div>
          ) : null}
        </>
      )}
    </DocumentDialog>
  );
}
