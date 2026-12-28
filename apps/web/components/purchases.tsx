'use client';
import {
  type Account,
  type Bill,
  type BillDraft as PhotoDraft,
  type BillPhoto,
  createBillSchema,
  createGoodsReceiptSchema,
  createPurchaseOrderSchema,
  createPurchaseReturnSchema,
  GST_PARTS,
  type GoodsReceipt,
  type Item,
  Money,
  type PhotoLine,
  type PostResult,
  type PurchaseOrder,
  todayInIndia,
  type Unbilled,
  type UnbilledWork,
} from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { type PickedReceipt, placeAll, placeLine, type PhotoGoods, unitOf } from '../lib/bill-draft.ts';
import { moneyOf, rupees, useFormat } from '../lib/format.ts';
import { useChange, useLoad } from '../lib/hooks.ts';
import { useCompany } from './company.tsx';
import { CheckField, SelectField, TextField, useForm } from './form.tsx';
import { GstinField, useGstins } from './gstins.tsx';
import { amountOf, batchOf, type DraftItem, draftOf, ItemLines, sumOf, useWarehouses, WarehouseField } from './item-lines.tsx';
import { AccountOptions, PartyField, type Picked } from './pickers.tsx';
import { SuggestBox } from './search.tsx';
import { api } from '../lib/api.ts';
import { Dialog, ErrorNote, Loading } from './ui.tsx';

interface FormProps {
  onClose: () => void;
  onDone: (message: string) => void;
}

/** "Saved as PO/…" or "Sent for approval". */
export function useSavedMessage() {
  const t = useTranslations('money');
  return (result: PostResult | { number: string | null }) =>
    'status' in result && result.status === 'waiting' ? t('sent') : t('saved', { number: result.number ?? '' });
}

export interface OrderStart {
  party?: Picked;
  warehouseId?: string;
  lines?: DraftItem[];
  /** The long agreement the order draws from. */
  agreementId?: string;
  /** The customer's order, when the supplier sends the goods straight to the customer. */
  direct?: { salesOrderId: string; customer: string };
  /** The order being changed. */
  replaces?: { id: string; expectedDate: string; notes: string };
}
export function OrderDialog({ start, onClose, onDone }: FormProps & { start?: OrderStart | undefined }) {
  const t = useTranslations();
  const { path } = useCompany();
  const saved = useSavedMessage();
  const { busy, error, run } = useChange();
  const warehouses = useWarehouses();
  const { values, set, wrong, check } = useForm({
    date: todayInIndia(),
    party: start?.party ?? null,
    warehouseId: start?.warehouseId ?? null,
    expectedDate: start?.replaces?.expectedDate ?? '',
    notes: start?.replaces?.notes ?? '',
    lines: start?.lines ?? [],
  });
  const warehouseId = values.warehouseId ?? warehouses.usual;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = {
      date: values.date,
      partyId: values.party?.id,
      warehouseId,
      expectedDate: values.expectedDate || null,
      notes: values.notes,
      replacesId: start?.replaces?.id ?? null,
      agreementId: start?.agreementId ?? null,
      salesOrderId: start?.direct?.salesOrderId ?? null,
      lines: values.lines.map(({ itemId, unitId, quantity, price, discount, sourceId }) => ({
        itemId,
        unitId,
        quantity,
        price,
        discount: discount || '0',
        salesOrderLineId: start?.direct ? sourceId : null,
      })),
    };
    if (!check(createPurchaseOrderSchema, input)) return;
    const result = await run<PostResult>('POST', `${path}/purchase-orders`, input);
    if (result) onDone(saved(result));
  };
  return (
    <Dialog wide title={t(start?.replaces ? 'documents.change' : 'purchases.addOrder')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        {start?.replaces ? <p className="note">{t('documents.changeHelp')}</p> : null}
        <PartyField kind="supplier" value={values.party} wrong={wrong.has('partyId')} onPick={(party) => set({ party })} />
        {start?.direct ? <p className="note">{t('direct.buyHelp', { customer: start.direct.customer })}</p> : null}
        <ItemLines lines={values.lines} wrong={wrong} show={['price', 'discount']} fixed={start?.direct !== undefined} onChange={(lines) => set({ lines })} />
        <div className="grid2">
          <TextField name="date" type="date" value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
          <TextField name="expectedDate" type="date" min={values.date} value={values.expectedDate} wrong={wrong.has('expectedDate')} onText={(expectedDate) => set({ expectedDate })} />
          <WarehouseField warehouses={warehouses.list ?? []} value={warehouseId} wrong={wrong.has('warehouseId')} onPick={(id) => set({ warehouseId: id })} />
          <TextField name="narration" value={values.notes} wrong={wrong.has('notes')} onText={(notes) => set({ notes })} />
        </div>
        <p className="num">
          <strong>{t('documents.lineTotal', { amount: rupees(sumOf(values.lines).toString()) })}</strong>
        </p>
        <ErrorNote error={warehouses.error} onRetry={warehouses.reload} />
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy || !warehouses.list}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}

