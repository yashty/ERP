'use client';
import { createSchemeSchema, type Item, type PriceList, type Scheme, todayInIndia } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { CheckField, Field, type FieldName, SelectField, TextField } from '../../../../components/form.tsx';
import { SuggestBox } from '../../../../components/search.tsx';
import { SimpleSetup } from '../../../../components/simple-setup.tsx';
import { api } from '../../../../lib/api.ts';
import { useFormat } from '../../../../lib/format.ts';
import { useLoad } from '../../../../lib/hooks.ts';

type Values = Pick<Scheme, 'name' | 'itemId' | 'buyQuantity' | 'freeItemId' | 'freeQuantity' | 'discount' | 'priceListId' | 'validFrom' | 'validTo' | 'isActive'>;

export default function SchemesPage() {
  const t = useTranslations();
  const format = useFormat();
  const { path } = useCompany();
  const lists = useLoad<PriceList[]>(`${path}/price-lists`);
  const today = todayInIndia();
  return (
    <SimpleSetup<Scheme, Values>
      title={t('nav.schemes')}
      help={t('schemes.help')}
      resource="schemes"
      addLabel={t('schemes.add')}
      schema={createSchemeSchema}
      columns={[
        { label: t('fields.item'), cell: (scheme) => scheme.item },
        { label: t('schemes.gives'), cell: (scheme) => <Offer scheme={scheme} /> },
        {
          label: t('schemes.runs'),
          cell: ({ validFrom, validTo }) => (validTo ? t('schemes.fromTo', { from: format.date(validFrom), to: format.date(validTo) }) : t('schemes.since', { from: format.date(validFrom) })),
        },
        { label: t('schemes.who'), cell: (scheme) => scheme.priceList ?? t('schemes.everyone') },
      ]}
      tags={(scheme) => {
        const tag = !scheme.isActive ? t('masters.off') : scheme.validTo && scheme.validTo < today ? t('schemes.over') : scheme.validFrom > today ? t('schemes.later') : null;
        return tag ? <span className="tag">{tag}</span> : null;
      }}
      start={(scheme) => ({
        name: scheme?.name ?? '',
        itemId: scheme?.itemId ?? '',
        buyQuantity: scheme?.buyQuantity ?? '',
        freeItemId: scheme?.freeItemId ?? null,
        freeQuantity: scheme ? scheme.freeQuantity : '',
        discount: scheme?.discount ?? null,
        priceListId: scheme?.priceListId ?? null,
        validFrom: scheme?.validFrom ?? today,
        validTo: scheme?.validTo ?? null,
        isActive: scheme?.isActive ?? true,
      })}
      fields={({ values, set, wrong }, scheme) => (
        <>
          <TextField name="name" value={values.name} wrong={wrong.has('name')} onText={(name) => set({ name })} />
          <ItemField
            name="item"
            start={scheme?.item ?? null}
            wrong={wrong.has('itemId')}
            // Usually the same thing is given free.
            onPick={(itemId) => set({ itemId, ...(values.discount === null && (!values.freeItemId || values.freeItemId === values.itemId) ? { freeItemId: itemId || null } : {}) })}
          />
          <TextField name="buyQuantity" inputMode="decimal" className="num" value={values.buyQuantity} wrong={wrong.has('buyQuantity')} note={t('schemes.ownUnit')} onText={(buyQuantity) => set({ buyQuantity })} />
          <SelectField
            name="schemeKind"
            value={values.discount === null ? 'free' : 'discount'}
            options={(['free', 'discount'] as const).map((value) => ({ value, label: t(`schemes.kinds.${value}`) }))}
            onPick={(kind) => set(kind === 'free' ? { discount: null, freeItemId: values.itemId || null, freeQuantity: '' } : { discount: '', freeItemId: null, freeQuantity: null })}
          />
          {values.discount === null ? (
            <>
              <ItemField
                key={values.freeItemId === values.itemId ? 'same' : 'other'}
                name="freeItem"
                start={values.freeItemId === null ? null : values.freeItemId === values.itemId ? t('schemes.sameItem') : (scheme?.freeItem ?? t('schemes.sameItem'))}
                wrong={wrong.has('freeItemId')}
                onPick={(id) => set({ freeItemId: id || null })}
              />
              <TextField name="freeQuantity" inputMode="decimal" className="num" value={values.freeQuantity} wrong={wrong.has('freeQuantity')} onText={(freeQuantity) => set({ freeQuantity })} />
            </>
          ) : (
            <TextField name="discountPercent" inputMode="decimal" className="num" value={values.discount} wrong={wrong.has('discount')} onText={(discount) => set({ discount })} />
          )}
          <SelectField
            name="priceList"
            value={values.priceListId}
            options={(lists.data ?? []).filter((list) => list.isActive || list.id === values.priceListId).map(({ id, name }) => ({ value: id, label: name }))}
            empty={t('schemes.everyone')}
            onEmpty={() => set({ priceListId: null })}
            onPick={(priceListId) => set({ priceListId })}
          />
          <TextField name="from" type="date" value={values.validFrom} wrong={wrong.has('validFrom')} onText={(validFrom) => set({ validFrom })} />
          <TextField name="to" type="date" value={values.validTo} wrong={wrong.has('validTo')} note={t('schemes.noEnd')} onText={(text) => set({ validTo: text || null })} />
          {scheme ? <CheckField label={t('masters.isActive')} checked={values.isActive} onCheck={(isActive) => set({ isActive })} /> : null}
        </>
      )}
    />
  );
}

function Offer({ scheme }: { scheme: Scheme }) {
  const t = useTranslations('schemes');
  const { buyQuantity: buy, unit, freeQuantity, discount } = scheme;
  if (discount !== null) return t('offerDiscount', { buy, unit, discount });
  return scheme.freeItemId === scheme.itemId
    ? t('offerSame', { buy, unit, free: freeQuantity ?? '' })
    : t('offerOther', { buy, unit, free: freeQuantity ?? '', freeUnit: scheme.freeUnit ?? '', item: scheme.freeItem ?? '' });
}

/** An item, found by typing part of the name. */
function ItemField(props: { name: FieldName; start: string | null; wrong: boolean; onPick: (id: string) => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const [name, setName] = useState(props.start);
  return (
    <Field name={props.name} wrong={props.wrong}>
      {(control) =>
        name ? (
          <div className="row between chosen">
            <strong>{name}</strong>
            <button
              type="button"
              className="link"
              onClick={() => {
                setName(null);
                props.onPick('');
              }}
            >
              {t('money.change')}
            </button>
          </div>
        ) : (
          <SuggestBox
            inputId={control.id}
            label={t('setup.findItem')}
            find={async (q) => {
              const page = await api<{ items: Item[] }>(`${path}/items?${new URLSearchParams({ q, limit: '8' })}`);
              return page.items.map((item) => ({ kind: 'item' as const, id: item.id, name: item.name, detail: item.sku }));
            }}
            onPick={(item) => {
              setName(item.name);
              props.onPick(item.id);
            }}
          />
        )
      }
    </Field>
  );
}
