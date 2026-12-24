'use client';
import { createItemGroupSchema, createUnitSchema, type ItemGroup, type Unit } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { CheckField, SelectField, TextField } from '../../../../components/form.tsx';
import { SimpleSetup } from '../../../../components/simple-setup.tsx';

const DECIMALS = ['0', '1', '2', '3'] as const;

export default function UnitsPage() {
  const t = useTranslations();
  return (
    <>
      <SimpleSetup<Unit, Omit<Unit, 'id' | 'rowVersion'>>
        title={t('setup.units')}
        resource="units"
        addLabel={t('setup.addUnit')}
        schema={createUnitSchema}
        columns={[
          { label: t('fields.code'), cell: (unit) => unit.code },
          { label: t('fields.decimals'), cell: (unit) => unit.decimals },
        ]}
        tags={(unit) => (unit.isActive ? null : <span className="tag">{t('masters.off')}</span>)}
        start={(unit) => ({
          code: unit?.code ?? '',
          name: unit?.name ?? '',
          decimals: unit?.decimals ?? 0,
          isActive: unit?.isActive ?? true,
        })}
        fields={({ values, set, wrong }, unit) => (
          <>
            <TextField name="name" value={values.name} wrong={wrong.has('name')} onText={(name) => set({ name })} />
            <TextField name="code" maxLength={8} value={values.code} wrong={wrong.has('code')} onText={(code) => set({ code: code.toUpperCase() })} />
            <SelectField
              name="decimals"
              value={DECIMALS[values.decimals] ?? '0'}
              options={DECIMALS.map((value) => ({ value, label: value }))}
              onPick={(value) => set({ decimals: Number(value) })}
            />
            {unit ? <CheckField label={t('masters.isActive')} checked={values.isActive} onCheck={(isActive) => set({ isActive })} /> : null}
          </>
        )}
      />
      <SimpleSetup<ItemGroup, { name: string }>
        title={t('setup.groups')}
        heading="h2"
        help={t('setup.noGroups')}
        resource="item-groups"
        addLabel={t('setup.addGroup')}
        schema={createItemGroupSchema}
        columns={[]}
        start={(group) => ({ name: group?.name ?? '' })}
        fields={({ values, set, wrong }) => (
          <TextField name="name" value={values.name} wrong={wrong.has('name')} onText={(name) => set({ name })} />
        )}
      />
    </>
  );
}