export interface ReceiptStart {
  order: PurchaseOrder;
  lines: DraftItem[];
}
export function ReceiptDialog({ start, onClose, onDone }: FormProps & { start?: ReceiptStart | undefined }) {
  const t = useTranslations();
  const { path, can } = useCompany();
  const saved = useSavedMessage();
  const { busy, error, run } = useChange();
  const warehouses = useWarehouses();
  const order = start?.order;
  const { values, set, wrong, check } = useForm({
    date: todayInIndia(),
    party: order ? { id: order.partyId, name: order.party } : (null as Picked | null),
    warehouseId: order?.warehouseId ?? null,
    reference: '',
    notes: '',
    lines: start?.lines ?? [],
  });
  const warehouseId = values.warehouseId ?? warehouses.usual;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = {
      date: values.date,
      partyId: values.party?.id,
      warehouseId,
      orderId: order?.id ?? null,
      reference: values.reference,
      notes: values.notes,
      lines: values.lines.map((line) => ({
        orderLineId: line.sourceId,
        itemId: line.itemId,
        unitId: line.unitId,
        quantity: line.quantity,
        price: line.price,
        batch: batchOf(line),
      })),
    };
    if (!check(createGoodsReceiptSchema, input)) return;
    const result = await run<{ number: string | null }>('POST', `${path}/goods-receipts`, input);
    if (result) onDone(saved(result));
  };
  return (
    <Dialog wide title={t('purchases.receive')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        {order ? (
          <strong>
            {order.party}, {order.number}
          </strong>
        ) : (
          <PartyField kind="supplier" value={values.party} wrong={wrong.has('partyId')} onPick={(party) => set({ party })} />
        )}
        <ItemLines
          lines={values.lines}
          wrong={wrong}
          fixed={order !== undefined}
          // The storekeeper receives against an order, at the order's price, without seeing it.
          show={order && !can('costs.view') ? ['newBatch'] : ['price', 'newBatch']}
          onChange={(lines) => set({ lines })}
        />
        {order && can('costs.view') ? <p className="small muted">{t('purchases.orderPrice')}</p> : null}
        <div className="grid2">
          <TextField name="date" type="date" max={todayInIndia()} value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
          <WarehouseField warehouses={warehouses.list ?? []} value={warehouseId} wrong={wrong.has('warehouseId')} onPick={(id) => set({ warehouseId: id })} />
          <TextField name="deliveryNote" value={values.reference} wrong={wrong.has('reference')} onText={(reference) => set({ reference })} />
          <TextField name="narration" value={values.notes} wrong={wrong.has('notes')} onText={(notes) => set({ notes })} />
        </div>
        <ErrorNote error={warehouses.error} onRetry={warehouses.reload} />
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy || !warehouses.list}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}

interface Expense {
  accountId: string;
  description: string;
  amount: string;
}
const NO_EXPENSE: Expense = { accountId: '', description: '', amount: '' };
interface BillDraft {
  date: string;
  supplierNumber: string;
  billDate: string;
  dueDate: string;
  warehouseId: string | null;
  gstRegistrationId: string | null;
  notes: string;
  lines: DraftItem[];
  expenses: Expense[];
  charges: string;
  chargesTo: 'stock' | 'expense';
  cgst: string;
  sgst: string;
  igst: string;
  cess: string;
  noCredit: boolean;
  reverseCharge: boolean;
  total: string;
  tds: string;
}

