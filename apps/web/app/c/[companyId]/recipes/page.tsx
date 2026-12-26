'use client';
import { createRecipeSchema, RECIPE_KINDS, type Recipe, type RecipeRole, type RecipeRow } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { LinesTable } from '../../../../components/documents.tsx';
import { CheckField, SelectField, TextField, useForm } from '../../../../components/form.tsx';
import { type DraftItem, draftsFrom, ItemLines } from '../../../../components/item-lines.tsx';
import type { Picked } from '../../../../components/pickers.tsx';
import { AmountFields, ItemField, marksFrom } from '../../../../components/production.tsx';
import { Dialog, Done, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { type ApiError, toApiError } from '../../../../lib/api.ts';
import { rupees, useFormat } from '../../../../lib/format.ts';
import { useChange, useLoad, usePages } from '../../../../lib/hooks.ts';

interface Start {
  recipe: Recipe | null;
  materials: DraftItem[];
  others: DraftItem[];
}

export default function RecipesPage() {
  const t = useTranslations();
  const { path, can } = useCompany();
  const [q, setQ] = useState('');
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<string>();
  const [start, setStart] = useState<Start>();
  const [saved, setSaved] = useState(false);
  const list = usePages<RecipeRow>(`${path}/recipes?${new URLSearchParams({ q, show: all ? 'all' : 'active' })}`);
  return (
    <>
      <div className="row between">
        <h1>{t('nav.recipes')}</h1>
        {can('production.recipes') ? (
          <button type="button" className="primary" onClick={() => setStart({ recipe: null, materials: [], others: [] })}>
            {t('production.addRecipe')}
          </button>
        ) : null}
      </div>
      <Done>{saved ? t('production.recipeSaved') : undefined}</Done>
      <div className="row">
        <input type="search" aria-label={t('masters.search')} placeholder={t('masters.search')} value={q} onChange={(event) => setQ(event.target.value)} />
        <CheckField label={t('production.showOff')} checked={all} onCheck={setAll} />
      </div>
      <ErrorNote error={list.error} onRetry={list.reload} />
      {!list.items && !list.error ? <Loading /> : null}
      {list.items?.length === 0 ? <p className="muted">{q ? t('masters.none') : t('production.recipesEmpty')}</p> : null}
      {list.items?.length ? (
        <div className="scroll">
          <table className="cards">
            <thead>
              <tr>
                <th>{t('fields.name')}</th>
                <th>{t('fields.kind')}</th>
                <th>{t('documents.item')}</th>
                <th className="num">{t('production.version')}</th>
              </tr>
            </thead>
            <tbody>
              {list.items.map((row) => (
                <tr key={row.id}>
                  <td>
                    <button type="button" className="link" onClick={() => setOpen(row.id)}>
                      {row.name}
                    </button>
                    {row.isActive ? null : <span className="tag">{t('masters.off')}</span>}
                  </td>
                  <td data-label={t('fields.kind')}>{t(`production.kinds.${row.kind}`)}</td>
                  <td data-label={t('documents.item')}>{row.item}</td>
                  <td data-label={t('production.version')} className="num">
                    {row.version}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {list.more ? (
        <div>
          <button type="button" onClick={list.more}>
            {t('masters.more')}
          </button>
        </div>
      ) : null}
      {open ? (
        <View
          id={open}
          onClose={() => setOpen(undefined)}
          onEdit={(next) => {
            setOpen(undefined);
            setStart(next);
          }}
        />
      ) : null}
      {start ? (
        <RecipeForm
          start={start}
          onClose={() => setStart(undefined)}
          onDone={() => {
            setStart(undefined);
            setSaved(true);
            list.reload();
          }}
        />
      ) : null}
    </>
  );
}

function View({ id, onClose, onEdit }: { id: string; onClose: () => void; onEdit: (start: Start) => void }) {
  const t = useTranslations();
  const format = useFormat();
  const { path, can } = useCompany();
  const [version, setVersion] = useState<string>();
  const [failed, setFailed] = useState<ApiError>();
  const { data, error, reload } = useLoad<Recipe>(`${path}/recipes/${id}${version ? `?version=${version}` : ''}`, { keep: true });
  const edit = async (recipe: Recipe) => {
    try {
      const drafts = await draftsFrom(path, recipe.lines);
      const of = (roles: RecipeRole[]) =>
        recipe.lines.flatMap((line) => {
          const draft = drafts.find(({ sourceId }) => sourceId === line.id);
          return draft && roles.includes(line.role)
            ? [{ ...draft, sourceId: null, price: line.rate ?? '', discount: line.share ?? (line.waste === '0' ? '' : line.waste) }]
            : [];
        });
      onEdit({ recipe, materials: of(['material']), others: of(['byproduct', 'part']) });
    } catch (e) {
      setFailed(toApiError(e));
    }
  };
  return (
    <Dialog wide title={data?.name ?? t('app.loading')} onClose={onClose}>
      <ErrorNote error={error ?? failed} onRetry={reload} />
      {data ? (
        <div className="stack">
          <p>{t(data.kind === 'make' ? 'production.makes' : 'production.takesApart', { quantity: data.quantity, unit: data.unit, item: data.item })}</p>
          {data.versions.length > 1 ? (
            <SelectField
              name="version"
              value={String(data.shown)}
              options={data.versions.map(({ number, at, by }) => ({ value: String(number), label: t('production.versionOf', { number, date: format.date(at.slice(0, 10)), name: by }) }))}
              onPick={setVersion}
            />
          ) : null}
          <LinesTable
            lines={data.lines}
            name={(line) => line.item}
            columns={[
              data.kind === 'make' && { label: t('production.did'), cell: (line) => t(`production.recipeRoles.${line.role}`) },
              { label: t('fields.quantity'), cell: (line) => `${line.quantity} ${line.unit}` },
              data.kind === 'make' && { label: t('fields.wastePercent'), cell: (line) => (line.role === 'material' ? line.waste : '–') },
              data.lines.some((line) => line.rate !== null) && { label: t('fields.byproductRate'), cell: (line) => (line.rate === null ? '–' : rupees(line.rate)) },
              data.lines.some((line) => line.share !== null) && { label: t('fields.costShare'), cell: (line) => line.share ?? '–' },
            ]}
          />
          {data.workRate ? <p>{t('production.workOf', { amount: rupees(data.workRate) })}</p> : null}
          {data.notes ? <p>{data.notes}</p> : null}
          {can('production.recipes') && data.shown === data.version ? (
            <div>
              <button type="button" onClick={() => void edit(data)}>
                {t('production.changeRecipe')}
              </button>
            </div>
          ) : null}
        </div>
      ) : error ? null : (
        <Loading />
      )}
    </Dialog>
  );
}

function RecipeForm({ start, onClose, onDone }: { start: Start; onClose: () => void; onDone: () => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const { recipe } = start;
  const { values, set, wrong, check } = useForm({
    kind: recipe?.kind ?? ('make'),
    name: recipe?.name ?? '',
    item: recipe ? { id: recipe.itemId, name: recipe.item } : (null as Picked | null),
    unitId: recipe?.unitId ?? (null as string | null),
    quantity: recipe?.quantity ?? '1',
    workRate: recipe?.workRate ?? '',
    notes: recipe?.notes ?? '',
    isActive: recipe?.isActive ?? true,
    lines: start.materials,
    others: start.others,
  });
  const item = useLoad<{ id: string; unitId: string }>(values.item ? `${path}/items/${values.item.id}` : null);
  const make = values.kind === 'make';
  const materials = make ? values.lines : [];
  const unitId = values.unitId ?? (item.data?.id === values.item?.id ? item.data?.unitId : undefined);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const line = ({ itemId, unitId: unit, quantity }: DraftItem) => ({ itemId, unitId: unit, quantity });
    const input = {
      kind: values.kind,
      name: values.name || values.item?.name,
      itemId: values.item?.id,
      unitId,
      quantity: values.quantity,
      workRate: make ? values.workRate : null,
      notes: values.notes,
      lines: [
        ...materials.map((draft) => ({ ...line(draft), role: 'material', waste: draft.discount })),
        ...values.others.map((draft) => ({ ...line(draft), ...(make ? { role: 'byproduct', rate: draft.price } : { role: 'part', share: draft.discount }) })),
      ],
    };
    if (!check(createRecipeSchema, input)) return;
    const result = recipe
      ? await run('PUT', `${path}/recipes/${recipe.id}`, { ...input, isActive: values.isActive, rowVersion: recipe.rowVersion })
      : await run('POST', `${path}/recipes`, input);
    if (result) onDone();
  };
  const twice = [...wrong].some((at) => /^lines\.\d+\.itemId$/.test(at));
  return (
    <Dialog wide title={t(recipe ? 'production.changeRecipe' : 'production.addRecipe')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        {recipe ? null : (
          <SelectField
            name="kind"
            value={values.kind}
            options={RECIPE_KINDS.map((kind) => ({ value: kind, label: t(`production.kinds.${kind}`) }))}
            onPick={(kind) => set({ kind, lines: [], others: [] })}
          />
        )}
        <ItemField value={values.item} fixed={recipe !== null} wrong={wrong.has('itemId') && !values.item} onPick={(next) => set({ item: next, unitId: null })} />
        <div className="grid2">
          <AmountFields itemId={values.item?.id} quantity={values.quantity} unitId={unitId ?? null} wrong={wrong} onChange={set} />
          <TextField name="name" placeholder={values.item?.name} value={values.name} wrong={wrong.has('name') && (values.name !== '' || !values.item)} onText={(name) => set({ name })} />
          {make ? <TextField name="workRate" inputMode="decimal" className="num" note={t('production.workHelp')} value={values.workRate} wrong={wrong.has('workRate')} onText={(workRate) => set({ workRate })} /> : null}
        </div>
        {make ? (
          <fieldset className="stack tight">
            <legend>{t('production.materials')}</legend>
            <ItemLines
              lines={values.lines}
              wrong={wrong.has('lines') ? new Set(['lines']) : marksFrom(wrong, 0, materials.length)}
              show={['waste']}
              onChange={(lines) => set({ lines })}
            />
          </fieldset>
        ) : null}
        <details open={!make || values.others.length > 0}>
          <summary>{t(make ? 'production.byproducts' : 'production.parts')}</summary>
          <div className="stack tight inside">
            <p className="small muted">{t(make ? 'production.byproductHelp' : 'production.shareHelp')}</p>
            <ItemLines
              lines={values.others}
              wrong={!make && wrong.has('lines') ? new Set(['lines']) : marksFrom(wrong, materials.length, values.others.length)}
              show={make ? ['byproductRate'] : ['costShare']}
              onChange={(others) => set({ others, lines: values.lines })}
            />
          </div>
        </details>
        {wrong.has('shares') ? <p className="hint-error">{t('production.sharesWrong')}</p> : null}
        {twice ? <p className="hint-error">{t('production.twice')}</p> : null}
        <TextField name="narration" value={values.notes} wrong={wrong.has('notes')} onText={(notes) => set({ notes })} />
        {recipe ? (
          <>
            <CheckField label={t('production.recipeOn')} checked={values.isActive} onCheck={(isActive) => set({ isActive })} />
            <p className="small muted">{t('production.versionHelp')}</p>
          </>
        ) : null}
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}
