// Loaded by each page of the site before its own script: the pages call the app as they do on your computer
// (fetch('/api/…')), and here those calls go to the app running in a worker of this page instead of a server.
import { webImportPage } from './import-page.mjs';
import { COULD_NOT_START_TEXT } from './app-texts.mjs';

const worker = new Worker(new URL('./app.worker.js', import.meta.url), { type: 'module', name: 'app' });
const waiting = new Map();
let asked = 0;
const answer = (id, { status, type, body }) => { waiting.get(id)?.(new Response(body, { status, headers: { 'content-type': type } })); waiting.delete(id); };
worker.onmessage = ({ data: { id, ...res } }) => answer(id, res);
worker.onerror = (e) => {
  e.preventDefault();
  for (const id of [...waiting.keys()]) answer(id, { status: 500, type: 'application/json', body: JSON.stringify({ error: COULD_NOT_START_TEXT }) });
};

const real = window.fetch.bind(window);
window.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, location.href);
  if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return real(input, init);
  // What can be captured is only the shared window, known before the app has started: Start live has to ask the browser
  // right after the click, or the browser refuses.
  if (url.pathname === '/api/captures') return Response.json([]);
  const body = init.body == null ? null : new Uint8Array(await new Response(init.body).arrayBuffer());
  return new Promise((res) => {
    waiting.set(++asked, res);
    worker.postMessage({ id: asked, method: init.method ?? 'GET', url: url.pathname + url.search, body }, body ? [body.buffer] : []);
  });
};
// A page that leaves in the middle of a capture says so with a beacon (ui/public/replay.js). The worker ends with its
// page, so the stop may not be finished: what was read until the last save is kept (docs/website.md).
const beacon = navigator.sendBeacon.bind(navigator);
navigator.sendBeacon = (url, data) => {
  const to = new URL(url, location.href);
  if (to.origin !== location.origin || !to.pathname.startsWith('/api/')) return beacon(url, data);
  worker.postMessage({ id: 0, method: 'POST', url: to.pathname + to.search, body: null });
  return true;
};
webImportPage(document);
