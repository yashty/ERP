'use client';
import { type BillPhoto, type BillPhotoList, type BillReader, todayInIndia } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { ApiError } from '../lib/api.ts';
import { rupees, useFormat } from '../lib/format.ts';
import { useChange, useLoad } from '../lib/hooks.ts';
import { useCompany } from './company.tsx';
import { CheckField } from './form.tsx';
import { PhotoBill } from './purchases.tsx';
import { Dialog, ErrorNote, Loading } from './ui.tsx';

/** Long side in pixels. Small print stays readable, and phones take far larger pictures. */
const LONG_SIDE = 2400;

/** A smaller JPEG, upright, without the place and time that phones write into photos. */
async function smaller(file: File): Promise<File> {
  try {
    const picture = await createImageBitmap(file);
    const scale = Math.min(1, LONG_SIDE / Math.max(picture.width, picture.height));
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = [Math.round(picture.width * scale), Math.round(picture.height * scale)];
    const pen = canvas.getContext('2d');
    if (!pen) throw new Error('No canvas');
    pen.fillStyle = '#fff';
    pen.fillRect(0, 0, canvas.width, canvas.height);
    pen.drawImage(picture, 0, 0, canvas.width, canvas.height);
    picture.close();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
    if (!blob) throw new Error('No picture');
    return new File([blob], 'bill.jpg', { type: 'image/jpeg' });
  } catch {
    throw new ApiError('file_not_photo');
  }
}

/** The button, and everything behind it. */
export function FromPhoto({ onDone }: { onDone: (message: string) => void }) {
  const t = useTranslations('photos');
  const { can } = useCompany();
  const [open, setOpen] = useState(false);
  const [photoId, setPhotoId] = useState<string>();
  const close = () => {
    setOpen(false);
    setPhotoId(undefined);
  };
  if (!can('bills.create')) return null;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        {t('button')}
      </button>
      {open ? (
        <Dialog wide title={t('title')} onClose={close}>
          {photoId ? (
            <OnePhoto
              key={photoId}
              id={photoId}
              onBack={() => setPhotoId(undefined)}
              onDone={(message) => {
                close();
                onDone(message);
              }}
            />
          ) : (
            <Photos onOpen={setPhotoId} />
          )}
        </Dialog>
      ) : null}
    </>
  );
}

function Photos({ onOpen }: { onOpen: (id: string) => void }) {
  const t = useTranslations('photos');
  const format = useFormat();
  const { path } = useCompany();
  const reader = useLoad<BillReader>(`${path}/bill-reader`);
  const photos = useLoad<BillPhotoList>(`${path}/bill-photos`);
  const { busy, error, run } = useChange();
  const [failed, setFailed] = useState<ApiError>();
  const send = async (file: File) => {
    setFailed(undefined);
    let picture: File;
    try {
      picture = await smaller(file);
    } catch (e) {
      setFailed(e as ApiError);
      return;
    }
    const added = await run<{ id: string }>('POST', `${path}/bill-photos`, picture);
    if (added) onOpen(added.id);
  };
  const erase = async (id: string) => {
    if (await run('DELETE', `${path}/bill-photos/${id}`)) photos.reload();
  };
  if (reader.error) return <ErrorNote error={reader.error} onRetry={reader.reload} />;
  if (!reader.data) return <Loading />;
  return (
    <div className="stack">
      {reader.data.isEnabled ? (
        <>
          <label className="field">
            <span>{t('take')}</span>
            <input
              type="file"
              accept="image/*"
              disabled={busy}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file) void send(file);
              }}
            />
          </label>
          <p className="small muted">
            {t('help')} {t('left', { count: reader.data.used, limit: reader.data.limit })}
          </p>
        </>
      ) : (
        <p className="note">
          {t('off')} {reader.data.isConnected ? t('offHelp') : t('notConnected')}
        </p>
      )}
      <ErrorNote error={failed ?? error ?? photos.error} />
      {photos.data?.length ? (
        <>
          <h3>{t('waiting')}</h3>
          <ul className="list">
            {photos.data.map((photo) => (
              <li key={photo.id} className="row between">
                <span>
                  <strong>{photo.supplierName ?? t('noName', { date: format.date(todayInIndia(new Date(photo.createdAt))) })}</strong> <span className="tag">{t(`states.${photo.state}`)}</span>
                  {photo.total ? <span className="small muted block">₹{rupees(photo.total)}</span> : null}
                </span>
                <span className="row">
                  <button type="button" onClick={() => onOpen(photo.id)}>
                    {t('open')}
                  </button>
                  <button type="button" className="link" disabled={busy} onClick={() => void erase(photo.id)}>
                    {t('erase')}
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}

function OnePhoto({ id, onBack, onDone }: { id: string; onBack: () => void; onDone: (message: string) => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { data, error, reload } = useLoad<BillPhoto>(`${path}/bill-photos/${id}`);
  const waiting = data?.state === 'waiting';
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(reload, 2000);
    return () => clearInterval(timer);
  }, [waiting, reload]);
  const draft = data?.draft;
  return (
    <div className="stack">
      <div>
        <button type="button" className="link" onClick={onBack}>
          {t('photos.waiting')}
        </button>
      </div>
      <ErrorNote error={error} onRetry={reload} />
      {!data && !error ? <Loading /> : null}
      {waiting ? <p role="status">{t('photos.reading')}</p> : null}
      {data?.problem ? <p className="note error" role="alert">{t(`photos.problems.${data.problem}`)}</p> : null}
      {data ? (
        <div className={draft ? 'photo-check' : undefined}>
          <details open={data.state === 'read' || undefined}>
            <summary>{t('photos.photo')}</summary>
            <img className="bill-photo" src={`/api/v1${path}/bill-photos/${id}/file`} alt={t('photos.photo')} />
          </details>
          {draft ? (
            <div>
              <p className="note">{t('photos.check')}</p>
              <PhotoBill photo={{ ...data, draft }} onDone={onDone} />
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** The owner agrees, or takes it back. */
export function BillReaderSettings() {
  const t = useTranslations('photos');
  const { path, can } = useCompany();
  const { data, error, reload } = useLoad<BillReader>(`${path}/bill-reader`);
  const { busy, error: failed, run } = useChange();
  if (error?.code === 'forbidden') return null;
  return (
    <section className="panel stack tight">
      <h2>{t('setting')}</h2>
      <p className="small">{t('agreeHelp')}</p>
      <CheckField
        label={t('agree')}
        checked={data?.isEnabled ?? false}
        disabled={!data?.isConnected || busy || !can('company.manage')}
        onCheck={(isEnabled) => {
          if (data) void run('PUT', `${path}/bill-reader`, { isEnabled, rowVersion: data.rowVersion }).then(reload);
        }}
      />
      {data ? <p className="small muted">{data.isConnected ? t('left', { count: data.used, limit: data.limit }) : t('notConnected')}</p> : null}
      <ErrorNote error={error ?? failed} onRetry={reload} />
    </section>
  );
}
