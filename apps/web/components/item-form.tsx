'use client';
import { financialYearOf, type Item, type ItemGroup, ITEM_KINDS, itemInputSchema, type TaxStatus, todayInIndia, type Unit } from '@erp/shared';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { type FormEvent, useState } from 'react';
import { useChange, useLoad } from '../lib/hooks.ts';
import { useCompany } from './company.tsx';
import { CheckField, SelectField, TextField, useForm } from './form.tsx';
import { LabelDialog } from './labels.tsx';
import { Dialog, ErrorNote, Loading } from './ui.tsx';

export function ItemDialog(props: {
  id: string | undefined;
  groups: ItemGroup[];
  onClose: () => void;
  onDone: (name: string, item: Item) => void;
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
  onDone: (name: string, item: Item) => void;
}) {
  const t = useTranslations('app');
  const words = useTranslations('labels');
  const { path } = useCompany();
  const [labels, setLabels] = useState(false);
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
      {data.kind === 'stocked' && (data.barcode ?? data.sku) ? (
        <p>
          <button type="button" onClick={() => setLabels(true)}>
            {words('print')}
          </button>
        </p>
      ) : null}
      <ItemForm item={data} units={props.units} groups={props.groups} onDone={props.onDone} />
      {labels ? <LabelDialog title={data.name} item={data} from={`items/${data.id}/labels`} onClose={() => setLabels(false)} /> : null}
    </Dialog>
  );
}

function ItemForm(props: {
  item?: Item;
  units: Unit[];
  groups: ItemGroup[];
  onDone: (name: string, item: Item) => void;
}) {
  const t = useTranslations();
  const { path, can, company } = useCompany();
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
    checkOnArrival: item?.checkOnArrival ?? false,
    trackSerial: item?.trackSerial ?? false,
    warrantyMonths: item?.warrantyMonths?.toString() ?? '',
    isActive: item?.isActive ?? true,
  });
  const { values, set, wrong } = form;
  const manage = can('items.manage');
  const gst = useLoad<TaxStatus>(`${path}/gst`);
  const [rate, setRate] = useState('');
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
    if (!result) return;
    if (rate && !item) {
      // The item is saved. A rate that fails can be set again on the GST rates page.
      const [treatment, gstRate] = rate.split(':');
      const from = `${financialYearOf(todayInIndia())}-04-01`;
      await run('PUT', `${path}/gst-rates`, { itemIds: [result.id], from, treatment, gstRate, cessRate: '0' });
    }
    props.onDone(result.name, result);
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
            onPick={(kind) => set({ kind, ...(kind === 'service' ? { trackBatch: false, trackExpiry: false, checkOnArrival: false, trackSerial: false } : {}) })}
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
              <CheckField label={t('fields.checkOnArrival')} checked={values.checkOnArrival} onCheck={(checkOnArrival) => set({ checkOnArrival })} />
              <CheckField label={t('fields.trackSerial')} checked={values.trackSerial} onCheck={(trackSerial) => set({ trackSerial })} />
              {values.trackSerial ? (
                <TextField name="warrantyMonths" inputMode="numeric" value={values.warrantyMonths} wrong={wrong.has('warrantyMonths')} onText={(warrantyMonths) => set({ warrantyMonths })} />
              ) : null}
            </>
          ) : null}
          {item ? <CheckField label={t('masters.isActive')} checked={values.isActive} onCheck={(isActive) => set({ isActive })} /> : null}
        </div>
        {gst.data?.ruleSet && !item ? (
          <SelectField
            name="gstRate"
            value={rate}
            note={t('gst.cessLater')}
            options={[
              ...gst.data.rates.map((r) => ({ value: `taxable:${r}`, label: `${r}%` })),
              ...(['nil', 'exempt', 'non_gst'] as const).map((kind) => ({ value: `${kind}:0`, label: t(`gst.treatments.${kind}`) })),
            ]}
            empty={t('masters.choose')}
            onEmpty={() => setRate('')}
            onPick={setRate}
          />
        ) : null}
        {gst.data && !gst.data.ruleSet ? <p className="small muted">{t('items.taxLater')}</p> : null}
        {gst.data?.ruleSet && item ? <Link href={`/c/${company.id}/gst-rates?q=${encodeURIComponent(item.name)}`}>{t('gst.rateOfItem')}</Link> : null}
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
