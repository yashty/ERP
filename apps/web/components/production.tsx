'use client';
import {
  type BatchFound,
  decimal,
  type Item,
  type Need,
  type ProductionEntry,
  type ProductionSetting,
  quantitySchema,
  type Recipe,
  type RecipePage,
  type Unit,
} from '@erp/shared';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { api } from '../lib/api.ts';
import { rupees } from '../lib/format.ts';
import { useChange, useLoad } from '../lib/hooks.ts';
import { useCompany } from './company.tsx';
import { ItemName, LinesTable, Totals } from './documents.tsx';
import { CheckField, Field, type FieldName, TextField } from './form.tsx';
import { type DraftItem, draftOf } from './item-lines.tsx';
import type { Picked } from './pickers.tsx';
import { SuggestBox } from './search.tsx';
import { ErrorNote, Loading } from './ui.tsx';

/** What Make goods, production orders, recipes and tracing share. */

type RecipeKind = Recipe['kind'];

/** Something found by typing part of its name, with a way to change it. */
function PickField(props: {
  name: FieldName;
  label: string;
  value: Picked | null;
  wrong: boolean;
  fixed?: boolean;
  find: (q: string) => Promise<(Picked & { detail: string })[]>;
  onPick: (picked: Picked | null) => void;
}) {
  const t = useTranslations();
  const { value } = props;
  return (
    <Field name={props.name} span {...(props.wrong ? { wrong: true } : {})}>
      {(control) =>
        value ? (
          <div className="row between chosen">
            <strong>{value.name}</strong>
            {props.fixed ? null : (
              <button type="button" className="link" onClick={() => props.onPick(null)}>
                {t('money.change')}
              </button>
            )}
          </div>
        ) : (
          <SuggestBox
            inputId={control.id}
            label={props.label}
            find={async (q) => (await props.find(q)).map((row) => ({ ...row, kind: 'item' as const }))}
            onPick={({ id, name }) => props.onPick({ id, name })}
          />
        )
      }
    </Field>
  );
}

export function RecipeField(props: { kind?: RecipeKind; value: Picked | null; wrong: boolean; onPick: (recipe: Picked | null) => void }) {
  const t = useTranslations('production');
  const { path } = useCompany();
  return (
    <PickField
      {...props}
      name="recipe"
      label={t('findRecipe')}
      find={async (q) => {
        const query = new URLSearchParams({ q, ...(props.kind ? { kind: props.kind } : {}) });
        const { items } = await api<RecipePage>(`${path}/recipes?${query}`);
        return items.slice(0, 8).map(({ id, name, item }) => ({ id, name, detail: item }));
      }}
    />
  );
}

export function ItemField(props: { value: Picked | null; wrong: boolean; fixed: boolean; onPick: (item: Picked | null) => void }) {
  const t = useTranslations('production');
  const { path } = useCompany();
  return (
    <PickField
      {...props}
      name="item"
      label={t('findItem')}
      find={async (q) => {
        const { items } = await api<{ items: Item[] }>(`${path}/items?${new URLSearchParams({ q, limit: '8' })}`);
        return items.filter((item) => item.kind === 'stocked').map(({ id, name, sku }) => ({ id, name, detail: sku ?? '' }));
      }}
    />
  );
}

/** How many, in the unit of the item or one of its packs. */
export function AmountFields(props: {
  itemId: string | undefined;
  quantity: string;
  unitId: string | null;
  wrong: ReadonlySet<string>;
  onChange: (part: { quantity?: string; unitId?: string }) => void;
}) {
  const { path } = useCompany();
  const units = useLoad<Unit[]>(`${path}/units`);
  const { data: item } = useLoad<Item>(props.itemId ? `${path}/items/${props.itemId}` : null);
  const own = item && item.id === props.itemId ? [item.unitId, ...item.packs.map((pack) => pack.unitId)] : [];
  return (
    <>
      <TextField
        name="quantity"
        inputMode="decimal"
        className="num"
        value={props.quantity}
        wrong={props.wrong.has('quantity')}
        onText={(quantity) => props.onChange({ quantity })}
      />
      <Field name="unit" {...(props.wrong.has('unitId') ? { wrong: true } : {})}>
        {(control) => (
          <select {...control} value={props.unitId ?? own[0] ?? ''} onChange={(event) => props.onChange({ unitId: event.target.value })}>
            {own.map((id) => (
              <option key={id} value={id}>
                {units.data?.find((unit) => unit.id === id)?.code}
              </option>
            ))}
          </select>
        )}
      </Field>
    </>
  );
}

/** The recipe worked out for a quantity, as soon as there is one. */
export function useNeed(recipeId: string | undefined, warehouseId: string | null, quantity: string, unitId: string | null) {
  const { path } = useCompany();
  const recipe = useLoad<Recipe>(recipeId ? `${path}/recipes/${recipeId}` : null);
  const shown = recipe.data?.id === recipeId ? recipe.data : undefined;
  const unit = unitId ?? shown?.unitId ?? null;
  const ready = shown && warehouseId && unit && quantitySchema.safeParse(quantity).success;
  const key = ready ? new URLSearchParams({ warehouseId, unitId: unit, quantity: quantity.trim() }).toString() : null;
  const need = useLoad<Need>(ready ? `${path}/recipes/${recipeId}/need?${key}` : null);
  return { recipe: shown, unitId: unit, key: key && `${recipeId}?${key}`, need: ready ? need.data : undefined, error: recipe.error ?? need.error };
}