export function BillDialog({ party: given, onClose, onDone }: FormProps & { party?: Picked | undefined }) {
  const t = useTranslations();
  const [party, setParty] = useState<Picked | null>(given ?? null);
  return (
    <Dialog wide title={t('purchases.addBill')} onClose={onClose}>
      <form className="stack" onSubmit={(event) => event.preventDefault()}>
        <PartyField kind="supplier" value={party} onPick={setParty} />
      </form>
      {party ? (
        <div className="inside">
          <BillLoader key={party.id} party={party} onDone={onDone} />
        </div>
      ) : null}
    </Dialog>
  );
}

/** The same form, filled from a photo. Nothing is saved until the person presses Save. */
export function PhotoBill({ photo, onDone }: { photo: BillPhoto & { draft: PhotoDraft }; onDone: (message: string) => void }) {
  const t = useTranslations('photos');
  const { path } = useCompany();
  const { draft } = photo;
  const [party, setParty] = useState<Picked | null>(draft.supplier);
  // Another supplier has other names for our items.
  const other = useLoad<BillPhoto>(party && party.id !== draft.supplier?.id ? `${path}/bill-photos/${photo.id}?partyId=${party.id}` : null);
  const filled = party?.id === draft.supplier?.id ? draft : other.data?.draft;
  const printed = [draft.supplierName, draft.supplierGstin].filter(Boolean).join(', ');
  return (
    <>
      <form className="stack" onSubmit={(event) => event.preventDefault()}>
        <PartyField kind="supplier" value={party} onPick={setParty} />
        {printed ? <p className="small muted">{t('printedSupplier', { text: printed })}</p> : null}
        {party ? null : <p className="note">{t('chooseSupplier')}</p>}
      </form>
      <ErrorNote error={other.error} onRetry={other.reload} />
      {party && filled ? (
        <div className="inside">
          <BillLoader key={party.id} party={party} photo={{ id: photo.id, draft: filled }} onDone={onDone} />
        </div>
      ) : null}
    </>
  );
}

interface FromPhoto {
  id: string;
  draft: PhotoDraft;
}
function BillLoader({ party, photo, onDone }: { party: Picked; photo?: FromPhoto; onDone: (message: string) => void }) {
  const { path } = useCompany();
  const unbilled = useLoad<Unbilled>(`${path}/unbilled?partyId=${party.id}`);
  const work = useLoad<UnbilledWork>(`${path}/unbilled-work?partyId=${party.id}`);
  const accounts = useLoad<Account[]>(`${path}/accounts`);
  const failed = [unbilled, work, accounts].find((load) => load.error);
  if (failed) return <ErrorNote error={failed.error} onRetry={failed.reload} />;
  if (!unbilled.data || !work.data || !accounts.data) return <Loading />;
  return <BillForm party={party} unbilled={unbilled.data} work={work.data} accounts={accounts.data} photo={photo} onDone={onDone} />;
}

/** Without a quantity when the unit is not clear: a wrong one would put a wrong count into stock. */
const goodsOf = ({ line, item }: PhotoGoods): DraftItem => {
  const unitId = unitOf(line, item);
  return draftOf(item, {
    unitId: unitId ?? item.unitId,
    quantity: unitId ? (line.quantity ?? '') : '',
    price: unitId ? (line.price ?? '') : '',
    discount: line.discount ?? '',
    batchNumber: line.batch ?? '',
    expiryDate: line.expiryDate ?? '',
    mrp: line.mrp ?? '',
  });
};

/** Something that came and that no bill has come for. */
type WaitingLine = Pick<Unbilled[number], 'id' | 'item' | 'receipt' | 'date' | 'left' | 'unit'> & { work: boolean };

