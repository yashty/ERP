'use client';
import {
  GST_TREATMENTS,
  GSTIN_STATUSES,
  gstinCheckDigitFits,
  isGstin,
  type Party,
  type PartyAddress,
  type PartyKind,
  partyInputSchema,
  type PriceList,
  type Route,
  type Salesperson,
  stateOfGstin,
  todayInIndia,
} from '@erp/shared';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { type FormEvent, Suspense, useState } from 'react';
import { useChange, useLoad } from '../lib/hooks.ts';
import { useCompany } from './company.tsx';
import { CheckField, SelectField, StateField, TextField, useForm } from './form.tsx';
import { MasterList, useOpenRecord } from './master-list.tsx';
import { OrderLinkPanel } from './order-link.tsx';
import { SupplierBankPanel } from './supplier-bank.tsx';
import { Dialog, ErrorNote, Loading } from './ui.tsx';

export function PartyPage({ kind }: { kind: PartyKind }) {
  return (
    <Suspense>
      <Parties kind={kind} />
    </Suspense>
  );
}

function Parties({ kind }: { kind: PartyKind }) {
  const t = useTranslations();
  const { can } = useCompany();
  const { open, show, close } = useOpenRecord();
  const [saved, setSaved] = useState<string>();
  const [version, setVersion] = useState(0);
  const isCustomer = kind === 'customer';
  const manage = can(isCustomer ? 'customers.manage' : 'suppliers.manage');
  return (
    <>
      <MasterList<Party>
        title={t(isCustomer ? 'nav.customers' : 'nav.suppliers')}
        resource="parties"
        query={{ kind }}
        empty={t(isCustomer ? 'parties.noCustomers' : 'parties.noSuppliers')}
        saved={saved}
        version={version}
        onOpen={show}
        action={
          manage ? (
            <button type="button" className="primary" onClick={() => show('new')}>
              <Plus aria-hidden className="size-4" />
              {t(isCustomer ? 'parties.addCustomer' : 'parties.addSupplier')}
            </button>
          ) : null
        }
        columns={[
          { label: t('fields.phone'), cell: (party) => party.phone },
          { label: t('fields.city'), cell: (party) => party.addresses[0]?.city },
          { label: t('fields.gstin'), cell: (party) => party.gstin },
        ]}
      />
      {open ? (
        <PartyDialog
          key={open}
          id={open === 'new' ? undefined : open}
          kind={kind}
          onClose={close}
          onDone={(name) => {
            close();
            setSaved(name);
            setVersion((v) => v + 1);
          }}
        />
      ) : null}
    </>
  );
}

interface DialogProps {
  kind: PartyKind;
  onClose: () => void;
  onDone: (name: string, party: Party) => void;
}

export function PartyDialog({ id, ...props }: DialogProps & { id: string | undefined }) {
  const t = useTranslations('parties');
  if (id) return <LoadedParty id={id} {...props} />;
  return (
    <Dialog wide title={t(props.kind === 'customer' ? 'addCustomer' : 'addSupplier')} onClose={props.onClose}>
      <PartyForm {...props} />
    </Dialog>
  );
}

function LoadedParty({ id, ...props }: DialogProps & { id: string }) {
  const t = useTranslations('app');
  const parties = useTranslations('dues');
  const { path, company, can } = useCompany();
  const { data, error, reload } = useLoad<Party>(`${path}/parties/${id}`);
  // The dialog opens once the record is here, so its first field can take the focus.
  if (!data) {
    return (
      <Dialog wide title={t('loading')} onClose={props.onClose}>
        {error ? <ErrorNote error={error} onRetry={reload} /> : <Loading />}
      </Dialog>
    );
  }
  return (
    <Dialog wide key="loaded" title={data.name} onClose={props.onClose}>
      <div className="stack">
        <PartyForm {...props} party={data} />
        {data.isSupplier && can('supplier_bank.view') ? <SupplierBankPanel partyId={id} /> : null}
        {data.isCustomer && data.isActive && can('customers.manage') ? <OrderLinkPanel partyId={id} phone={data.phone} /> : null}
        {can('receipts.view') || can('payments.view') ? (
          <Link href={`/c/${company.id}/ledger?partyId=${id}`}>{parties('statement')}</Link>
        ) : null}
      </div>
    </Dialog>
  );
}

