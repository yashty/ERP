'use client';
import { type Item, ITEM_KINDS, type ItemGroup, itemInputSchema, type Unit } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, Suspense, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { CheckField, SelectField, TextField, useForm } from '../../../../components/form.tsx';
import { MasterList, useOpenRecord } from '../../../../components/master-list.tsx';
import { Dialog, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { useChange, useLoad } from '../../../../lib/hooks.ts';

export default function ItemsPage() {
  return (
    <Suspense>
      <Items />
    </Suspense>
  );
}

function Items() {
  const t = useTranslations();
  const { path, can } = useCompany();
  const { open, show, close } = useOpenRecord();
  const groups = useLoad<ItemGroup[]>(`${path}/item-groups`);
  const [groupId, setGroupId] = useState('');
  const [saved, setSaved] = useState<string>();
  const [version, setVersion] = useState(0);
  return (
    <>
      <MasterList<Item>
        title={t('nav.items')}
        resource="items"
        {...(groupId ? { query: { groupId } } : {})}
        empty={t('items.empty')}
        saved={saved}
        version={version}
        onOpen={show}
        filters={
          groups.data?.length ? (
            <select aria-label={t('fields.group')} value={groupId} onChange={(event) => setGroupId(event.target.value)}>
              <option value="">{t('items.allGroups')}</option>
              {groups.data.map((group) => (
                <option key={group.id} value={group.id}>
                  {group.name}
                </option>
              ))}
            </select>
          ) : null
        }
        action={
          can('items.manage') ? (
            <button type="button" className="primary" onClick={() => show('new')}>
              {t('items.add')}
            </button>
          ) : null
        }
        columns={[
          { label: t('fields.sku'), cell: (item) => item.sku },
          { label: t('fields.group'), cell: (item) => item.groupName },
          { label: t('fields.hsnCode'), cell: (item) => item.hsnCode },
          { label: t('fields.unit'), cell: (item) => item.unitCode },
          { label: t('fields.salePrice'), number: true, cell: (item) => item.salePrice },
        ]}
      />
      {open ? (
        <ItemDialog
          key={open}
          id={open === 'new' ? undefined : open}
          groups={groups.data ?? []}
          onClose={close}
          onDone={(name) => {
            close();
            setSaved(name);
            setVersion((v) => v + 1);
            groups.reload();
          }}
        />
      ) : null}
    </>
  );
}

function ItemDialog(props: {
  id: string | undefined;
  groups: ItemGroup[];
  onClose: () => void;
  onDone: (name: string) => void;
}) {
  const t = useTranslations();
  const { path } = useCompany();
  const units = useLoad<Unit[]>(`${path}/units`);
  if (props.id) return <LoadedItem {...props} id={props.id} units={units.data} />;
  if (!units.data) return null;
  return (
    <Dialog wide title={t('items.add')} onClose={props.onClose}>
      <ItemForm units={units.data} groups={props.groups} onDone={props.onDone} />
    </Dialog>
  );
}

function LoadedItem(props: {
  id: string;
  units: Unit[] | undefined;
  groups: ItemGroup[];
  onClose: () => void;
  onDone: (name: string) => void;
}) {
  const t = useTranslations('app');
  const { path } = useCompany();
  const { data, error, reload } = useLoad<Item>(`${path}/items/${props.id}`);
  if (!data || !props.units) {
    return (
      <Dialog wide title={t('loading')} onClose={props.onClose}>
        {error ? <ErrorNote error={error} onRetry={reload} /> : <Loading />}
      </Dialog>
    );
  }
  return (
    <Dialog wide key="loaded" title={data.name} onClose={props.onClose}>
      <ItemForm item={data} units={props.units} groups={props.groups} onDone={props.onDone} />
    </Dialog>
  );
}

function ItemForm(props: {
  item?: Item;
  units: Unit[];
  groups: ItemGroup[];
  onDone: (name: string) => void;
}) {
  const t = useTranslations();
  const { path, can } = useCompany();
  const { busy, error, run } = useChange();
  const { item, units, groups } = props;
  const form = useForm({
    name: item?.name ?? '',
    sku: item?.sku ?? '',
    barcode: item?.barcode ?? '',
    kind: item?.kind ?? 'stocked',
    hsnCode: item?.hsnCode ?? '',
    group: item?.groupName ?? '',
    unitId: item?.unitId ?? units.find((unit) => unit.code === 'PCS')?.id ?? units[0]?.id ?? '',
    packs: item?.packs ?? [],
    mrp: item?.mrp ?? '',
    salePrice: item?.salePrice ?? '',
    trackBatch: item?.trackBatch ?? false,
    trackExpiry: item?.trackExpiry ?? false,
    isActive: item?.isActive ?? true,
  });
  const { values, set, wrong } = form;
  const manage = can('items.manage');
  const unitOptions = units
    .filter((unit) => unit.isActive || unit.id === item?.unitId)
    .map((unit) => ({ value: unit.id, label: `${unit.code} (${unit.name})` }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const { group, ...rest } = values;
    const wanted = group.trim();
    let groupId = groups.find((g) => g.name.toLowerCase() === wanted.toLowerCase())?.id ?? null;
    if (!form.check(itemInputSchema, { ...rest, groupId })) return;
    if (wanted && !groupId) {
      const made = await run<ItemGroup>('POST', `${path}/item-groups`, { name: wanted });
      if (!made) return;
      groups.push(made); // Do not add it again if saving the item fails.
      groupId = made.id;
    }
    const input = { ...rest, groupId };
    const result = item
      ? await run<Item>('PUT', `${path}/items/${item.id}`, { ...input, rowVersion: item.rowVersion })
      : await run<Item>('POST', `${path}/items`, input);
    if (result) props.onDone(result.name);
  };

  return (
    <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
      <fieldset className="bare" disabled={!manage}>
        <div className="grid2">
          <TextField span name="name" value={values.name} wrong={wrong.has('name')} onText={(name) => set({ name })} />
          <TextField name="sku" value={values.sku} wrong={wrong.has('sku')} onText={(sku) => set({ sku: sku.toUpperCase() })} />
          <TextField name="barcode" value={values.barcode} wrong={wrong.has('barcode')} onText={(barcode) => set({ barcode })} />
          <SelectField
            name="kind"
            value={values.kind}
            options={ITEM_KINDS.map((value) => ({ value, label: t(`items.${value}`) }))}
            onPick={(kind) => set({ kind, ...(kind === 'service' ? { trackBatch: false, trackExpiry: false } : {}) })}
          />
          <TextField name="group" list="groups" maxLength={100} value={values.group} note={t('items.groupHelp')} onText={(group) => set({ group })} />
          <datalist id="groups">
            {groups.map((group) => (
              <option key={group.id} value={group.name} />
            ))}
          </datalist>
          <TextField name="hsnCode" inputMode="numeric" maxLength={8} value={values.hsnCode} wrong={wrong.has('hsnCode')} onText={(hsnCode) => set({ hsnCode })} />
          <SelectField name="unit" value={values.unitId} options={unitOptions} onPick={(unitId) => set({ unitId })} />
          <TextField name="salePrice" inputMode="decimal" value={values.salePrice} wrong={wrong.has('salePrice')} onText={(salePrice) => set({ salePrice })} />
          <TextField name="mrp" inputMode="decimal" value={values.mrp} wrong={wrong.has('mrp')} onText={(mrp) => set({ mrp })} />
        </div>
        <fieldset>
          <legend>{t('items.packs')}</legend>
          <p className="small muted">{t('items.packHelp')}</p>
          {values.packs.map((pack, index) => {
            const change = (part: Partial<typeof pack>) =>
              set({ packs: values.packs.map((p, i) => (i === index ? { ...p, ...part } : p)) });
            return (
              <div key={index} className="grid2">
                <SelectField name="packUnit" value={pack.unitId} wrong={wrong.has('packs')} options={unitOptions} onPick={(unitId) => change({ unitId })} />
                <TextField name="packQuantity" inputMode="decimal" value={pack.quantity} wrong={wrong.has(`packs.${index}.quantity`)} onText={(quantity) => change({ quantity })} />
                <button type="button" className="link" onClick={() => set({ packs: values.packs.filter((_, i) => i !== index) })}>
                  {t('masters.remove')}
                </button>
              </div>
            );
          })}
          <button
            type="button"
            className="link"
            onClick={() => {
              const used = [values.unitId, ...values.packs.map((pack) => pack.unitId)];
              const next =
                units.find((unit) => unit.code === 'BOX' && !used.includes(unit.id)) ??
                units.find((unit) => !used.includes(unit.id));
              if (next) set({ packs: [...values.packs, { unitId: next.id, quantity: '' }] });
            }}
          >
            {t('items.addPack')}
          </button>
        </fieldset>
        <div>
          {values.kind === 'stocked' ? (
            <>
              <CheckField
                label={t('fields.trackBatch')}
                checked={values.trackBatch}
                onCheck={(trackBatch) => set({ trackBatch, trackExpiry: trackBatch && values.trackExpiry })}
              />
              <CheckField
                label={t('fields.trackExpiry')}
                checked={values.trackExpiry}
                onCheck={(trackExpiry) => set({ trackExpiry, trackBatch: trackExpiry || values.trackBatch })}
              />
            </>
          ) : null}
          {item ? <CheckField label={t('masters.isActive')} checked={values.isActive} onCheck={(isActive) => set({ isActive })} /> : null}
        </div>
        <p className="small muted">{t('items.taxLater')}</p>
      </fieldset>
      {wrong.size > 0 ? (
        <p className="hint-error" role="alert">
          {t('masters.fixFields')}
        </p>
      ) : null}
      <ErrorNote error={error} />
      {manage ? (
        <button type="submit" className="primary" disabled={busy}>
          {t('app.save')}
        </button>
      ) : null}
    </form>
  );
}