function BillForm(props: { party: Picked; unbilled: Unbilled; work: UnbilledWork; accounts: Account[]; photo?: FromPhoto | undefined; onDone: (message: string) => void }) {
  const t = useTranslations();
  const format = useFormat();
  const { path } = useCompany();
  const saved = useSavedMessage();
  const { busy, error, run } = useChange();
  const warehouses = useWarehouses();
  const today = todayInIndia();
  const { unbilled } = props;
  const draft = props.photo?.draft;
  const [placed] = useState(() => (draft ? placeAll(draft, unbilled) : null));
  const [unknown, setUnknown] = useState(placed?.unknown ?? []);
  const [picked, setPicked] = useState<Map<string, PickedReceipt>>(
    () =>
      new Map([
        ...(placed?.picked ?? new Map(unbilled.map((line) => [line.id, { on: true, quantity: line.left, price: line.price, discount: line.discount }]))),
        ...props.work.map((line): [string, PickedReceipt] => [line.entryId, { on: !draft, quantity: line.left, price: line.price, discount: '0' }]),
      ]),
  );
  const { values, set, change, wrong, check } = useForm<BillDraft>({
    date: today,
    supplierNumber: draft?.supplierNumber ?? '',
    billDate: draft ? (draft.billDate ?? '') : today,
    dueDate: draft ? (draft.dueDate ?? draft.billDate ?? '') : today,
    warehouseId: null,
    gstRegistrationId: null,
    notes: '',
    lines: placed?.goods.map(goodsOf) ?? [],
    expenses: [],
    charges: draft?.charges ?? '',
    chargesTo: 'stock',
    cgst: draft?.cgst ?? '',
    sgst: draft?.sgst ?? '',
    igst: draft?.igst ?? '',
    cess: draft?.cess ?? '',
    noCredit: false,
    reverseCharge: false,
    total: draft?.total ?? '',
    tds: '',
  });
  const warehouseId = values.warehouseId ?? warehouses.usual;
  // Goods first, then what a job worker made: this is their order in the bill.
  const work: WaitingLine[] = props.work.map((line) => ({ ...line, id: line.entryId, receipt: line.number, work: true }));
  const chosen = [...unbilled.map((line): WaitingLine => ({ ...line, work: false })), ...work].flatMap((line) => {
    const row = picked.get(line.id);
    return row?.on ? [{ line, row }] : [];
  });
  const gst = Money.sum(GST_PARTS.map((part) => moneyOf(values[part])));
  const expected = Money.sum([
    ...chosen.map(({ row }) => amountOf(row)),
    ...values.lines.map(amountOf),
    ...values.expenses.map((expense) => moneyOf(expense.amount)),
    moneyOf(values.charges),
    values.reverseCharge ? Money.ZERO : gst,
  ]);
  const gstins = useGstins();
  // The warehouse of the goods says whose bill it is.
  const withGoods = chosen.length + values.lines.length > 0;
  const goodsAt = chosen.length;
  const expensesAt = goodsAt + values.lines.length;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const money = (text: string) => text || '0';
    const input = {
      date: values.date,
      partyId: props.party.id,
      supplierNumber: values.supplierNumber,
      billDate: values.billDate,
      dueDate: values.dueDate,
      warehouseId: values.lines.length > 0 ? warehouseId : null,
      gstRegistrationId: withGoods ? null : values.gstRegistrationId,
      notes: values.notes,
      lines: [
        ...chosen.map(({ line, row }) =>
          line.work
            ? { kind: 'work', entryId: line.id, quantity: row.quantity, price: row.price }
            : { kind: 'receipt', receiptLineId: line.id, quantity: row.quantity, price: row.price, discount: row.discount || '0' },
        ),
        ...values.lines.map((line) => ({
          kind: 'goods',
          itemId: line.itemId,
          unitId: line.unitId,
          quantity: line.quantity,
          price: line.price,
          discount: line.discount || '0',
          batch: batchOf(line),
        })),
        ...values.expenses.map((expense) => ({ kind: 'expense', ...expense })),
      ],
      charges: money(values.charges),
      chargesTo: withGoods ? values.chargesTo : 'expense',
      cgst: money(values.cgst),
      sgst: money(values.sgst),
      igst: money(values.igst),
      cess: money(values.cess),
      creditAllowed: !values.noCredit,
      reverseCharge: values.reverseCharge,
      total: values.total,
      tds: money(values.tds),
    };
    if (!check(createBillSchema, input)) return;
    const result = await run<PostResult>('POST', `${path}/bills`, input);
    if (!result) return;
    // The bill is safe. A photo that stays behind only shows in the list once more.
    if (props.photo) await api(`${path}/bill-photos/${props.photo.id}`, { method: 'DELETE' }).catch(() => undefined);
    props.onDone(saved(result));
  };
  const place = (index: number, line: PhotoLine) => {
    const found = placeLine(line, unbilled, picked);
    if (!found) return;
    if ('receiptLineId' in found) setPicked((rows) => new Map(rows).set(found.receiptLineId, found.row));
    else change(({ lines }) => ({ lines: [...lines, goodsOf(found)] }));
    setUnknown((rows) => rows.filter((row) => row !== index));
  };
  const setRow = (id: string, part: Partial<{ on: boolean; quantity: string; price: string }>) =>
    setPicked((rows) => {
      const row = rows.get(id);
      return row ? new Map(rows).set(id, { ...row, ...part }) : rows;
    });
  const setExpense = (index: number, part: Partial<Expense>) =>
    set({ expenses: values.expenses.map((expense, i) => (i === index ? { ...expense, ...part } : expense)) });
  const money = (name: 'cgst' | 'sgst' | 'igst' | 'cess' | 'charges' | 'tds') => (
    <TextField key={name} name={name} inputMode="decimal" className="num" value={values[name]} wrong={wrong.has(name)} onText={(text) => set({ [name]: text })} />
  );
  const waiting = (line: WaitingLine) => {
    const row = picked.get(line.id);
    const index = chosen.findIndex((entry) => entry.line.id === line.id);
    const cell = (field: 'quantity' | 'price') => (
      <label>
        <span className="small muted">{t(`fields.${field}`)}</span>
        <input
          className="num"
          inputMode="decimal"
          aria-label={t('documents.of', { field: t(`fields.${field}`), name: line.item })}
          aria-invalid={index >= 0 && wrong.has(`lines.${index}.${field}`)}
          disabled={!row?.on}
          value={row?.[field] ?? ''}
          onChange={(event) => setRow(line.id, { [field]: event.target.value })}
        />
      </label>
    );
    return (
      <div key={line.id} className="goods">
        <label className="check">
          <input
            type="checkbox"
            aria-label={t('purchases.include', { name: line.item, receipt: line.receipt ?? '' })}
            checked={row?.on ?? false}
            onChange={(event) => setRow(line.id, { on: event.target.checked })}
          />
          <span>
            <strong>{line.item}</strong>{' '}
            <span className="small muted">
              {line.receipt}, {format.date(line.date)}, {line.left} {line.unit}
            </span>
          </span>
        </label>
        <div className="cells">
          {cell('quantity')}
          {cell('price')}
          <span className="num amount">₹{rupees(row?.on ? amountOf(row).toString() : '0')}</span>
        </div>
      </div>
    );
  };
  return (
    <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
      <div className="grid2">
        <TextField name="supplierNumber" value={values.supplierNumber} wrong={wrong.has('supplierNumber')} onText={(supplierNumber) => set({ supplierNumber })} />
        <TextField
          name="billDate"
          type="date"
          max={today}
          value={values.billDate}
          wrong={wrong.has('billDate')}
          onText={(billDate) => set({ billDate, ...(values.dueDate === values.billDate ? { dueDate: billDate } : {}) })}
        />
        <TextField name="dueDate" type="date" min={values.billDate} value={values.dueDate} wrong={wrong.has('dueDate')} onText={(dueDate) => set({ dueDate })} />
        <TextField name="entryDate" type="date" max={today} value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
      </div>

      {draft ? <PhotoNotes photoId={props.photo?.id ?? ''} partyId={props.party.id} draft={draft} unknown={unknown} onPlace={place} onDrop={(index) => setUnknown((rows) => rows.filter((row) => row !== index))} /> : null}
      <h3>{t('purchases.unbilled')}</h3>
      {unbilled.length === 0 ? <p className="muted">{t('purchases.noUnbilled')}</p> : null}
      {unbilled.map((line) => waiting({ ...line, work: false }))}
      {work.length > 0 ? <h3>{t('jobWork.unbilled')}</h3> : null}
      {work.map(waiting)}

      <details open={values.lines.length > 0 || undefined}>
        <summary>{t('purchases.goodsWithBill')}</summary>
        <div className="stack tight inside">
          <p className="small muted">{t('purchases.goodsWithBillHelp')}</p>
          {warehouses.list && warehouses.list.length > 1 ? (
            <WarehouseField warehouses={warehouses.list} value={warehouseId} wrong={wrong.has('warehouseId')} onPick={(id) => set({ warehouseId: id })} />
          ) : null}
          <ItemLines
            lines={values.lines}
            // Positions in the whole bill, moved to positions in this part.
            wrong={new Set([...wrong].flatMap((at) => shift(at, goodsAt)))}
            show={['price', 'discount', 'newBatch']}
            onChange={(lines) => set({ lines })}
          />
        </div>
      </details>
      <details open={values.expenses.length > 0 || undefined}>
        <summary>{t('purchases.expenses')}</summary>
        <div className="stack tight inside">
          {values.expenses.map((expense, index) => {
            const label = (field: 'account' | 'description' | 'amount') =>
              `${t(`fields.${field}`)}, ${t('purchases.expense', { number: index + 1 })}`;
            const bad = (field: string) => wrong.has(`lines.${expensesAt + index}.${field}`);
            return (
              <div key={index} className="line">
                <select aria-label={label('account')} aria-invalid={bad('accountId')} value={expense.accountId} onChange={(event) => setExpense(index, { accountId: event.target.value })}>
                  <option value="">{t('fields.account')}</option>
                  <AccountOptions accounts={props.accounts.filter((a) => a.isActive && !a.isControl && !a.moneyKind)} />
                </select>
                <input aria-label={label('description')} placeholder={t('fields.description')} value={expense.description} onChange={(event) => setExpense(index, { description: event.target.value })} />
                <input className="num" inputMode="decimal" aria-label={label('amount')} aria-invalid={bad('amount')} placeholder={t('fields.amount')} value={expense.amount} onChange={(event) => setExpense(index, { amount: event.target.value })} />
              </div>
            );
          })}
          <div>
            <button type="button" onClick={() => set({ expenses: [...values.expenses, NO_EXPENSE] })}>
              {t('purchases.addExpense')}
            </button>
          </div>
        </div>
      </details>
      {wrong.has('lines') ? <p className="hint-error">{t('documents.noLines')}</p> : null}

      <h3>{t('purchases.gst')}</h3>
      <p className="small muted">{t('purchases.gstHelp')}</p>
      {withGoods ? null : <GstinField gstins={gstins} value={values.gstRegistrationId} wrong={wrong.has('gstRegistrationId')} onPick={(id) => set({ gstRegistrationId: id })} />}
      <div className="grid2">
        {GST_PARTS.map(money)}
        {money('charges')}
        <SelectField
          name="chargesTo"
          value={values.chargesTo}
          options={(['stock', 'expense'] as const).map((value) => ({ value, label: t(`purchases.chargesTo.${value}`) }))}
          onPick={(chargesTo) => set({ chargesTo })}
        />
      </div>
      <CheckField label={t('purchases.noCredit')} checked={values.noCredit} onCheck={(noCredit) => set({ noCredit })} />
      <CheckField label={t('purchases.reverseCharge')} checked={values.reverseCharge} onCheck={(reverseCharge) => set({ reverseCharge })} />
      <div className="grid2">
        <TextField
          name="total"
          inputMode="decimal"
          className="num"
          value={values.total}
          wrong={wrong.has('total')}
          note={t('purchases.addsUp', { amount: rupees(expected.toString()) })}
          onText={(total) => set({ total })}
        />
        {money('tds')}
        <TextField span name="narration" value={values.notes} wrong={wrong.has('notes')} onText={(notes) => set({ notes })} />
      </div>
      <ErrorNote error={warehouses.error} onRetry={warehouses.reload} />
      <ErrorNote error={error} />
      <button type="submit" className="primary" disabled={busy || !warehouses.list}>
        {t('app.save')}
      </button>
    </form>
  );
}

