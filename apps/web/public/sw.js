// Opens the page for taking orders when there is no internet. Nothing else is kept: every other
// page and all data go to the server as usual. See docs/adr/0025-orders-without-internet.md.
const PAGES = 'erp-pages-1';
const FILES = 'erp-files-1';
const FIELD = /^\/c\/[\w-]+\/field\/?$/;
const INSIDE = /^\/(companies|c\/.*)?$/;
const WAIT_MS = 5000;
const ANY = { ignoreSearch: true, ignoreVary: true };

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

const filesIn = (html) => [...new Set(html.match(/\/_next\/static\/[\w./~%-]+\.(?:js|css|woff2)/g) ?? [])];

/** Keeps one page with all files it needs. A file never changes under its name. */
async function keep(path) {
  const answer = await fetch(path, { credentials: 'same-origin', cache: 'no-store' });
  if (!answer.ok || answer.redirected) return;
  const [pages, files] = [await caches.open(PAGES), await caches.open(FILES)];
  for (const url of filesIn(await answer.clone().text())) {
    if (await files.match(url, ANY)) continue;
    const file = await fetch(url);
    // Without all its files the page would not work, so the one kept before stays.
    if (!file.ok) return;
    await files.put(url, file);
  }
  await pages.put(path, answer);
  const needed = new Set();
  for (const request of await pages.keys()) {
    const page = await pages.match(request, ANY);
    for (const url of filesIn(await page.text())) needed.add(url);
  }
  for (const request of await files.keys()) if (!needed.has(new URL(request.url).pathname)) await files.delete(request);
}

self.addEventListener('message', (event) => {
  const path = event.data?.keep;
  if (typeof path === 'string' && FIELD.test(path)) event.waitUntil(keep(path).catch(() => undefined));
});

async function open(request, path) {
  const field = FIELD.test(path);
  try {
    // Other pages have no copy, so a slow answer is worth waiting for.
    return await fetch(request, field ? { signal: AbortSignal.timeout(WAIT_MS) } : {});
  } catch (error) {
    const page = await caches.match(path, { ...ANY, cacheName: PAGES });
    if (page) return page;
    // Someone who starts the program without internet comes to the page that works.
    const kept = field ? [] : (await (await caches.open(PAGES)).keys()).map((page) => new URL(page.url).pathname);
    const next = kept.find((page) => page.split('/')[2] === path.split('/')[2]) ?? kept[0];
    if (next) return Response.redirect(next, 302);
    throw error;
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (request.mode === 'navigate' && INSIDE.test(url.pathname)) event.respondWith(open(request, url.pathname));
  else if (url.pathname.startsWith('/_next/static/')) {
    event.respondWith(caches.match(request, { ...ANY, cacheName: FILES }).then((file) => file ?? fetch(request)));
  }
});
