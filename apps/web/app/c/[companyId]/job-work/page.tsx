'use client';
import { type Challan, createJobReturnSchema, type JobWorkStatus, type Outside, type PostResult, todayInIndia } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { CancelDocument, DocumentDialog, DocumentPage, ItemName, LinesTable, Totals } from '../../../../components/documents.tsx';
import { DownloadButton } from '../../../../components/download.tsx';
import { TextField, useForm } from '../../../../components/form.tsx';
import { GstinField, ofGstin, useGstins } from '../../../../components/gstins.tsx';
import { useWarehouses, WarehouseField } from '../../../../components/item-lines.tsx';
import { ChallanForm, readWorkerChallan, WorkerChallanFields } from '../../../../components/job-work.tsx';
import { RangePicker } from '../../../../components/pickers.tsx';
import { useSavedMessage } from '../../../../components/purchases.tsx';
import { useSharing } from '../../../../components/sales.tsx';
import { Dialog, ErrorNote } from '../../../../components/ui.tsx';
import { presetRange, useFormat } from '../../../../lib/format.ts';
import { useChange, useLoad } from '../../../../lib/hooks.ts';

interface Props {
  onClose: () => void;
  onDone: (message: string) => void;
}

export default function JobWorkPage() {
  const t = useTranslations();
  const { path } = useCompany();
  const status = useLoad<JobWorkStatus>(`${path}/job-work`);
  const outside = useLoad<Outside>(`${path}/job-work/outside`);
  const then = (done: (message: string) => void) => (message: string) => {
    outside.reload();
    done(message);
  };
  return (
    <DocumentPage
      canBeOpen
      title={t('nav.jobWork')}
      resource="job-work-challans"
      empty={t('jobWork.empty')}
      {...(status.data?.allowed ? { add: { label: t('jobWork.send'), permission: 'production.manage' as const } } : {})}
      above={
        <>
          <ErrorNote error={status.error ?? outside.error} onRetry={() => { status.reload(); outside.reload(); }} />
          {status.data && !status.data.allowed ? <p className="note">{t('jobWork.off')}</p> : null}
          {status.data?.months ? <p className="muted">{t('jobWork.limit', { months: status.data.months })}</p> : null}
          {outside.data?.length ? <StillOutside rows={outside.data} /> : null}
          <ForTheReturn />
        </>
      }
      form={(close, done) => <ChallanForm onClose={close} onDone={then(done)} />}
      view={(id, close, done) => <View key={id} id={id} onClose={close} onDone={then(done)} />}
    />
  );
}

function StillOutside({ rows }: { rows: Outside }) {
  const t = useTranslations();
  const format = useFormat();
  return (
    <section className="stack tight">
      <h2>{t('jobWork.outside')}</h2>
      <LinesTable
        lines={rows.map((row) => ({ ...row, id: row.lineId }))}
        name={(row) => (
          <>
            <ItemName line={row} /> <span className="small muted">{row.party}, {row.number}</span>
          </>
        )}
        columns={[
          { label: t('jobWork.sent'), cell: (row) => `${row.sent} ${row.unit}` },
          { label: t('jobWork.left'), cell: (row) => <strong>{row.left}</strong> },
          {
            label: t('jobWork.lastDay'),
            cell: (row) =>
              row.lastDay === null ? '–' : (
                <span className={row.state === 'late' ? 'hint-error' : undefined}>
                  {format.date(row.lastDay)} {row.state === 'ok' ? null : <span className="tag">{t(`jobWork.${row.state}`)}</span>}
                </span>
              ),
          },
        ]}
      />
      {rows.some((row) => row.state === 'late') ? <p className="note">{t('jobWork.lateHelp')}</p> : null}
    </section>
  );
}

/** The columns of form ITC-04 for some months, as Excel. */
function ForTheReturn() {
  const t = useTranslations('jobWork');
  const { path, can } = useCompany();
  const gstins = useGstins();
  const [range, setRange] = useState(() => presetRange('thisYear'));
  const [registration, setRegistration] = useState<string | null>(null);
  if (!can('data.export') || !gstins.main?.gstin) return null;
  return (
    <details>
      <summary>{t('itc04')}</summary>
      <div className="stack tight inside">
        <p className="small muted">{t('itc04Help')}</p>
        <GstinField gstins={gstins} value={registration} onPick={setRegistration} />
        <div className="row">
          <RangePicker value={range} start="thisYear" onChange={setRange} />
          <DownloadButton path={`${path}/job-work/export?from=${range.from}&to=${range.to}${ofGstin(registration)}`} />
        </div>
      </div>
    </details>
  );
}