/** What the person still has to say about the lines of a photo. */
function PhotoNotes(props: {
  photoId: string;
  partyId: string;
  draft: PhotoDraft;
  unknown: number[];
  onPlace: (index: number, line: PhotoLine) => void;
  onDrop: (index: number) => void;
}) {
  const t = useTranslations('photos');
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const units = props.draft.lines.filter((line) => line.item && line.unit && !line.unitId);
  const printed = (line: PhotoLine) => [line.quantity, line.unit, line.price ? `₹${line.price}` : null].filter(Boolean).join(' ');
  return (
    <div className="stack tight">
      {units.map((line, index) => (
        <p key={index} className="note">
          {t('checkUnit', { name: line.item?.name ?? '', printed: printed(line) })}
        </p>
      ))}
      {props.unknown.length > 0 ? <h3>{t('unknown')}</h3> : null}
      {props.unknown.length > 0 ? <p className="small muted">{t('unknownHelp')}</p> : null}
      {props.unknown.map((index) => {
        const line = props.draft.lines[index];
        return line ? (
          <div key={index} className="goods">
            <div className="row between">
              <span>
                <strong>{line.name}</strong> <span className="small muted">{printed(line)}</span>
              </span>
              <button type="button" className="link" onClick={() => props.onDrop(index)}>
                {t('leaveOut')}
              </button>
            </div>
            <SuggestBox
              label={t('whichItem', { name: line.name })}
              find={async (q) => {
                const page = await api<{ items: Item[] }>(`${path}/items?${new URLSearchParams({ q, limit: '8' })}`);
                return page.items.filter((item) => item.kind === 'stocked').map((item) => ({ kind: 'item' as const, id: item.id, name: item.name, detail: item.sku ?? '' }));
              }}
              onPick={({ id }) => {
                if (busy) return;
                void run<PhotoLine>('POST', `${path}/bill-photos/${props.photoId}/names`, { partyId: props.partyId, itemId: id, line: index }).then((known) => known && props.onPlace(index, known));
              }}
            />
          </div>
        ) : null;
      })}
      <ErrorNote error={error} />
    </div>
  );
}

