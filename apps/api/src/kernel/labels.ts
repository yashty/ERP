import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { LabelSize } from '@erp/shared';
import { prepareZXingModule, writeBarcode } from 'zxing-wasm/writer';
import { AppError } from './errors.ts';
import { type Paper, pdfOf } from './pdf.ts';
import { escapeHtml } from './show.ts';

/** Labels with a barcode, for a sheet of 24 on A4 or for a label printer. */

export interface Label {
  title: string;
  lines: string[];
  /** What a scanner reads. Printed under the bars too, so that people can type it. */
  code: string;
}

let ready = false;
function prepare() {
  if (ready) return;
  // From our own copy. Without this the library would fetch it from the internet.
  const file = createRequire(import.meta.url).resolve('zxing-wasm/writer/zxing_writer.wasm');
  prepareZXingModule({ overrides: { wasmBinary: new Uint8Array(readFileSync(file)).buffer } });
  ready = true;
}

/** How many of the thinnest bars fit side by side: 0.19 mm each on a sheet, and two dots of a label printer on a roll. */
const FITS: Record<LabelSize, number> = { sheet: 326, roll: 184 };
const WIDTH = /<svg width="(\d+)" height="(\d+)"/;

/**
 * Bars that every scanner reads. A code that is too long for the label, or has letters that bars
 * cannot hold, such as Hindi, becomes a square code. Cameras read that, and most newer scanners.
 */
export async function barcodeSvg(code: string, size: LabelSize): Promise<{ svg: string; square: boolean }> {
  prepare();
  const bars = /^[\x20-\x7e]+$/.test(code) ? await writeBarcode(code, { format: 'Code128', withQuietZones: true }) : null;
  const square = !bars || bars.error !== '' || Number(WIDTH.exec(bars.svg)?.[1] ?? Infinity) > FITS[size];
  const { svg, error } = square ? await writeBarcode(code, { format: 'QRCode', withQuietZones: true }) : bars;
  if (error || !svg) throw new AppError('no_code', 'This cannot be printed as a barcode');
  // Only the drawing: the page around it is HTML. Bars may be stretched, squares may not.
  const [, width, height] = WIDTH.exec(svg) ?? [];
  const drawing = svg.slice(svg.indexOf('<svg')).replace(/<svg [^>]*>/, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}"${square ? '' : ' preserveAspectRatio="none"'} shape-rendering="crispEdges">`);
  return { svg: drawing, square };
}

const PAPER: Record<LabelSize, Paper> = {
  sheet: { format: 'A4' },
  roll: { width: '50mm', height: '25mm' },
};
const STYLE: Record<LabelSize, string> = {
  sheet: '.label{width:70mm;height:37mm;padding:3mm 4mm;float:left} .label:nth-child(24n+1):not(:first-child){break-before:page} body{font-size:9pt} .bars svg{height:12mm} .square svg{height:15mm}',
  roll: '.label{width:50mm;height:25mm;padding:1.2mm 2mm} .label:not(:first-child){break-before:page} body{font-size:6.5pt} .bars svg{height:8mm} .square svg{height:10mm}',
};

export async function labelsHtml(labels: readonly Label[], size: LabelSize): Promise<string> {
  const drawn = new Map<string, Awaited<ReturnType<typeof barcodeSvg>>>();
  for (const { code } of labels) if (!drawn.has(code)) drawn.set(code, await barcodeSvg(code, size));
  return `<!doctype html><html><meta charset="utf-8"><title>Labels</title><style>
  *{box-sizing:border-box} body{font-family:"Noto Sans","Noto Sans Devanagari",Arial,sans-serif;color:#000;margin:0}
  .label{overflow:hidden;text-align:center;line-height:1.25;break-inside:avoid} .label div{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .label b{display:block;font-size:1.25em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap} svg{display:block;margin:.6mm auto 0} .bars svg{width:100%}
  ${STYLE[size]}</style><body>${labels
    .map((label) => {
      const { svg, square } = drawn.get(label.code) ?? { svg: '', square: false };
      return `<div class="label ${square ? 'square' : 'bars'}"><b>${escapeHtml(label.title)}</b>${label.lines.filter(Boolean).map((line) => `<div>${escapeHtml(line)}</div>`).join('')}${svg}<div>${escapeHtml(label.code)}</div></div>`;
    })
    .join('')}</body></html>`;
}

/** Read the labels in the transaction; the file is drawn after it. */
export function labelFile(name: string, labels: readonly Label[], size: LabelSize) {
  if (labels.length === 0) throw new AppError('nothing_to_post', 'There is nothing to print');
  return { fileName: `${name}.pdf`, data: async () => pdfOf(await labelsHtml(labels, size), PAPER[size]) };
}
