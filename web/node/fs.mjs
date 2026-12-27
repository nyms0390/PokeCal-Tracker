// The files the tracker's code reads and writes, in a browser: a table in memory with the calls of node:fs it uses.
// `mount(folder)` ties a folder to the browser's own store (IndexedDB): its files are there on the next visit, and
// another tab or worker with the same folder sees every change. `flush()` waits until all is kept.
import { Buffer } from 'buffer';
import { T, Events } from './shared.mjs';

// files: path -> { data: Buffer, at: ms }; mounts: [{ folder, dirty: Set of paths, busy, timer, db, channel }]
const { files, folders, mounts, open } = T;
// The page's own timers: a script that runs in this thread has timers of its own, which end with it (child_process.mjs).
const { setTimeout, clearTimeout } = globalThis;
const STORE = 'files';
// A file that grows all the time (a capture's readings) is not written out whole at each line: a larger one waits longer.
const SAVE_MS = 500, SAVE_MS_PER_MB = 2000;

// A file of the site (<base>app/x, which url.mjs makes of the path /app/x) goes by its path.
function pathOf(p) {
  let s = String(p);
  if (T.base && s.startsWith(T.base)) s = `/${decodeURIComponent(s.slice(T.base.length))}`;
  else if (p instanceof URL || s.startsWith('file:')) s = decodeURIComponent(new URL(p).pathname);
  return s.replace(/\/+/g, '/').replace(/(.)\/$/, '$1');
}
const parent = (p) => p.slice(0, p.lastIndexOf('/')) || '/';
const fail = (code, path) => Object.assign(new Error(`${code}: no such file or directory, '${path}'`), { code });
const bufferOf = (d, enc) => (typeof d === 'string' ? Buffer.from(d, enc ?? 'utf8') : Buffer.from(d.buffer ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength).slice() : d));
const entry = (p) => { const f = files.get(p); if (!f) throw fail('ENOENT', p); return f; };
function changed(p) {
  const m = mounts.find((x) => p.startsWith(`${x.folder}/`));
  if (!m) return;
  m.dirty.add(p);
  m.timer ??= setTimeout(() => save(m).catch((e) => console.error(e)), SAVE_MS + SAVE_MS_PER_MB * ((files.get(p)?.data.length ?? 0) / 2 ** 20));
}
function put(p, data) {
  if (!folders.has(parent(p))) throw fail('ENOENT', p);
  files.set(p, { data, at: Date.now() });
  changed(p);
}
function take(p) { if (files.delete(p)) changed(p); }

// ---------- node:fs ----------
export const existsSync = (path) => { const p = pathOf(path); return files.has(p) || folders.has(p); };
export function readFileSync(path, options) {
  const { data } = entry(pathOf(path)), enc = typeof options === 'string' ? options : options?.encoding;
  return enc ? data.toString(enc) : Buffer.from(data);
}
export const writeFileSync = (path, data, enc) => put(pathOf(path), bufferOf(data, typeof enc === 'string' ? enc : undefined));
export function appendFileSync(path, data) { const p = pathOf(path), more = bufferOf(data), had = files.get(p); put(p, had ? Buffer.concat([had.data, more]) : more); }
export function copyFileSync(from, to) { put(pathOf(to), entry(pathOf(from)).data); }
export function renameSync(from, to) { const a = pathOf(from), { data } = entry(a); put(pathOf(to), data); take(a); }
export function mkdirSync(path, { recursive = false } = {}) {
  const p = pathOf(path);
  if (!recursive && folders.has(p)) throw Object.assign(new Error(`EEXIST: file already exists, mkdir '${p}'`), { code: 'EEXIST' });
  if (!folders.has(parent(p))) { if (!recursive) throw fail('ENOENT', p); mkdirSync(parent(p), { recursive }); }
  folders.add(p);
}
export function rmSync(path, { force = false } = {}) {
  const p = pathOf(path);
  if (!force && !existsSync(p)) throw fail('ENOENT', p);
  take(p);
  for (const f of [...files.keys()]) if (f.startsWith(`${p}/`)) take(f);
  for (const d of [...folders]) if (d === p || d.startsWith(`${p}/`)) folders.delete(d);
}
export function statSync(path) {
  const p = pathOf(path), f = files.get(p), dir = folders.has(p);
  if (!f && !dir) throw fail('ENOENT', p);
  return { size: f?.data.length ?? 0, mtimeMs: f?.at ?? 0, isFile: () => !!f, isDirectory: () => !f && dir };
}
export function readdirSync(path, { withFileTypes = false } = {}) {
  const p = pathOf(path), under = p === '/' ? '/' : `${p}/`;
  if (!folders.has(p)) throw fail('ENOENT', p);
  const inside = (set) => [...set].filter((f) => f !== p && f.startsWith(under) && !f.slice(under.length).includes('/')).map((f) => f.slice(under.length));
  const found = [...inside(files.keys()).map((name) => ({ name, dir: false })), ...inside(folders).map((name) => ({ name, dir: true }))].sort((a, b) => (a.name < b.name ? -1 : 1));
  return withFileTypes ? found.map(({ name, dir }) => ({ name, isFile: () => !dir, isDirectory: () => dir })) : found.map((f) => f.name);
}
export function openSync(path) { const fd = open.size ? Math.max(...open.keys()) + 1 : 3; open.set(fd, entry(pathOf(path)).data); return fd; }
export function readSync(fd, buf, offset, length, position) { return open.get(fd).copy(buf, offset, position ?? 0, (position ?? 0) + length); }
export const closeSync = (fd) => { open.delete(fd); };
// A file that is added to, chunk by chunk.
export function createWriteStream(path) {
  writeFileSync(path, '');
  const s = Object.assign(new Events(), {
    writableFinished: false,
    write(chunk) { appendFileSync(path, chunk); return true; },
    end(done) { if (!s.writableFinished) { s.writableFinished = true; s.emit('finish'); } if (typeof done === 'function') done(); },
  });
  return s;
}

