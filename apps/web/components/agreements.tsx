'use client';
import { type Agreement, createAgreementSchema, todayInIndia } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { type ApiError, toApiError } from '../lib/api.ts';
import { rupees, useFormat } from '../lib/format.ts';
import { useChange } from '../lib/hooks.ts';
import { useCompany } from './company.tsx';
import { DocumentDialog, DocumentPage, LinesTable, Totals } from './documents.tsx';
import { TextField, useForm } from './form.tsx';
import { type DraftItem, draftsFrom, ItemLines } from './item-lines.tsx';
import { PartyField, type Picked } from './pickers.tsx';
import { OrderDialog, useSavedMessage } from './purchases.tsx';
import { SalesOrderDialog } from './sales.tsx';
import { Dialog, ErrorNote } from './ui.tsx';

type Side = 'sales' | 'purchase';

export function AgreementsPage({ side }: { side: Side }) {
  const t = useTranslations();
  const permission = side === 'sales' ? ('sales_orders.post' as const) : ('purchase_orders.post' as const);
  return (
    <DocumentPage
      title={t(side === 'sales' ? 'nav.salesAgreements' : 'nav.purchaseAgreements')}
      resource={`${side}-agreements`}
      empty={t('agreements.empty')}
      canBeOpen
      above={<p className="muted">{t(`agreements.${side}Help`)}</p>}
      add={{ label: t('agreements.add'), permission }}
      form={(close, done) => <AddDialog side={side} onClose={close} onDone={done} />}
      view={(id, close, done) => <View key={id} side={side} id={id} onClose={close} onDone={done} />}
    />
  );
}

function AddDialog({ side, onClose, onDone }: { side: Side; onClose: () => void; onDone: (message: string) => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const saved = useSavedMessage();
  const { busy, error, run } = useChange();
  const { values, set, wrong, check } = useForm({
    party: null as Picked | null,
    validFrom: todayInIndia(),
    validTo: '',
    reference: '',
    notes: '',
    lines: [] as DraftItem[],
  });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = {
      date: todayInIndia(),
      partyId: values.party?.id,
      validFrom: values.validFrom,
      validTo: values.validTo,
      reference: values.reference,
      notes: values.notes,
      lines: values.lines.map(({ itemId, unitId, quantity, price, discount }) => ({ itemId, unitId, quantity, price, discount: discount || '0' })),
    };
    if (!check(createAgreementSchema, input)) return;
    const result = await run<{ number: string }>('POST', `${path}/${side}-agreements`, input);
    if (result) onDone(saved(result));
  };
  return (
    <Dialog wide title={t('agreements.add')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <PartyField kind={side === 'sales' ? 'customer' : 'supplier'} value={values.party} wrong={wrong.has('partyId')} onPick={(party) => set({ party })} />
        <ItemLines lines={values.lines} wrong={wrong} show={['price', 'discount']} onChange={(lines) => set({ lines })} />
        <div className="grid2">
          <TextField name="validFrom" type="date" value={values.validFrom} wrong={wrong.has('validFrom')} onText={(validFrom) => set({ validFrom })} />
          <TextField name="validUntil" type="date" min={values.validFrom} value={values.validTo} wrong={wrong.has('validTo')} onText={(validTo) => set({ validTo })} />
          <TextField name="theirReference" value={values.reference} wrong={wrong.has('reference')} onText={(reference) => set({ reference })} />
          <TextField name="narration" value={values.notes} wrong={wrong.has('notes')} onText={(notes) => set({ notes })} />
        </div>
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}

function View({ side, id, onClose, onDone }: { side: Side; id: string; onClose: () => void; onDone: (message: string) => void }) {
  const t = useTranslations();
  const format = useFormat();
  const { path, can } = useCompany();
  const { busy, error, run } = useChange();
  const [failed, setFailed] = useState<ApiError>();
  const [order, setOrder] = useState<{ agreement: Agreement; lines: DraftItem[] }>();
  if (order) {
    const { agreement, lines } = order;
    const start = { party: { id: agreement.partyId, name: agreement.party }, agreementId: agreement.id, lines };
    return side === 'sales' ? (
      <SalesOrderDialog kind="order" start={start} onClose={onClose} onDone={onDone} />
    ) : (
      <OrderDialog start={start} onClose={onClose} onDone={onDone} />
    );
  }
  const make = async (agreement: Agreement) => {
    try {
      // What is left, at the agreed price. The person takes what they need of it.
      const drafts = await draftsFrom(path, agreement.lines);
      setOrder({
        agreement,
        lines: drafts.flatMap((draft, index) => {
          const left = agreement.lines[index]?.left ?? '0';
          return left === '0' ? [] : [{ ...draft, quantity: left, sourceId: null }];
        }),
      });
    } catch (e) {
      setFailed(toApiError(e));
    }
  };
  const end = async (agreement: Agreement, how: 'close' | 'cancel') => {
    if (await run('POST', `${path}/${side}-agreements/${id}/${how}`)) {
      onDone(t(how === 'close' ? 'agreements.closed' : 'documents.cancelled', { number: agreement.number ?? '' }));
    }
  };
  const manage = can(side === 'sales' ? 'sales_orders.post' : 'purchase_orders.post');
  return (
    <DocumentDialog<Agreement> path={`${side}-agreements/${id}`} title={(agreement) => agreement.party} onClose={onClose}>
      {(agreement) => (
        <>
          <p>{t('agreements.period', { from: format.date(agreement.validFrom), to: format.date(agreement.validTo) })}</p>
          {agreement.reference ? <p>{agreement.reference}</p> : null}
          <LinesTable
            lines={agreement.lines}
            name={(line) => line.item}
            columns={[
              { label: t('agreements.agreed'), cell: (line) => `${line.quantity} ${line.unit}` },
              { label: t('agreements.drawn'), cell: (line) => line.drawn },
              { label: t('agreements.left'), cell: (line) => line.left },
              { label: t('fields.price'), cell: (line) => (line.price === null ? '–' : rupees(line.price)) },
              { label: t('fields.discountPercent'), cell: (line) => line.discount },
            ]}
          />
          {agreement.total === null ? null : <Totals rows={[[t('sales.goods'), agreement.total]]} />}
          <ErrorNote error={failed ?? error} />
          <div className="row">
            {agreement.state === 'open' && manage ? (
              <>
                {agreement.lines.some((line) => line.left !== '0') ? (
                  <button type="button" className="primary" onClick={() => void make(agreement)}>
                    {t('agreements.order')}
                  </button>
                ) : null}
                <button type="button" disabled={busy} onClick={() => void end(agreement, 'close')}>
                  {t('agreements.close')}
                </button>
                <button type="button" className="danger" disabled={busy} onClick={() => void end(agreement, 'cancel')}>
                  {t('documents.cancel')}
                </button>
              </>
            ) : null}
          </div>
        </>
      )}
    </DocumentDialog>
  );
}
