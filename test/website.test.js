// The website (web/): the app's own code built to run in a browser with no server. Here the built app runs in Node,
// with a stand-in for the browser's store, and is asked what the pages ask. The app on a computer (ui/server.mjs) is
// asked the same, and the answers have to be the same. What only a browser has (the page's calls reaching the worker,
// reading a shared window) was run by hand in Chromium.
import 'fake-indexeddb/auto';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { createApp } from '../ui/server.mjs';
import { buildSite } from '../web/build.mjs';
import { createLooks } from '../web/looks.mjs';
import { TEXTS } from '../web/import-page.mjs';
import { NOT_HERE_TEXT, COULD_NOT_START_TEXT, STORE_FULL_TEXT, notKeptText, storeClosedText } from '../web/app-texts.mjs';
import { ASKING_TEXT, NOTHING_PICKED_TEXT } from '../ui/public/share.js';
import { MESSAGES } from '../ui/locales/zh-tw.mjs';
import { setLocale, told } from '../ui/i18n.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const fixture = (name, file = 'ocr.jsonl') => readFileSync(join(root, 'fixtures', name, file));
const dir = mkdtempSync(join(tmpdir(), 'pokecal-site-'));
const site = join(dir, 'site');
let startApp, web, local, base;

// Both are asked as the pages ask: a method, a path, a body. -> { status, json }
const asWeb = async (method, url, body = null) => { const r = await web.handle({ method, url, body }); return { status: r.status, json: JSON.parse(r.body) }; };
// Each question to the app goes on a connection of its own: the website's app answers in this same process, and while
// it works out a review nothing else runs, so a connection kept open from the question before is closed by the app's
// server (idle for 5 s) just as the next question is written to it ("fetch failed", seen on Windows where it is slower).
const asLocal = async (method, url, body = null) => { const r = await fetch(base + url, { method, body, headers: { connection: 'close' } }); return { status: r.status, json: await r.json() }; };
// When it was made is the one thing that differs.
// When a thing was made differs between the two, also in the first line of a saved battle's file.
const same = (a, b, what) => { const strip = (x) => JSON.parse(JSON.stringify(x, (k, v) => (k === 'created' ? undefined : k === 'text' && typeof v === 'string' ? v.replace(/^(\{"type":"saved","schema":1,"created":)"[^"]*"/, '$1""') : v))); assert.deepEqual(strip(a), strip(b), what); };
async function both(method, url, body) {
  const [a, b] = [await asWeb(method, url, body), await asLocal(method, url, body)];
  same(a, b, `${method} ${url}`);
  return a;
}
// The site's worker that works out turn logs, as a thread of Node's: what a browser's worker has and Node's has not is
// given to it before it starts.
const IN_WORKER = `const { parentPort, workerData } = require('node:worker_threads'), { readFileSync } = require('node:fs'), { fileURLToPath } = require('node:url');
globalThis.self = globalThis;
globalThis.addEventListener = () => {}; // for a promise nobody caught, which Node reports itself
globalThis.indexedDB = require('fake-indexeddb').indexedDB; globalThis.IDBKeyRange = require('fake-indexeddb').IDBKeyRange;
globalThis.postMessage = (m, moved) => parentPort.postMessage(m, moved);
globalThis.fetch = async (url) => new Response(readFileSync(fileURLToPath(url)));
import(workerData).then(() => parentPort.on('message', (data) => self.onmessage({ data })));`;
const parsers = [];
function startWorker(file) {
  const thread = new Worker(IN_WORKER, { eval: true, workerData: pathToFileURL(join(site, file)).href });
  const worker = { postMessage: (m, moved) => thread.postMessage(m, moved), terminate: () => thread.terminate() };
  thread.on('message', (data) => worker.onmessage({ data })).on('error', (e) => worker.onerror(e));
  return { thread, worker };
}
function startParser() {
  const { thread, worker } = startWorker('parser.worker.js');
  parsers.push(thread);
  return worker;
}
// The app starts its other workers itself, as a browser's app does.
globalThis.Worker = class { constructor(url) { return startWorker(new URL(url).pathname.split('/').at(-1)).worker; } };
const open = async () => startApp({ base: pathToFileURL(`${site}/`).href, startParser, load: async (url) => readFileSync(fileURLToPath(url)) });

before(async () => {
  await buildSite(site, { model: false, log: () => {} });
  ({ startApp } = await import(pathToFileURL(join(site, 'app.js'))));
  web = await open();
  local = createApp({ sessionsDir: join(dir, 'sessions') });
  await new Promise((res) => local.listen(0, '127.0.0.1', res));
  base = `http://127.0.0.1:${local.address().port}`;
});
after(async () => {
  await web.close();
  await local.stopJobs(); local.closeAllConnections(); await new Promise((res) => local.close(res));
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test('the site holds every page and module the app serves, and each page starts the app before its own script', () => {
  const routes = readFileSync(join(root, 'ui/server.mjs'), 'utf8').match(/'\/[\w./-]+':/g).map((r) => r.slice(2, -2));
  assert.ok(routes.includes('replay.html') && routes.includes('locales/zh-tw.mjs'), 'the app\'s list of pages was read');
  for (const route of routes) assert.ok(readFileSync(join(site, route)).length > 0, route);
  for (const page of ['index.html', 'replay.html']) {
    const html = readFileSync(join(site, page), 'utf8');
    const boot = html.indexOf('src="./web.js"'), own = html.search(/src="\.\/(import|replay)\.js"/);
    assert.ok(boot > 0 && boot < own, `${page} loads web.js first`);
    // A browser lets a script hold back the first paint only from the head; from the body the page showed in English first.
    assert.ok(own < html.indexOf('<body>') && html.match(/<script type="module" blocking="render"/g).length === 2, `${page} is drawn in its language from the first`);
  }
});

test('the site carries the notices of the projects whose data is in PokéCal\'s catalogs', () => {
  const notices = readFileSync(join(site, 'THIRD_PARTY_NOTICES.md'), 'utf8');
  for (const of of ['Guangcong Luo and other contributors', 'Paul Hallett and PokéAPI contributors', 'nerd-of-now, and other contributors']) assert.ok(notices.includes(of), of);
});

test('a saved OCR file is parsed in the browser into the battle the app makes of it', async () => {
  for (const name of ['ipad-ladder-1', 'floette-window2', 'live-1']) {
    const made = await both('POST', `/api/import/file?name=${name}.jsonl`, fixture(name));
    assert.equal(made.status, 201);
    assert.ok(made.json.games.length > 0, `${name} has a game`);
    const full = await both('GET', `/api/logs/${made.json.id}`);
    assert.ok(full.json.events.some((e) => e.type === 'turn'));
    assert.ok(Object.keys(full.json.pokemon).length >= 4, 'the Pokémon come with their pictures and types');
  }
  await both('GET', '/api/logs');
  // Totals: the same numbers for every game, from the moves the site carries.
  const totals = await both('GET', '/api/totals');
  assert.ok(Object.values(totals.json).flat().length >= 3 && Object.values(totals.json).flat().every((g) => g.sides.you.luck.crits.of >= 0));
});

test('the app answers while a long reading is parsed: a capture goes on giving its pictures', async () => {
  // Working out the log in the app's own thread held up the shared window's pictures for as long as it took, every
  // 2 s, and longer with each game of a capture: what the game showed meanwhile was never read.
  const [head, ...lines] = fixture('live-2').toString('utf8').trim().split('\n'), last = JSON.parse(lines.at(-1)).t;
  const games = Array.from({ length: 12 }, (_, i) => lines.map((l) => { const o = JSON.parse(l); return JSON.stringify({ ...o, t: +(o.t + i * (last + 60)).toFixed(2) }); })).flat();
  let longest = 0, at = performance.now();
  const beat = setInterval(() => { const now = performance.now(); longest = Math.max(longest, now - at); at = now; }, 5);
  const started = performance.now();
  const made = await asWeb('POST', '/api/import/file?name=long.jsonl', Buffer.from([head, ...games].join('\n')));
  const took = performance.now() - started;
  clearInterval(beat);
  assert.equal(made.status, 201, made.json.error);
  assert.ok(longest < took / 2, `held up for ${longest.toFixed(0)} ms of the ${took.toFixed(0)} the parse took`);
});

test('a parser that falls over fails the imports it had, each with an answer, and the next one gets a new worker', async () => {
  const cutOff = async (how) => {
    const importing = ['one', 'two'].map((n) => asWeb('POST', `/api/import/file?name=${n}.jsonl`, fixture('live-2')));
    await new Promise((res) => { setTimeout(res, 20); });
    how(parsers.at(-1));
    for (const refused of await Promise.all(importing)) {
      assert.equal(refused.status, 400);
      assert.match(refused.json.error, /could not read this OCR file: .*out of memory/);
    }
    assert.equal((await asWeb('POST', '/api/import/file?name=again.jsonl', fixture('live-1'))).status, 201);
  };
  await cutOff((thread) => thread.emit('error', new Error('out of memory')));
  await cutOff((thread) => thread.emit('message', { id: undefined, failed: 'out of memory' })); // its catalogs did not load
});

test('a saved turn log opens as it is, and a file that is neither is refused in the same words', async () => {
  const made = await both('POST', '/api/import/file?name=turn-log.jsonl', fixture('live-2', 'turn-log.jsonl'));
  assert.equal(made.json.source.kind, 'turn-log');
  const refused = await both('POST', '/api/import/file?name=notes.jsonl', Buffer.from('{"a":1}\n'));
  assert.equal(refused.status, 400);
  const broken = await both('POST', '/api/import/file?name=broken.jsonl', Buffer.from('{"profile":"ipad-zh"}\n{"regions":\n'));
  assert.equal(broken.status, 400);
});

test('Their sets says of each game what the app says, for a ladder match with a pasted team and for a broadcast', async () => {
  const ladder = await both('POST', '/api/import/file?name=ladder-sets.jsonl', fixture('live-1'));
  const pasted = await both('POST', `/api/logs/${ladder.json.id}/team`, fixture('live-1', 'team.txt'));
  assert.deepEqual(pasted.json, { ok: true });
  const review = await both('GET', `/api/logs/${ladder.json.id}/review?game=1`);
  assert.ok(review.json.cards.length > 0 && review.json.team, 'the opposing Pokémon are listed, against the pasted team');
  const cast = await both('POST', '/api/import/file?name=cast-sets.jsonl', fixture('floette-window2'));
  for (let game = 1; game <= cast.json.games.length; game++) {
    const sets = await both('GET', `/api/logs/${cast.json.id}/review?game=${game}`);
    assert.equal(sets.json.sides.length, 2, 'a broadcast has both sides');
  }
});

test('the app answers while Their sets is worked out: a capture goes on giving its pictures', async () => {
  // A second later than in the test before, whose reviews are still known.
  const later = fixture('floette-window2', 'turn-log.jsonl').toString('utf8').trim().split('\n').map((l) => { const e = JSON.parse(l); return JSON.stringify(e.t == null ? e : { ...e, t: e.t + 1 }); });
  const cast = await asWeb('POST', '/api/import/file?name=cast-beat.jsonl', Buffer.from(later.join('\n')));
  const url = `/api/logs/${cast.json.id}/review?game=${cast.json.games.length}`, answered = [];
  await asWeb('GET', url.replace(/\d+$/, '1')); // everything is loaded: from here on it is the review alone
  const sets = asWeb('GET', url).then((r) => { answered.push('sets'); return r; });
  // Ten questions one after the other, each a turn of the app's own thread, against seconds of work.
  for (let i = 0; i < 10; i++) { await new Promise((res) => { setTimeout(res, 1); }); await asWeb('GET', '/api/profiles'); }
  answered.push('others');
  assert.equal((await sets).status, 200);
  assert.deepEqual(answered, ['others', 'sets']);
});

test('a correction, undoing it and a new name are kept as the app keeps them', async () => {
  const made = await both('POST', '/api/import/file?name=to-correct.jsonl', fixture('ipad-ladder-1'));
  const id = made.json.id, { json: log } = await asWeb('GET', `/api/logs/${id}`);
  const at = log.events.findIndex((e) => e.type === 'move');
  const edit = Buffer.from(JSON.stringify({ rev: log.rev, op: 'update', index: at, fields: { move: 'Protect' } }));
  const edited = await both('POST', `/api/logs/${id}/edit`, edit);
  assert.equal(edited.status, 200, JSON.stringify(edited.json).slice(0, 200));
  assert.equal(edited.json.events[at].move, 'Protect');
  assert.equal(edited.json.edited, true);
  assert.equal((await both('POST', `/api/logs/${id}/edit`, edit)).status, 409, 'a correction to a version the page has not seen is refused');
  assert.equal((await both('POST', `/api/logs/${id}/revert`)).json.edited, false);
  assert.equal((await both('POST', `/api/logs/${id}/name`, Buffer.from('{"name":"Finals"}'))).json.name, 'Finals');
});

test('battles are still there when the site is opened again, and a deleted one is not', async () => {
  const kept = await asWeb('POST', '/api/import/file?name=kept.jsonl', fixture('live-2'));
  const gone = await asWeb('POST', '/api/import/file?name=gone.jsonl', fixture('live-2'));
  await asWeb('POST', `/api/logs/${kept.json.id}/name`, Buffer.from('{"name":"Kept"}'));
  assert.equal((await asWeb('DELETE', `/api/logs/${gone.json.id}`)).status, 200);
  // A page can leave right after its answer, with no goodbye: by then the browser's store has the change.
  const stored = await new Promise((res, rej) => {
    const open = indexedDB.open('pokecal-tracker.sessions');
    open.onerror = () => rej(open.error);
    open.onsuccess = () => {
      const all = open.result.transaction('files').objectStore('files'), keys = all.getAllKeys(), values = all.getAll();
      values.onsuccess = () => { open.result.close(); res(new Map(keys.result.map((k, i) => [k, Buffer.from(values.result[i]).toString()]))); };
    };
  });
  assert.ok([...stored].some(([path, text]) => path.startsWith(`/sessions/${kept.json.id}/`) && text.includes('"Kept"')), 'the new name is in the store');
  assert.ok(![...stored.keys()].some((path) => path.startsWith(`/sessions/${gone.json.id}/`)), 'the deleted battle is not');
  const before = (await asWeb('GET', `/api/logs/${kept.json.id}`)).json;
  await web.close();
  web = await open();
  assert.deepEqual((await asWeb('GET', `/api/logs/${kept.json.id}`)).json, before);
  assert.equal((await asWeb('GET', `/api/logs/${gone.json.id}`)).status, 404);
});

// What a page that opens now would find: the paths in the browser's store.
const storedPaths = () => new Promise((res, rej) => {
  const open = indexedDB.open('pokecal-tracker.sessions');
  open.onerror = () => rej(open.error);
  open.onsuccess = () => { const keys = open.result.transaction('files').objectStore('files').getAllKeys(); keys.onsuccess = () => { open.result.close(); res(keys.result); }; };
});

test('an import after the browser closed the store under the page is kept all the same, turn log or OCR file', async (t) => {
  // The site's connection is the one it writes on: a browser that clears a site's data closes it in the same way.
  const { transaction } = IDBDatabase.prototype;
  let used = null; // the connection last written on, which only the site does here
  IDBDatabase.prototype.transaction = function (...args) { if (args[1] === 'readwrite') used = this; return transaction.apply(this, args); };
  t.after(() => { IDBDatabase.prototype.transaction = transaction; });
  const before = await asWeb('POST', '/api/import/file?name=before-closing.jsonl', fixture('live-2', 'turn-log.jsonl'));
  for (const file of ['turn-log.jsonl', 'ocr.jsonl']) {
    used.close();
    const made = await asWeb('POST', `/api/import/file?name=after-closing-${file}`, fixture('live-2', file));
    assert.equal(made.status, 201, made.json.error);
    assert.ok((await storedPaths()).includes(`/sessions/${made.json.id}/turn-log.jsonl`));
  }
  // The store can be a new, empty one by then: a battle that is changed goes into it whole.
  const site = used;
  const db = await new Promise((res) => { const r = indexedDB.open('pokecal-tracker.sessions'); r.onsuccess = () => res(r.result); });
  await new Promise((res) => { const tx = db.transaction('files', 'readwrite'); tx.objectStore('files').clear(); tx.oncomplete = res; });
  db.close(); site.close();
  assert.equal((await asWeb('POST', `/api/logs/${before.json.id}/name`, Buffer.from('{"name":"Named after"}'))).status, 200);
  assert.deepEqual((await storedPaths()).sort(), ['session.json', 'turn-log.jsonl'].map((f) => `/sessions/${before.json.id}/${f}`));
});

test('an import too large for the store says so and is taken back, so a smaller one after it is kept', async (t) => {
  const { put } = IDBObjectStore.prototype;
  t.after(() => { IDBObjectStore.prototype.put = put; });
  const refuse = (name, over) => { IDBObjectStore.prototype.put = function (value, key) { if (value.length > over) throw new DOMException('', name); return put.call(this, value, key); }; };
  const list = async () => (await asWeb('GET', '/api/logs')).json.map((s) => s.id);
  const had = await list();
  refuse('QuotaExceededError', 100000);
  const large = await asWeb('POST', '/api/import/file?name=too-large.jsonl', fixture('live-2'));
  assert.equal(large.status, 500);
  assert.equal(large.json.error, STORE_FULL_TEXT);
  assert.deepEqual(await list(), had, 'nothing of it is left');
  const small = await asWeb('POST', '/api/import/file?name=small.jsonl', fixture('live-2', 'turn-log.jsonl'));
  assert.equal(small.status, 201, small.json.error);
  // Any other refusal goes by the browser's own name for it, not as a full store.
  refuse('DataError', 0);
  const other = await asWeb('POST', '/api/import/file?name=other.jsonl', fixture('live-2', 'turn-log.jsonl'));
  assert.equal(other.json.error, notKeptText('DataError'));
  assert.ok((await asWeb('GET', '/api/web/said')).json.some((line) => line.startsWith('store: DataError')), 'and is kept for a report');
});

test('the Chinese names and the screens come from the same catalogs and profiles as the app\'s', async () => {
  const names = await both('GET', '/api/names');
  assert.equal(names.json.pokemon.Pikachu, '皮卡丘');
  await both('GET', '/api/profiles');
  assert.ok((await both('GET', '/api/pokemon-names')).json.includes('Pikachu'));
});

test('the site offers a shared window as its only capture, and says where videos and links are read', async () => {
  assert.deepEqual((await asWeb('GET', '/api/captures')).json, []);
  for (const url of ['/api/import/video', '/api/import/youtube', '/api/import/video-upload?name=a.mp4']) {
    const refused = await asWeb('POST', url, Buffer.from('{"path":"/a.mp4","url":"https://youtu.be/dQw4w9WgXcQ"}'));
    assert.equal(refused.status, 400);
    assert.match(refused.json.error, /desktop app/);
  }
});

test('what the website says of its own has a Chinese text too', () => {
  for (const text of Object.values(TEXTS)) assert.ok(Object.hasOwn(MESSAGES, text), text);
  setLocale('zh-TW');
  try { for (const text of [NOT_HERE_TEXT, COULD_NOT_START_TEXT, STORE_FULL_TEXT, notKeptText('UnknownError'), storeClosedText('SecurityError'), ASKING_TEXT, NOTHING_PICKED_TEXT]) assert.match(told(text), /^[一-鿿]/, text); } finally { setLocale('en'); }
});

test('the build does not empty a folder that is not a built site', async () => {
  const other = join(dir, 'other');
  mkdirSync(other); writeFileSync(join(other, 'notes.txt'), 'mine');
  await assert.rejects(buildSite(other, { model: false, log: () => {} }), /not a built site/);
  assert.equal(readFileSync(join(other, 'notes.txt'), 'utf8'), 'mine');
});

test('during a capture whose screen was read, one look for the game a minute is answered', () => {
  const looks = createLooks(60000), q = (log, first) => new URLSearchParams({ ...(log ? { log } : {}), first });
  assert.equal(looks.skip(q(null, 'ipad-zh'), 0), false, 'before the capture every look is answered');
  assert.equal(looks.skip(q('a', 'ipad-zh'), 0), false);
  looks.answered(q('a', 'ipad-zh'), null, 0);
  assert.equal(looks.skip(q('a', 'ipad-zh'), 5000), false, 'nothing was read yet: the game is still looked for');
  looks.answered(q('a', 'ipad-zh'), { profile: 'ipad-zh', menu: true }, 5000);
  assert.equal(looks.skip(q('a', 'ipad-zh'), 6000), false, 'a team menu is not the battle being read');
  looks.answered(q('a', 'ipad-zh'), { profile: 'ipad-zh' }, 10000);
  assert.equal(looks.skip(q('a', 'ipad-zh'), 15000), true);
  assert.equal(looks.skip(q('a', 'player-zh'), 15000), false, 'the capture reads another screen than the one found');
  assert.equal(looks.skip(q('b', 'ipad-zh'), 15000), false, 'another capture');
  assert.equal(looks.skip(q('a', 'ipad-zh'), 70000), false, 'a minute later it looks again');
  looks.answered(q('a', 'ipad-zh'), null, 70000);
  assert.equal(looks.skip(q('a', 'ipad-zh'), 75000), true, 'an animation that reads nothing does not bring the looks back');
});

test('Cloudflare is told to publish the folder the build writes', () => {
  const config = JSON.parse(readFileSync(join(root, 'wrangler.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, ''));
  const script = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts['build:site'];
  assert.equal(script, 'node web/build.mjs', 'which writes site/ when no folder is named');
  assert.equal(config.build.command, 'npm run build:site', 'the folder is built before it is published');
  assert.equal(join(root, config.assets.directory), join(root, 'site'));
  assert.equal(config.main, undefined, 'files only: no script runs on Cloudflare');
});

test('a battle is saved as a file that opens again as the same battle, corrections included, under the name it was given', async () => {
  const made = await both('POST', '/api/import/file?name=to-save.jsonl', fixture('live-2'));
  const id = made.json.id, { json: log } = await asWeb('GET', `/api/logs/${id}`);
  const at = log.events.findIndex((e) => e.type === 'move');
  await both('POST', `/api/logs/${id}/edit`, Buffer.from(JSON.stringify({ rev: log.rev, op: 'update', index: at, fields: { move: 'Protect' } })));
  await both('POST', `/api/logs/${id}/name`, Buffer.from('{"name":"Semi: A/B?"}'));
  const saved = await both('GET', `/api/logs/${id}/file`);
  assert.equal(saved.status, 200);
  assert.equal(saved.json.name, 'Semi- A-B-.jsonl', 'a name a computer can keep');
  const again = await both('POST', `/api/import/file?name=${encodeURIComponent(saved.json.name)}`, Buffer.from(saved.json.text));
  assert.equal(again.status, 201);
  const reopened = (await asWeb('GET', `/api/logs/${again.json.id}`)).json, kept = (await asWeb('GET', `/api/logs/${id}`)).json;
  assert.deepEqual(reopened.events, kept.events);
  assert.equal(reopened.events[at].move, 'Protect');
  const twice = await both('GET', `/api/logs/${again.json.id}/file`);
  assert.equal(twice.json.text, saved.json.text, 'what was read comes along, and is there again in the next save');
  const read = fixture('live-2').toString('utf8').replaceAll('\r\n', '\n').trimEnd();
  assert.ok(saved.json.text.endsWith(`${read.slice(read.indexOf('\n'))}\n`), 'as the reader wrote it');
  assert.ok(read.includes('QuickTime Player') && !saved.json.text.includes('QuickTime Player'), 'without the name of the window it was read from');
  assert.equal((await both('GET', '/api/logs/nothing-here/file')).status, 404);
});