// ---------- the browser's store ----------
const asked = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
function openStore(name) {
  const r = indexedDB.open(name, 1);
  r.onupgradeneeded = () => r.result.createObjectStore(STORE);
  return asked(r);
}
function load(path, data) {
  for (let d = parent(path); !folders.has(d); d = parent(d)) folders.add(d);
  files.set(path, { data: Buffer.from(data.buffer, data.byteOffset, data.byteLength), at: Date.now() });
}
function forget(path) {
  files.delete(path);
  // Folders are not kept by themselves: one is there while it holds a file.
  for (let d = parent(path); d !== '/' && !mounts.some((m) => m.folder === d) && ![...files.keys()].some((f) => f.startsWith(`${d}/`)); d = parent(d)) folders.delete(d);
}
export async function mount(folder) {
  const name = `pokecal-tracker${folder.replaceAll('/', '.')}`;
  mkdirSync(folder, { recursive: true });
  const m = { folder, name, dirty: new Set(), timer: null, busy: null, db: await openStore(name), channel: new BroadcastChannel(name) };
  // Listening starts before the store is read, so a change made meanwhile is not missed.
  const early = [];
  const hear = ({ data: changes }) => { for (const [path, data] of changes) { if (m.dirty.has(path)) continue; if (data) load(path, data); else forget(path); } };
  m.channel.onmessage = (e) => early.push(e);
  const all = m.db.transaction(STORE).objectStore(STORE);
  const [paths, contents] = await Promise.all([asked(all.getAllKeys()), asked(all.getAll())]);
  paths.forEach((path, i) => load(path, contents[i]));
  early.forEach(hear);
  m.channel.onmessage = hear;
  mounts.push(m);
}
// One go at writing `changes` ([path, data or null for a deleted file]); each kept file's data becomes the copy written.
const writeOnce = (db, changes) => new Promise((res, rej) => {
  const tx = db.transaction(STORE, 'readwrite'), store = tx.objectStore(STORE);
  // Exactly the file's bytes: a Buffer can be a view of a larger one, which would be kept whole.
  for (const change of changes) { if (change[1]) { change[1] = Uint8Array.from(change[1]); store.put(change[1], change[0]); } else store.delete(change[0]); }
  tx.oncomplete = res;
  tx.onabort = tx.onerror = (e) => rej(tx.error ?? e.target?.error ?? new Error('The write was given up'));
});
// A browser can close the store under an open page (the site's data was cleared, its storage was restarted), and every
// write after that fails until the store is opened again. So a write that failed for any reason but a full store is
// tried once more on a new connection. The store may be a new, empty one then: the files that lie in the same folder as
// a changed one go with it, or a battle would come back without its turn log.
async function write(m, changes) {
  try { await writeOnce(m.db, changes); } catch (e) {
    if (e?.name === 'QuotaExceededError') throw e;
    m.db.close();
    m.db = await openStore(m.name);
    const has = new Set(changes.map(([path]) => path)), touched = new Set(changes.filter(([, data]) => data).map(([path]) => parent(path)));
    for (const [path, { data }] of files) if (touched.has(parent(path)) && path.startsWith(`${m.folder}/`) && !has.has(path)) changes.push([path, data]);
    await writeOnce(m.db, changes);
  }
}
async function save(m) {
  clearTimeout(m.timer); m.timer = null;
  while (m.busy) await m.busy;
  if (!m.dirty.size) return;
  const changes = [...m.dirty].map((path) => [path, files.get(path)?.data ?? null]);
  m.dirty.clear();
  m.busy = write(m, changes);
  try { await m.busy; } catch (e) {
    for (const [path] of changes) m.dirty.add(path); // tried again with the next change
    throw e;
  } finally { m.busy = null; }
  m.channel.postMessage(changes);
}
export const flush = () => Promise.all(mounts.map(save));
// Lets go of the browser's store (a test's process could not end otherwise).
export async function unmount() {
  await flush();
  for (const m of mounts.splice(0)) {
    clearTimeout(m.timer); m.channel.close(); m.db.close();
    for (const f of [...files.keys()]) if (f.startsWith(`${m.folder}/`)) files.delete(f);
    for (const d of [...folders]) if (d.startsWith(`${m.folder}/`)) folders.delete(d);
  }
}
