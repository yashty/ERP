'use client';
import { createWarehouseSchema, type Warehouse } from '@erp/shared';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useCompany } from '../../../../components/company.tsx';
import { CheckField, StateField, TextField } from '../../../../components/form.tsx';
import { GstinField, useGstins } from '../../../../components/gstins.tsx';
import { SimpleSetup } from '../../../../components/simple-setup.tsx';

export default function WarehousesPage() {
  const t = useTranslations();
  const gstins = useGstins();
  const { company, can } = useCompany();
  return (
    <SimpleSetup<Warehouse, Omit<Warehouse, 'id' | 'rowVersion'>>
      title={t('nav.warehouses')}
      resource="warehouses"
      addLabel={t('setup.addWarehouse')}
      schema={createWarehouseSchema}
      columns={[
        { label: t('fields.city'), cell: (warehouse) => warehouse.city },
        { label: t('fields.stateCode'), cell: (warehouse) => (warehouse.stateCode ? t(`states.${warehouse.stateCode}`) : null) },
        ...(gstins.several ? [{ label: t('fields.gstin'), cell: ({ gstRegistrationId }: Warehouse) => (gstins.all.find((row) => row.id === gstRegistrationId) ?? gstins.main)?.gstin }] : []),
      ]}
      tags={(warehouse) => (
        <>
          {warehouse.isDefault ? <span className="tag">{t('masters.default')}</span> : null}
          {warehouse.isActive ? null : <span className="tag">{t('masters.off')}</span>}
        </>
      )}
      {...(can('stock.view')
        ? { extra: (warehouse: Warehouse) => (warehouse.isActive ? <Link href={`/c/${company.id}/shelves?warehouse=${warehouse.id}`}>{t('nav.shelves')}</Link> : null) }
        : {})}
      start={(warehouse) => ({
        name: warehouse?.name ?? '',
        line1: warehouse?.line1 ?? null,
        city: warehouse?.city ?? null,
        stateCode: warehouse?.stateCode ?? null,
        pincode: warehouse?.pincode ?? null,
        gstRegistrationId: warehouse?.gstRegistrationId ?? null,
        isDefault: warehouse?.isDefault ?? false,
        isActive: warehouse?.isActive ?? true,
      })}
      fields={({ values, set, wrong }, warehouse) => (
        <>
          <TextField name="name" value={values.name} wrong={wrong.has('name')} onText={(name) => set({ name })} />
          <GstinField gstins={gstins} value={values.gstRegistrationId} wrong={wrong.has('gstRegistrationId')} onPick={(id) => set({ gstRegistrationId: id ?? gstins.main?.id ?? null })} />
          <TextField name="line1" value={values.line1} wrong={wrong.has('line1')} onText={(line1) => set({ line1 })} />
          <TextField name="city" value={values.city} wrong={wrong.has('city')} onText={(city) => set({ city })} />
          <StateField value={values.stateCode} onPick={(stateCode) => set({ stateCode })} />
          <TextField name="pincode" inputMode="numeric" maxLength={6} value={values.pincode} wrong={wrong.has('pincode')} onText={(pincode) => set({ pincode })} />
          <CheckField label={t('masters.makeDefault')} checked={values.isDefault} disabled={warehouse?.isDefault ?? false} onCheck={(isDefault) => set({ isDefault })} />
          {warehouse ? <CheckField label={t('masters.isActive')} checked={values.isActive} onCheck={(isActive) => set({ isActive })} /> : null}
        </>
      )}
    />
  );
}