const EMPTY_ADDRESS: PartyAddress = {
  label: 'Main',
  line1: null,
  line2: null,
  city: null,
  stateCode: null,
  pincode: null,
};

/** What can still be chosen, and what was chosen before. */
const optionsOf = (rows: { id: string; name: string; isActive: boolean }[], chosen: string | null) =>
  rows.filter((row) => row.isActive || row.id === chosen).map(({ id, name }) => ({ value: id, label: name }));

function PartyForm({ party, kind, onDone }: DialogProps & { party?: Party }) {
  const t = useTranslations();
  const { path, can } = useCompany();
  const { busy, error, run } = useChange();
  const lists = useLoad<PriceList[]>(`${path}/price-lists`);
  const salespeople = useLoad<Salesperson[]>(can('customers.view') ? `${path}/salespeople` : null);
  const routes = useLoad<Route[]>(can('customers.view') ? `${path}/routes` : null);
  const form = useForm({
    name: party?.name ?? '',
    isCustomer: party?.isCustomer ?? kind === 'customer',
    isSupplier: party?.isSupplier ?? kind === 'supplier',
    gstTreatment: party?.gstTreatment ?? 'registered',
    gstin: party?.gstin ?? '',
    gstinCheck: party?.gstinCheck ?? null,
    contactName: party?.contactName ?? '',
    phone: party?.phone ?? '',
    email: party?.email ?? '',
    priceListId: party?.priceListId ?? null,
    salespersonId: party?.salespersonId ?? null,
    routeId: party?.routeId ?? null,
    addresses: party?.addresses.length ? party.addresses : [EMPTY_ADDRESS],
    reminders: party?.reminders ?? true,
    isActive: party?.isActive ?? true,
    creditLimit: party?.credit?.limit ?? '',
    creditDays: String(party?.credit?.days ?? 0),
  });
  const { values, set, wrong } = form;
  const creditManage = can('credit.manage');
  const mayEdit =
    (!(party?.isCustomer ?? values.isCustomer) || can('customers.manage')) &&
    (!(party?.isSupplier ?? values.isSupplier) || can('suppliers.manage'));
  const unregistered = values.gstTreatment === 'unregistered';

  const setAddress = (index: number, change: Partial<PartyAddress>) =>
    set({ addresses: values.addresses.map((a, i) => (i === index ? { ...a, ...change } : a)) });
  const setGstin = (text: string) => {
    const gstin = text.toUpperCase();
    const state = stateOfGstin(gstin);
    const [first, ...others] = values.addresses;
    // The first two digits are the state, so the person need not pick it.
    set({
      gstin,
      // A check of one GSTIN says nothing about another.
      gstinCheck: gstin === (party?.gstin ?? '') ? (party?.gstinCheck ?? null) : null,
      ...(state && first && !first.stateCode ? { addresses: [{ ...first, stateCode: state }, ...others] } : {}),
    });
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const { creditLimit, creditDays, ...rest } = values;
    const blank = (a: PartyAddress) => !a.line1 && !a.line2 && !a.city && !a.stateCode && !a.pincode;
    const input = {
      ...rest,
      gstin: unregistered ? null : values.gstin,
      gstinCheck: unregistered ? null : values.gstinCheck,
      addresses: values.addresses.filter((address) => !blank(address)),
      ...(creditManage && values.isCustomer
        ? { credit: { limit: creditLimit, days: /^\d+$/.test(creditDays) ? Number(creditDays) : -1 } }
        : {}),
    };
    if (!form.check(partyInputSchema, input)) return;
    const result = party
      ? await run<Party>('PUT', `${path}/parties/${party.id}`, { ...input, rowVersion: party.rowVersion })
      : await run<Party>('POST', `${path}/parties`, input);
    if (result) onDone(result.name, result);
  };

  return (
    <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
      <fieldset className="bare" disabled={!mayEdit}>
        <div className="grid2">
          <TextField span name="name" value={values.name} wrong={wrong.has('name')} onText={(name) => set({ name })} />
          <SelectField
            name="gstTreatment"
            value={values.gstTreatment}
            options={GST_TREATMENTS.map((value) => ({ value, label: t(`gstTypes.${value}`) }))}
            onPick={(gstTreatment) => set({ gstTreatment })}
          />
          {unregistered ? (
            <span />
          ) : (
            <TextField
              name="gstin"
              maxLength={15}
              value={values.gstin}
              wrong={wrong.has('gstin')}
              note={isGstin(values.gstin) && !gstinCheckDigitFits(values.gstin) ? t('masters.checkGstin') : undefined}
              onText={setGstin}
            />
          )}
          <TextField name="contactName" value={values.contactName} wrong={wrong.has('contactName')} onText={(contactName) => set({ contactName })} />
          <TextField name="phone" type="tel" value={values.phone} wrong={wrong.has('phone')} onText={(phone) => set({ phone })} />
          <TextField name="email" type="email" value={values.email} wrong={wrong.has('email')} onText={(email) => set({ email })} />
          {values.isCustomer ? (
            <SelectField
              name="priceList"
              value={values.priceListId}
              options={optionsOf(lists.data ?? [], values.priceListId)}
              empty={t('parties.standardPrices')}
              onEmpty={() => set({ priceListId: null })}
              onPick={(priceListId) => set({ priceListId })}
            />
          ) : null}
          {values.isCustomer && salespeople.data?.length ? (
            <SelectField
              name="salesperson"
              value={values.salespersonId}
              options={optionsOf(salespeople.data, values.salespersonId)}
              empty={t('salespeople.nobody')}
              onEmpty={() => set({ salespersonId: null })}
              onPick={(salespersonId) => set({ salespersonId })}
            />
          ) : null}
          {values.isCustomer && routes.data?.length ? (
            <SelectField
              name="route"
              value={values.routeId}
              options={optionsOf(routes.data, values.routeId)}
              empty={t('salespeople.noRoute')}
              onEmpty={() => set({ routeId: null })}
              onPick={(routeId) => set({ routeId })}
            />
          ) : null}
        </div>
        {!unregistered && isGstin(values.gstin) ? (
          <fieldset>
            <legend>{t('gstinCheck.title')}</legend>
            <p className="small muted">{t('gstinCheck.help')}</p>
            <div className="grid2">
              <SelectField
                name="gstinStatus"
                value={values.gstinCheck?.status ?? null}
                options={GSTIN_STATUSES.map((value) => ({ value, label: t(`gstinCheck.${value}`) }))}
                empty={t('gstinCheck.none')}
                onEmpty={() => set({ gstinCheck: null })}
                onPick={(status) => set({ gstinCheck: { legalName: null, ...values.gstinCheck, status, checkedOn: values.gstinCheck?.checkedOn ?? todayInIndia() } })}
              />
              {values.gstinCheck ? (
                <>
                  <TextField
                    name="checkedOn"
                    type="date"
                    max={todayInIndia()}
                    value={values.gstinCheck.checkedOn}
                    wrong={wrong.has('gstinCheck.checkedOn')}
                    onText={(checkedOn) => values.gstinCheck && set({ gstinCheck: { ...values.gstinCheck, checkedOn } })}
                  />
                  <TextField
                    span
                    name="legalName"
                    value={values.gstinCheck.legalName}
                    wrong={wrong.has('gstinCheck.legalName')}
                    onText={(legalName) => values.gstinCheck && set({ gstinCheck: { ...values.gstinCheck, legalName } })}
                  />
                </>
              ) : null}
            </div>
            {values.gstinCheck && values.gstinCheck.status !== 'active' ? (
              <p className="hint-error">{t('gstinCheck.warn', { status: t(`gstinCheck.${values.gstinCheck.status}`) })}</p>
            ) : null}
          </fieldset>
        ) : null}
        {values.addresses.map((address, index) => {
          const bad = (field: keyof PartyAddress) => wrong.has(`addresses.${index}.${field}`);
          return (
            <fieldset key={index}>
              <legend>{index === 0 ? t('parties.billing') : t('parties.address', { number: index + 1 })}</legend>
              <div className="grid2">
                {index > 0 ? (
                  <TextField span name="label" value={address.label} wrong={bad('label')} onText={(label) => setAddress(index, { label })} />
                ) : null}
                <TextField span name="line1" value={address.line1} wrong={bad('line1')} onText={(line1) => setAddress(index, { line1 })} />
                <TextField span name="line2" value={address.line2} wrong={bad('line2')} onText={(line2) => setAddress(index, { line2 })} />
                <TextField name="city" value={address.city} wrong={bad('city')} onText={(city) => setAddress(index, { city })} />
                <TextField name="pincode" inputMode="numeric" maxLength={6} value={address.pincode} wrong={bad('pincode')} onText={(pincode) => setAddress(index, { pincode })} />
                <StateField value={address.stateCode} wrong={bad('stateCode')} problem={t('gstinCheck.state')} onPick={(stateCode) => setAddress(index, { stateCode })} />
              </div>
              {index > 0 ? (
                <button type="button" className="link" onClick={() => set({ addresses: values.addresses.filter((_, i) => i !== index) })}>
                  {t('masters.remove')}
                </button>
              ) : null}
            </fieldset>
          );
        })}
        <div>
          <button
            type="button"
            onClick={() => set({ addresses: [...values.addresses, { ...EMPTY_ADDRESS, label: String(values.addresses.length + 1) }] })}
          >
            {t('parties.addAddress')}
          </button>
        </div>
        {values.isCustomer && can('credit.view') ? (
          <fieldset disabled={!creditManage}>
            <legend>{t('parties.credit')}</legend>
            <div className="grid2">
              <TextField name="creditLimit" inputMode="decimal" value={values.creditLimit} wrong={wrong.has('credit.limit')} note={t('parties.noLimit')} onText={(creditLimit) => set({ creditLimit })} />
              <TextField name="creditDays" inputMode="numeric" value={values.creditDays} wrong={wrong.has('credit.days')} onText={(creditDays) => set({ creditDays })} />
            </div>
          </fieldset>
        ) : null}
        <div>
          {can('customers.manage') ? (
            <CheckField label={t('parties.isCustomer')} checked={values.isCustomer} disabled={kind === 'customer'} onCheck={(isCustomer) => set({ isCustomer })} />
          ) : null}
          {can('suppliers.manage') ? (
            <CheckField label={t('parties.isSupplier')} checked={values.isSupplier} disabled={kind === 'supplier'} onCheck={(isSupplier) => set({ isSupplier })} />
          ) : null}
          {values.isCustomer ? <CheckField label={t('reminders.forCustomer')} checked={values.reminders} onCheck={(reminders) => set({ reminders })} /> : null}
          {party ? <CheckField label={t('masters.isActive')} checked={values.isActive} onCheck={(isActive) => set({ isActive })} /> : null}
        </div>
      </fieldset>
      {wrong.size > 0 ? (
        <p className="hint-error" role="alert">
          {t('masters.fixFields')}
        </p>
      ) : null}
      <ErrorNote error={error} />
      {mayEdit ? (
        <button type="submit" className="primary" disabled={busy}>
          {t('app.save')}
        </button>
      ) : null}
    </form>
  );
}
