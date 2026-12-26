// Loaded by each page of the site before its own script: the pages call the app as they do on your computer
// (fetch('/api/…')), and here those calls go to the app running in a worker of this page instead of a server.
import { webImportPage } from './import-page.mjs';

const worker = new Worker(new URL('./app.worker.js', import.meta.url), { type: 'module', name: 'app' });
const waiting = new Map();
let asked = 0;
const answer = (id, { status, type, body }) => { waiting.get(id)?.(new Response(body, { status, headers: { 'content-type': type } })); waiting.delete(id); };
worker.onmessage = ({ data: { id, ...res } }) => answer(id, res);
worker.onerror = (e) => {
  e.preventDefault();
  for (const id of [...waiting.keys()]) answer(id, { status: 500, type: 'application/json', body: JSON.stringify({ error: 'The tracker could not start in this browser.' }) });
};

const real = window.fetch.bind(window);
window.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, location.href);
  if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return real(input, init);
  const body = init.body == null ? null : new Uint8Array(await new Response(init.body).arrayBuffer());
  return new Promise((res) => {
    waiting.set(++asked, res);
    worker.postMessage({ id: asked, method: init.method ?? 'GET', url: url.pathname + url.search, body }, body ? [body.buffer] : []);
  });
};
webImportPage(document);
