'use client';
import { useTranslations } from 'next-intl';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';

/** Loaded with the first use of the camera, from our own server. */
async function loadReader() {
  const { prepareZXingModule, readBarcodes } = await import('zxing-wasm/reader');
  prepareZXingModule({ overrides: { locateFile: () => '/zxing_reader.wasm' } });
  return (image: ImageData) => readBarcodes(image, { formats: ['EANUPC', 'Code128', 'Code39', 'ITF', 'QRCode'], maxNumberOfSymbols: 1 });
}

/** The same code counts again once it was out of sight for this long. */
const AWAY_MS = 900;
const EVERY_MS = 120;

/** Shows what the camera sees and reads barcodes in it, until it is taken off the page. */
function Camera({ onCode }: { onCode: (code: string) => void }) {
  const t = useTranslations('scan');
  const video = useRef<HTMLVideoElement>(null);
  const [problem, setProblem] = useState<'denied' | 'failed'>();
  const latest = useRef(onCode);
  useEffect(() => {
    latest.current = onCode;
  });
  useEffect(() => {
    let over = false;
    let stream: MediaStream | undefined;
    const start = async () => {
      // Browsers hide the camera from pages that did not come over a safe connection.
      if (!('mediaDevices' in navigator)) throw new Error('No camera');
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
      const screen = video.current;
      if (over || !screen) return;
      screen.srcObject = stream;
      const [read] = await Promise.all([loadReader(), screen.play()]);
      const canvas = document.createElement('canvas');
      const paper = canvas.getContext('2d', { willReadFrequently: true });
      let seen = { code: '', at: 0 };
      while (!over) {
        await new Promise((resolve) => setTimeout(resolve, EVERY_MS));
        if (!paper || screen.videoWidth === 0 || document.hidden) continue;
        canvas.width = screen.videoWidth;
        canvas.height = screen.videoHeight;
        paper.drawImage(screen, 0, 0);
        const [found] = await read(paper.getImageData(0, 0, canvas.width, canvas.height));
        const code = found?.text.trim();
        // `over` changes while the picture is read.
        if (!code || (over)) continue;
        const now = performance.now();
        if (code !== seen.code || now - seen.at > AWAY_MS) latest.current(code);
        seen = { code, at: now };
      }
    };
    start().catch((error: unknown) => {
      if (!over) setProblem(error instanceof DOMException && error.name === 'NotAllowedError' ? 'denied' : 'failed');
    });
    return () => {
      over = true;
      for (const track of stream?.getTracks() ?? []) track.stop();
    };
  }, []);
  return problem ? (
    <p className="hint-error" role="alert">
      {t(problem)}
    </p>
  ) : (
    <video ref={video} className="camera" muted playsInline aria-label={t('view')} />
  );
}

/** Turns the camera on and off. */
export function CameraScan({ onCode, once = false }: { onCode: (code: string) => void; /** Off again after the first code. */ once?: boolean }) {
  const t = useTranslations('scan');
  const [on, setOn] = useState(false);
  return (
    <>
      <button type="button" aria-pressed={on} onClick={() => setOn(!on)}>
        {t(on ? 'cameraOff' : 'cameraOn')}
      </button>
      {on ? (
        <Camera
          onCode={(code) => {
            if (once) setOn(false);
            onCode(code);
          }}
        />
      ) : null}
    </>
  );
}

export interface ScanAnswer {
  ok: boolean;
  text: ReactNode;
}

/** For the hand-held scanner, which types a code and presses Enter, for the camera, and for fingers. */
export function ScanBox({ label, answer, question, onCode }: { label: string; answer: ScanAnswer | undefined; /** Shown in place of the answer. */ question?: ReactNode; onCode: (code: string) => void }) {
  const t = useTranslations('scan');
  const id = useId();
  const [text, setText] = useState('');
  const box = useRef<HTMLInputElement>(null);
  // After a tap on a button, the next scan would type into nothing.
  useEffect(() => {
    const catchScan = (event: KeyboardEvent) => {
      const at = document.activeElement;
      const typing = at instanceof HTMLInputElement || at instanceof HTMLSelectElement || at instanceof HTMLTextAreaElement;
      if (typing || at?.closest('dialog') || event.ctrlKey || event.metaKey || event.altKey || event.key.length !== 1 || event.key === ' ') return;
      box.current?.focus();
    };
    document.addEventListener('keydown', catchScan);
    return () => document.removeEventListener('keydown', catchScan);
  }, []);
  return (
    <form
      className="scan stack tight"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const code = text.trim();
        setText('');
        if (code) onCode(code);
      }}
    >
      <label htmlFor={id}>{label}</label>
      <div className="row">
        <input ref={box} id={id} autoComplete="off" autoCapitalize="characters" enterKeyHint="done" value={text} onChange={(event) => setText(event.target.value)} />
        <button type="submit">{t('enter')}</button>
        <CameraScan onCode={onCode} />
      </div>
      {question}
      <div role="status" className={answer && !question ? `note ${answer.ok ? 'done' : 'error'}` : undefined}>
        {question ? null : answer?.text}
      </div>
    </form>
  );
}