/** `lines.5.price` with three lines before becomes `lines.2.price`. */
function shift(at: string, by: number): string[] {
  const [, index, rest] = /^lines\.(\d+)\.(.+)$/.exec(at) ?? [];
  const moved = Number(index) - by;
  return index !== undefined && moved >= 0 ? [`lines.${moved}.${rest}`] : [];
}

/** Sends goods back, against the bill or, when no bill came yet, the receipt. */
export function ReturnDialog(props: FormProps & { source: { bill: Bill } | { receipt: GoodsReceipt } }) {
  const t = useTranslations();
  const { path } = useCompany();
  const saved = useSavedMessage();
  const { busy, error, run } = useChange();
  const bill = 'bill' in props.source ? props.source.bill : null;
  const receipt = 'receipt' in props.source ? props.source.receipt : null;
  const lines = bill
    ? bill.lines.filter((line) => line.itemId).map(({ id, name, unit, returnable }) => ({ id, name, unit, left: returnable ?? '0' }))
    : (receipt?.lines ?? []).map(({ id, item, unit, left }) => ({ id, name: item, unit, left }));
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const { values, set, wrong, check } = useForm({ date: todayInIndia(), reason: '', cgst: '', sgst: '', igst: '', cess: '' });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = {
      date: values.date,
      reason: values.reason,
      receiptId: receipt?.id ?? null,
      billId: bill?.id ?? null,
      lines: lines.flatMap(({ id }) => (quantities[id]?.trim() ? [{ lineId: id, quantity: quantities[id] }] : [])),
      ...Object.fromEntries(GST_PARTS.map((part) => [part, values[part] || '0'])),
    };
    if (!check(createPurchaseReturnSchema, input)) return;
    const result = await run<{ number: string | null }>('POST', `${path}/purchase-returns`, input);
    if (result) props.onDone(saved(result));
  };
  return (
    <Dialog wide title={t('purchases.addReturn')} onClose={props.onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <p>{t('purchases.against', { number: (bill ?? receipt)?.number ?? '' })}</p>
        {bill ? <p className="muted">{t('purchases.returnHelp')}</p> : null}
        <div className="grid2">
          {lines
            .filter(({ left }) => left !== '0')
            .map((line) => (
              <label key={line.id} className="field">
                <span>
                  {line.name}{' '}
                  <span className="small muted">
                    {t('purchases.canReturn')}: {line.left} {line.unit}
                  </span>
                </span>
                <input
                  className="num"
                  inputMode="decimal"
                  aria-label={t('documents.of', { field: t('fields.quantity'), name: line.name })}
                  value={quantities[line.id] ?? ''}
                  onChange={(event) => setQuantities((all) => ({ ...all, [line.id]: event.target.value }))}
                />
              </label>
            ))}
        </div>
        {[...wrong].some((at) => at.startsWith('lines')) ? <p className="hint-error">{t('hints.quantity')}</p> : null}
        <div className="grid2">
          <TextField name="date" type="date" max={todayInIndia()} value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
          <TextField name="reason" value={values.reason} wrong={wrong.has('reason')} onText={(reason) => set({ reason })} />
          {bill
            ? GST_PARTS.filter((part) => bill[part] !== '0.00').map((part) => (
                <TextField key={part} name={part} inputMode="decimal" className="num" value={values[part]} wrong={wrong.has(part)} onText={(text) => set({ [part]: text })} />
              ))
            : null}
        </div>
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy}>
          {t('purchases.addReturn')}
        </button>
      </form>
    </Dialog>
  );
}
