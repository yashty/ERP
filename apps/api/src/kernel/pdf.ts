import { type Browser, chromium } from 'playwright-core';
import { config } from './config.ts';

/** Prints HTML of our own as an A4 file. Nothing in it can run a script or reach the network. */

let browser: Promise<Browser> | null = null;
let running = 0;
const waiting: (() => void)[] = [];
const AT_ONCE = 3;

async function open(): Promise<Browser> {
  const started = chromium.launch(config.CHROMIUM_PATH ? { executablePath: config.CHROMIUM_PATH } : {});
  browser = started;
  try {
    const opened = await started;
    // The next file starts a new one if this one dies.
    opened.on('disconnected', () => {
      if (browser === started) browser = null;
    });
    return opened;
  } catch (error) {
    browser = null;
    throw error;
  }
}

export async function pdfOf(html: string): Promise<Buffer> {
  if (running >= AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve));
  running += 1;
  try {
    const context = await (await (browser ?? open())).newContext({ javaScriptEnabled: false, offline: true });
    try {
      const page = await context.newPage();
      await page.setContent(html, { waitUntil: 'load', timeout: 10_000 });
      return await page.pdf({
        format: 'A4',
        printBackground: true,
        margin: { top: '12mm', bottom: '18mm', left: '12mm', right: '12mm' },
        displayHeaderFooter: true,
        headerTemplate: '<span></span>',
        footerTemplate:
          '<div style="font-size:8px;width:100%;text-align:center"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',
      });
    } finally {
      await context.close();
    }
  } finally {
    running -= 1;
    waiting.shift()?.();
  }
}

export async function closePdf(): Promise<void> {
  await (await browser?.catch(() => null))?.close();
}
