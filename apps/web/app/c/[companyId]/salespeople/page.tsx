'use client';
import { createRouteSchema, createSalespersonSchema, type Route, type Salesperson, type SalespersonInput } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { useCompany } from '../../../../components/company.tsx';
import { CheckField, SelectField, TextField } from '../../../../components/form.tsx';
import { SimpleSetup } from '../../../../components/simple-setup.tsx';
import { useLoad } from '../../../../lib/hooks.ts';

export default function SalespeoplePage() {
  const t = useTranslations();
  const { path } = useCompany();
  const { data: logins } = useLoad<{ userId: string; name: string }[]>(`${path}/salespeople/logins`);
  const off = ({ isActive }: { isActive: boolean }) => (isActive ? null : <span className="tag">{t('masters.off')}</span>);
  return (
    <div className="stack">
      <SimpleSetup<Salesperson, SalespersonInput>
        title={t('nav.salespeople')}
        help={t('salespeople.help')}
        resource="salespeople"
        permission="salespeople.manage"
        addLabel={t('salespeople.add')}
        schema={createSalespersonSchema}
        columns={[
          { label: t('fields.phone'), cell: ({ phone }) => phone },
          { label: t('fields.commission'), cell: ({ commission }) => (commission === null || commission === '0' ? null : `${commission}%`) },
          { label: t('fields.login'), cell: ({ userId }) => logins?.find((login) => login.userId === userId)?.name },
        ]}
        tags={off}
        start={(row) => ({
          name: row?.name ?? '',
          phone: row?.phone ?? '',
          userId: row?.userId ?? null,
          commission: row?.commission ?? '0',
          isActive: row?.isActive ?? true,
        })}
        fields={({ values, set, wrong }, row) => (
          <>
            <TextField name="name" value={values.name} wrong={wrong.has('name')} onText={(name) => set({ name })} />
            <TextField name="phone" type="tel" value={values.phone} wrong={wrong.has('phone')} onText={(phone) => set({ phone })} />
            <TextField name="commission" inputMode="decimal" className="num" value={values.commission} wrong={wrong.has('commission')} note={t('salespeople.commissionNote')} onText={(commission) => set({ commission })} />
            <SelectField
              name="login"
              value={values.userId}
              options={(logins ?? []).map(({ userId, name }) => ({ value: userId, label: name }))}
              empty={t('salespeople.noLogin')}
              note={t('salespeople.loginNote')}
              onEmpty={() => set({ userId: null })}
              onPick={(userId) => set({ userId })}
            />
            {row ? <CheckField label={t('masters.isActive')} checked={values.isActive} onCheck={(isActive) => set({ isActive })} /> : null}
          </>
        )}
      />
      <SimpleSetup<Route, Pick<Route, 'name' | 'isActive'>>
        title={t('salespeople.routes')}
        heading="h2"
        help={t('salespeople.routesHelp')}
        resource="routes"
        permission="salespeople.manage"
        addLabel={t('salespeople.addRoute')}
        schema={createRouteSchema}
        columns={[]}
        tags={off}
        start={(row) => ({ name: row?.name ?? '', isActive: row?.isActive ?? true })}
        fields={({ values, set, wrong }, row) => (
          <>
            <TextField name="name" value={values.name} wrong={wrong.has('name')} onText={(name) => set({ name })} />
            {row ? <CheckField label={t('masters.isActive')} checked={values.isActive} onCheck={(isActive) => set({ isActive })} /> : null}
          </>
        )}
      />
    </div>
  );
}