function View({ id, onClose, onDone }: Props & { id: string }) {
  const t = useTranslations();
  const format = useFormat();
  const { can } = useCompany();
  const { print } = useSharing('job-work-challans');
  const [returning, setReturning] = useState(false);
  return (
    <DocumentDialog<Challan> path={`job-work-challans/${id}`} title={(row) => row.party} onClose={onClose}>
      {(row) => {
        const manages = can('production.manage');
        const live = row.back.filter((one) => !one.cancelled);
        const returns = [...new Map(live.filter((one) => one.kind === 'return').map((one) => [one.id, one])).values()];
        return (
          <>
            <p>
              {t('jobWork.from', { warehouse: row.warehouse })} {row.lastDay ? t('jobWork.backBy', { date: format.date(row.lastDay) }) : null}
            </p>
            <div className="row">
              <button type="button" onClick={() => print(id)}>
                {t('jobWork.print')}
              </button>
              {manages && row.lines.some((line) => line.left !== '0') ? (
                <button type="button" onClick={() => setReturning(true)}>
                  {t('jobWork.back')}
                </button>
              ) : null}
            </div>
            <LinesTable
              lines={row.lines.map((line) => ({ ...line, id: line.lineId }))}
              name={(line) => <ItemName line={line} />}
              columns={[
                { label: t('jobWork.sent'), cell: (line) => `${line.sent} ${line.unit}` },
                { label: t('jobWork.left'), cell: (line) => line.left },
              ]}
            />
            <Totals rows={[[t('jobWork.total'), row.total]]} />
            {row.back.length > 0 ? (
              <>
                <h3>{t('jobWork.cameBack')}</h3>
                <LinesTable
                  lines={row.back.map((one, index) => ({ ...one, id: `${one.id}${index}` }))}
                  name={(one) => (
                    <>
                      {one.item} <span className="small muted">{one.number}, {format.date(one.date)}</span>
                      {one.cancelled ? <span className="tag">{t('documents.states.cancelled')}</span> : null}
                    </>
                  )}
                  columns={[
                    { label: t('production.did'), cell: (one) => t(`jobWork.kinds.${one.kind}`) },
                    { label: t('fields.quantity'), cell: (one) => `${one.quantity} ${one.unit}` },
                  ]}
                />
              </>
            ) : null}
            {manages
              ? returns.map((one) => (
                  <div key={one.id} className="stack tight">
                    <p>{t('jobWork.cancelReturn', { number: one.number ?? '' })}</p>
                    <CancelDocument path={`job-work-returns/${one.id}`} number={one.number} from={one.date} onDone={onDone} />
                  </div>
                ))
              : null}
            {manages && row.state === 'open' && live.length === 0 ? (
              <CancelDocument path={`job-work-challans/${id}`} number={row.number} from={row.date} onDone={onDone} />
            ) : null}
            {returning ? <ReturnForm challan={row} onClose={() => setReturning(false)} onDone={onDone} /> : null}
          </>
        );
      }}
    </DocumentDialog>
  );
}

const NONE: Record<string, string> = {};
/** Goods that come back as they went. What was used comes back with a production order. */
function ReturnForm({ challan, onClose, onDone }: Props & { challan: Challan }) {
  const t = useTranslations();
  const { path } = useCompany();
  const saved = useSavedMessage();
  const { busy, error, run } = useChange();
  const warehouses = useWarehouses();
  const { values, set, wrong, check } = useForm({ date: todayInIndia(), warehouseId: challan.warehouseId, notes: '', challanNumber: '', challanDate: '', counts: NONE });
  const rows = challan.lines.filter((line) => line.left !== '0').map((line) => ({ ...line, id: line.lineId }));
  const filled = rows.filter((row) => values.counts[row.id]?.trim());
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const body = {
      date: values.date, warehouseId: values.warehouseId, notes: values.notes, workerChallan: readWorkerChallan(values),
      lines: filled.map((row) => ({ challanLineId: row.id, quantity: values.counts[row.id] })),
    };
    if (!check(createJobReturnSchema, body)) return;
    const result = await run<PostResult>('POST', `${path}/job-work-returns`, body);
    if (result) onDone(saved(result));
  };
  return (
    <Dialog wide title={t('jobWork.back')} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <p className="muted">{t('jobWork.backHelp')}</p>
        <LinesTable
          lines={rows}
          name={(row) => <ItemName line={row} />}
          columns={[
            { label: t('jobWork.left'), cell: (row) => `${row.left} ${row.unit}` },
            {
              label: t('production.comesBack'),
              cell: (row) => (
                <input
                  className="num"
                  inputMode="decimal"
                  autoComplete="off"
                  aria-label={t('documents.of', { field: t('production.comesBack'), name: `${row.item} ${row.batch ?? ''}`.trim() })}
                  aria-invalid={wrong.has(`lines.${filled.indexOf(row)}.quantity`)}
                  value={values.counts[row.id] ?? ''}
                  onChange={(event) => set({ counts: { ...values.counts, [row.id]: event.target.value } })}
                />
              ),
            },
          ]}
        />
        {wrong.size > 0 ? <p className="hint-error">{t(wrong.has('lines') ? 'production.nothingEntered' : 'masters.fixFields')}</p> : null}
        <div className="grid2">
          <TextField name="date" type="date" min={challan.date} max={todayInIndia()} value={values.date} wrong={wrong.has('date')} onText={(date) => set({ date })} />
          <WarehouseField warehouses={warehouses.list ?? []} value={values.warehouseId} wrong={wrong.has('warehouseId')} onPick={(id) => set({ warehouseId: id })} />
          <WorkerChallanFields values={values} wrong={wrong} set={set} />
          <TextField name="narration" value={values.notes} wrong={wrong.has('notes')} onText={(notes) => set({ notes })} />
        </div>
        <ErrorNote error={error ?? warehouses.error} />
        <button type="submit" className="primary" disabled={busy}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}