type NeedLine = Pick<Need['lines'][number], 'itemId' | 'item' | 'unitId' | 'trackBatch' | 'trackExpiry'> & { quantity: string; free?: string };
/** Lines that can be changed, in the items' own units. */
export const draftsOf = (lines: readonly NeedLine[], more: Partial<DraftItem> = {}): DraftItem[] =>
  lines.map((line) =>
    draftOf(
      { id: line.itemId, name: line.item, unitId: line.unitId, packs: [], trackBatch: line.trackBatch, trackExpiry: line.trackExpiry },
      { key: line.itemId, quantity: line.quantity, stock: line.free ?? null, ...(line.trackBatch ? more : {}) },
    ),
  );

/** An item that was added by hand may be counted in packs. The server wants the item's own unit. */
export function ownQuantity(line: DraftItem): string {
  const size = line.units.find((unit) => unit.id === line.unitId)?.quantity ?? '1';
  return quantitySchema.safeParse(line.quantity).success ? decimal(line.quantity.trim()).times(size).toFixed() : line.quantity;
}

export function Shortages({ lines, outside = false }: { lines: readonly { itemId: string; item: string; short: string; unit: string }[]; outside?: boolean }) {
  const t = useTranslations('production');
  const missing = lines.filter((line) => line.short !== '0');
  if (missing.length === 0) return null;
  return (
    <p className="note" role="status">
      {t(outside ? 'missingOutside' : 'missing', { list: missing.map((line) => `${line.item}: ${line.short} ${line.unit}`).join(', ') })}
    </p>
  );
}

/** What one entry did, and what it cost for those who may know. */
export function EntryLines({ entry, outside = false }: { entry: ProductionEntry; outside?: boolean }) {
  const t = useTranslations();
  const { cost } = entry;
  return (
    <>
      <LinesTable
        lines={entry.lines}
        name={(line) => <ItemName line={line} />}
        columns={[
          { label: t('production.did'), cell: (line) => t(entry.kind === 'apart' ? `production.apartRoles.${line.role}` : `production.roles.${line.role}`) },
          { label: t('fields.quantity'), cell: (line) => `${line.quantity} ${line.unit}` },
          cost !== null && { label: t('stock.value'), cell: (line) => rupees(line.value ?? '0') },
        ]}
      />
      {cost ? (
        <Totals
          rows={[
            [t('production.cost.materials'), cost.materials],
            cost.work !== '0.00' && [t(outside ? 'jobWork.charge' : 'production.cost.work'), cost.work],
            cost.byproducts !== '0.00' && [t('production.cost.byproducts'), cost.byproducts],
            cost.loss !== '0.00' && [t('production.cost.loss'), cost.loss],
            [t('production.cost.goods'), cost.goods],
          ]}
        />
      ) : null}
    </>
  );
}

/** Finds a batch by its number or its item. */
export function BatchFinder({ onPick }: { onPick: (id: string) => void }) {
  const t = useTranslations('trace');
  const { path } = useCompany();
  return (
    <SuggestBox
      label={t('find')}
      find={async (q) =>
        (await api<BatchFound>(`${path}/trace/batches?${new URLSearchParams({ q })}`)).slice(0, 12).map((row) => ({
          kind: 'item' as const,
          id: row.batchId,
          name: row.number,
          detail: row.item,
        }))
      }
      onPick={({ id }) => onPick(id)}
    />
  );
}

/** The switch in the company settings. */
export function ProductionSettings() {
  const t = useTranslations('production');
  const { path, can } = useCompany();
  const { data, error, reload } = useLoad<ProductionSetting>(`${path}/production-settings`);
  const { busy, error: failed, run } = useChange();
  if (error?.code === 'forbidden') return null;
  return (
    <section className="panel stack tight">
      <h2>{t('setting')}</h2>
      <CheckField
        label={t('switch')}
        checked={data?.on ?? false}
        disabled={!data || busy || !can('company.manage')}
        onCheck={(on) => {
          // The menu changes, so load the page again.
          if (data) void run('PUT', `${path}/production-settings`, { on, rowVersion: data.rowVersion }).then((result) => result && window.location.reload());
        }}
      />
      <p className="small muted">{t('switchHelp')}</p>
      {!data && !error ? <Loading /> : null}
      <ErrorNote error={error ?? failed} onRetry={reload} />
    </section>
  );
}

/** After the shared rules marked `lines.3.quantity`, the same marks for the part of the lines that starts at `from`. */
export const marksFrom = (wrong: ReadonlySet<string>, from: number, count: number): ReadonlySet<string> =>
  new Set(
    [...wrong].flatMap((path) => {
      const [, index, ...rest] = path.split('.');
      const at = Number(index) - from;
      return path.startsWith('lines.') && at >= 0 && at < count ? [['lines', at, ...rest].join('.')] : [];
    }),
  );

/** Changes a person made to suggested lines. They hold as long as the suggestion is the same. */
export function useEdits() {
  const [edits, setEdits] = useState<{ key: string | null; lines: DraftItem[] }>();
  return {
    linesFor: (key: string | null, suggested: () => DraftItem[]) => (edits && edits.key === key ? edits.lines : suggested()),
    isEdited: (key: string | null) => edits !== undefined && edits.key === key,
    edit: (key: string | null, lines: DraftItem[]) => setEdits({ key, lines }),
  };
}
