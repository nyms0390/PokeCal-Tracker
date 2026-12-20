#!/usr/bin/env node
// The tracker's local app: two pages (Import, Replay) served on this machine only. docs/ui.md has the design.
//   node ui/server.mjs [--port 4173] [--sessions <dir>] [--max-upload-gb 8] [--no-open]      (npm start)
// The server holds no tracker logic. Import runs the same scripts the command line does (parse.mjs for a
// saved OCR file, run-track.mjs for a video) and keeps each result as a folder in the sessions directory:
//   <sessions>/<id>/{session.json, turn-log.jsonl, ocr.jsonl?, …}
// No dependencies beyond Node's built-in modules.
import { createServer as httpServer } from 'node:http';
import { spawn, spawnSync, execFile } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, openSync, readSync, closeSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { homedir } from 'node:os';
import { splitGames, baseOf } from './replay-model.mjs';
import { POKECAL_DIR } from '../pokecal.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const root = resolve(here, '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8' };
const STATIC = { '/': 'public/index.html', '/index.html': 'public/index.html', '/replay.html': 'public/replay.html', '/app.css': 'public/app.css', '/import.js': 'public/import.js', '/replay.js': 'public/replay.js', '/shared.js': 'public/shared.js', '/replay-model.mjs': 'replay-model.mjs' };
const MAX_BODY = 256 * 1024 * 1024; // a turn log or an OCR file, held in memory
const STDERR_TAIL = 2000; // characters of a child's stderr kept for its error message
const MAX_UPLOAD = 8 * 1024 ** 3; // a dropped video, copied to disk; --max-upload-gb changes it
const STOP_GRACE_MS = 3000; // how long a reader gets to end by itself before it is killed
const gb = (bytes) => `${+(bytes / 1024 ** 3).toFixed(2)} GB`;

const decodeId = (raw) => { try { return decodeURIComponent(raw); } catch { throw new HttpError(404, 'No such turn log.'); } };

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }

// Species -> { types, spriteId } for the Replay page, from the pinned PokéCal catalog (same sprite ids PokéCal uses).
let catalog;
async function pokemonInfo(names) {
  // One load, shared by requests that arrive while it is still running.
  catalog ??= (async () => {
    const { pokemonSpriteId } = await import(pathToFileURL(join(POKECAL_DIR, 'src/data/pokemon.js')));
    const json = JSON.parse(readFileSync(join(POKECAL_DIR, 'public/mcp-catalogs/pokemon.json'), 'utf8'));
    const list = Array.isArray(json) ? json : Object.values(json)[0];
    return new Map(list.map((p) => [p.name, { types: p.types ?? [], spriteId: pokemonSpriteId(p) }]));
  })().catch((e) => { catalog = undefined; throw e; }); // a failed load is tried again by the next request
  const map = await catalog;
  const out = {};
  for (const n of names) { const hit = map.get(n) ?? map.get(baseOf(n)); if (hit) out[n] = hit; }
  return out;
}

// Blank lines are skipped; an error names the line as the file numbers it.
const parseLines = (text) => text.split('\n').flatMap((l, i) => {
  if (!l.trim()) return [];
  let row;
  try { row = JSON.parse(l); } catch { throw new HttpError(400, `Line ${i + 1} is not JSON, so this is not a turn log or an OCR file.`); }
  if (!row || typeof row !== 'object' || Array.isArray(row)) throw new HttpError(400, `Line ${i + 1} is not a JSON object, so this is not a turn log or an OCR file.`);
  return [row];
});

function summarize(events) {
  const games = splitGames(events).filter((g) => g.events.length); // the same games the Replay page offers
  return games.map((g) => {
    const end = g.events.findLast((e) => e.type === 'end');
    return { turns: g.events.filter((e) => e.type === 'turn').length, partial: !!g.match?.partial, winner: end?.winner ?? null, forfeit: !!end?.forfeit, draw: !!end?.draw, ended: !!end };
  });
}

// The line of the reader's stderr that says what went wrong: its own "track: …" message or the thrown Error,
// not the stack frames and the Node version that follow it.
function readerError(stderr) {
  const lines = stderr.split('\n').map((l) => l.trim()).filter(Boolean);
  const hit = lines.findLast((l) => /^(track|live):/.test(l)) ?? lines.find((l) => /^(\w+)?Error:/.test(l));
  return hit ? hit.replace(/^(\w+)?Error:\s*/, '').replace(/^(track|live):\s*/, '') : null;
}

// Stops a child process together with everything it started, and resolves once it has ended. A process that
// has not ended `graceMs` after the polite signal is killed, so the caller can delete its files afterwards.
export function stopProcess(child, { graceMs = STOP_GRACE_MS } = {}) {
  if (child.exitCode != null || child.signalCode != null) return Promise.resolve();
  const ended = new Promise((res) => { child.once('close', res); });
  // A detached child leads its own process group (run-track.mjs -> track.mjs -> ffmpeg): signal the group.
  const signal = (name) => { try { process.kill(-child.pid, name); } catch { child.kill(name); } };
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
  else signal('SIGTERM');
  const kill = setTimeout(() => { if (process.platform === 'win32') child.kill(); else signal('SIGKILL'); }, graceMs);
  return ended.then(() => clearTimeout(kill));
}

export function createApp({ sessionsDir, maxUploadBytes = MAX_UPLOAD }) {
  mkdirSync(sessionsDir, { recursive: true });
  // Work in progress only: session id -> { state: 'copying' | 'parsing' | 'running', child?, req?, duration? }.
  // A finished job is dropped; what it left (turn-log.jsonl, or the error in session.json) says how it ended.
  const jobs = new Map();
  const summaries = new Map(); // session id -> { stamp, games }: a turn log is summarized again only when its file changes
  const dirOf = (id) => {
    if (!/^[a-z0-9][a-z0-9-]{0,80}$/.test(id)) throw new HttpError(404, 'No such turn log.');
    return join(sessionsDir, id);
  };
  const meta = (id) => JSON.parse(readFileSync(join(dirOf(id), 'session.json'), 'utf8'));
  const newSession = (title, source) => {
    const slug = title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'log';
    let id = slug;
    for (let n = 2; existsSync(join(sessionsDir, id)); n++) id = `${slug}-${n}`;
    mkdirSync(join(sessionsDir, id));
    const m = { id, title, source, created: new Date().toISOString() };
    writeFileSync(join(sessionsDir, id, 'session.json'), JSON.stringify(m, null, 1));
    return m;
  };
  const readLog = (id) => parseLines(readFileSync(join(dirOf(id), 'turn-log.jsonl'), 'utf8'));

  // Seconds of video read so far: the `t` of the last complete line the reader has written.
  function lastOcrTime(id) {
    const file = join(dirOf(id), 'ocr.jsonl');
    if (!existsSync(file)) return 0;
    const size = statSync(file).size, len = Math.min(size, 65536), buf = Buffer.alloc(len);
    const fd = openSync(file, 'r');
    try { readSync(fd, buf, 0, len, size - len); } finally { closeSync(fd); }
    const lines = buf.toString('utf8').split('\n').filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) { try { const t = JSON.parse(lines[i]).t; if (typeof t === 'number') return t; } catch { /* a line still being written */ } }
    return 0;
  }

  function status(id) {
    const job = jobs.get(id);
    const m = meta(id);
    const ready = existsSync(join(dirOf(id), 'turn-log.jsonl'));
    const state = job && job.state !== 'cancelled' ? job.state : ready ? 'done' : 'failed';
    // No job and no turn log: the reader failed, or the app was stopped before this one finished.
    const base = { ...m, state, message: state === 'failed' ? m.error ?? 'Stopped before it finished.' : null };
    if (state === 'running') return { ...base, read: lastOcrTime(id), duration: job.duration ?? null };
    if (state === 'done') return { ...base, games: games(id) };
    return base;
  }

  function games(id) {
    const { mtimeMs, size } = statSync(join(dirOf(id), 'turn-log.jsonl'));
    const stamp = `${mtimeMs}:${size}`;
    if (summaries.get(id)?.stamp !== stamp) summaries.set(id, { stamp, games: summarize(readLog(id)) });
    return summaries.get(id).games;
  }

  function list() {
    return readdirSync(sessionsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(join(sessionsDir, d.name, 'session.json')))
      .map((d) => { try { return status(d.name); } catch (e) { return { id: d.name, title: d.name, state: 'failed', message: e.message }; } })
      .sort((a, b) => String(b.created).localeCompare(String(a.created)));
  }

  // Runs parse.mjs without holding up the server; rejects with the parser's own reason.
  function runParser(id, ocrFile, logFile) {
    const child = spawn(process.execPath, [join(root, 'parse.mjs'), ocrFile, logFile], { stdio: ['ignore', 'ignore', 'pipe'], detached: process.platform !== 'win32' });
    const job = { child, state: 'parsing' };
    jobs.set(id, job);
    let tail = '';
    child.stderr.on('data', (d) => { tail = (tail + d).slice(-STDERR_TAIL); });
    return new Promise((res, rej) => {
      child.on('error', rej);
      child.on('close', (code) => {
        if (job.state === 'cancelled') rej(new HttpError(400, 'Cancelled.'));
        else if (code === 0) res();
        else rej(new HttpError(400, `The parser could not read this OCR file: ${readerError(tail) ?? `it stopped with code ${code}.`}`));
      });
    }).finally(() => { if (jobs.get(id) === job) jobs.delete(id); });
  }

  async function importFile(name, text) {
    const rows = parseLines(text);
    if (!rows.length) throw new HttpError(400, 'The file is empty.');
    const isOcr = rows.some((r) => r.regions) || (rows[0].profile && !rows[0].type);
    const isLog = rows.every((r) => typeof r.type === 'string');
    if (!isOcr && !isLog) throw new HttpError(400, 'This is neither a turn log nor an OCR file: its lines have no "type" and no "regions".');
    // "turn-log.jsonl" and "ocr.jsonl" say nothing: prefer the video the log names.
    const stem = basename(name, extname(name));
    const video = rows.find((r) => r.type === 'match' && typeof r.video === 'string' && r.video && !r.video.startsWith('live:'))?.video;
    const title = /^(turn-log|ocr)$/i.test(stem) && video ? basename(video, extname(video)) : stem || 'Turn log';
    const m = newSession(title, { kind: isOcr ? 'ocr' : 'turn-log', name });
    const dir = dirOf(m.id);
    try {
      if (isOcr) {
        writeFileSync(join(dir, 'ocr.jsonl'), text);
        await runParser(m.id, join(dir, 'ocr.jsonl'), join(dir, 'turn-log.jsonl'));
      } else {
        if (!rows.some((r) => r.type === 'turn' || r.type === 'match')) throw new HttpError(400, 'This file has no "match" or "turn" lines, so there is nothing to replay.');
        writeFileSync(join(dir, 'turn-log.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
      }
    } catch (e) {
      rmSync(dir, { recursive: true, force: true });
      throw e instanceof HttpError ? e : new HttpError(400, `The parser could not read this OCR file: ${e.message}`);
    }
    return status(m.id);
  }

  // Reads a video into session `m` with the same script the command line uses (run-track.mjs).
  function startReading(m, file) {
    const dir = dirOf(m.id);
    const child = spawn(process.execPath, [join(root, 'run-track.mjs'), file, dir], { stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    const job = { child, state: 'running', duration: null };
    jobs.set(m.id, job);
    execFile('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], (err, out) => { if (!err && +out > 0) job.duration = +out; });
    let tail = '';
    child.stderr.on('data', (d) => { tail = (tail + d).slice(-STDERR_TAIL); });
    child.stdout.resume();
    // Ends the job once: a cancelled one is being removed, a failed one keeps its reason in session.json.
    const finish = (error) => {
      if (jobs.get(m.id) !== job) return;
      jobs.delete(m.id);
      if (error && job.state !== 'cancelled' && existsSync(dir)) writeFileSync(join(dir, 'session.json'), JSON.stringify({ ...m, error }, null, 1));
    };
    child.on('error', (e) => finish(e.message));
    child.on('close', (code) => finish(code === 0 && existsSync(join(dir, 'turn-log.jsonl')) ? null : readerError(tail) ?? `The reader stopped with code ${code}.`));
    return status(m.id);
  }

  function importVideo(path) {
    const file = resolve(String(path ?? '').replace(/^~(?=$|[\\/])/, homedir()));
    if (!path || !existsSync(file) || !statSync(file).isFile()) throw new HttpError(400, `No file at ${file}.`);
    return startReading(newSession(basename(file, extname(file)), { kind: 'video', name: basename(file), path: file }), file);
  }

  // A video dropped on the page: the browser can't tell the server where the file is, so it sends the bytes
  // and the copy is kept in the session folder (out of git, like every session).
  async function importVideoUpload(name, req) {
    const tooLarge = () => new HttpError(413, `This video is larger than the limit for a dropped file (${gb(maxUploadBytes)}). Paste its path instead: a video read by path is not copied.`);
    if (Number(req.headers['content-length']) > maxUploadBytes) throw tooLarge();
    const clean = basename(String(name)).replace(/[^\w.\- ()]/g, '_') || 'video';
    const m = newSession(basename(clean, extname(clean)), { kind: 'video', name: clean, uploaded: true });
    const file = join(dirOf(m.id), `source${extname(clean).toLowerCase() || '.mp4'}`);
    const job = { state: 'copying', req };
    jobs.set(m.id, job);
    let copied = 0;
    const limit = new Transform({ transform(chunk, _enc, next) { copied += chunk.length; next(copied > maxUploadBytes ? tooLarge() : null, chunk); } });
    try {
      await pipeline(req, limit, createWriteStream(file));
      if (job.state !== 'copying') throw new HttpError(400, 'Cancelled.');
      if (!statSync(file).size) throw new HttpError(400, 'The file is empty.');
    } catch (e) {
      jobs.delete(m.id);
      rmSync(dirOf(m.id), { recursive: true, force: true });
      throw e instanceof HttpError ? e : new HttpError(400, job.state === 'copying' ? `The upload stopped: ${e.message}` : 'Cancelled.');
    }
    return startReading(m, file);
  }

  // Stops a job and waits until it has ended, so nothing keeps reading the video or writing in the session folder.
  function stopJob(job) {
    const was = job.state;
    job.state = 'cancelled';
    if (was === 'copying') { job.req.destroy(); return Promise.resolve(); }
    return was === 'cancelled' ? Promise.resolve() : stopProcess(job.child);
  }

  async function remove(id) {
    const dir = dirOf(id);
    if (!existsSync(join(dir, 'session.json'))) throw new HttpError(404, 'No such turn log.');
    const job = jobs.get(id);
    if (job) await stopJob(job);
    jobs.delete(id);
    summaries.delete(id);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }

  const body = (req) => new Promise((res, rej) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY) { rej(new HttpError(413, 'The file is too large.')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => res(Buffer.concat(chunks).toString('utf8')));
    req.on('error', rej);
  });

  async function route(req, url) {
    const p = url.pathname;
    if (req.method === 'GET' && STATIC[p]) return { file: join(here, STATIC[p]) };
    if (req.method === 'GET' && p === '/api/logs') return { json: list() };
    if (req.method === 'GET' && p === '/api/limits') return { json: { maxUploadBytes } };
    const one = p.match(/^\/api\/logs\/([^/]+)$/);
    if (one && req.method === 'GET') {
      const id = decodeId(one[1]);
      if (!existsSync(join(dirOf(id), 'session.json'))) throw new HttpError(404, 'No such turn log.');
      const s = status(id);
      if (s.state !== 'done') return { json: s };
      const events = readLog(id);
      const names = new Set();
      for (const e of events) {
        for (const k of ['species', 'in', 'out', 'form']) if (typeof e[k] === 'string') names.add(e[k]);
        if (e.type === 'turn') for (const side of Object.values(e.active ?? {})) for (const m of Object.values(side ?? {})) if (m?.species) names.add(m.species);
      }
      return { json: { ...s, events, pokemon: await pokemonInfo(names) } };
    }
    if (one && req.method === 'DELETE') { await remove(decodeId(one[1])); return { json: { ok: true } }; }
    if (req.method === 'POST' && p === '/api/import/file') return { json: await importFile(url.searchParams.get('name') ?? 'turn-log.jsonl', await body(req)), status: 201 };
    if (req.method === 'POST' && p === '/api/import/video') {
      let data; try { data = JSON.parse(await body(req)); } catch { data = null; }
      if (typeof data?.path !== 'string') throw new HttpError(400, 'Expected JSON with a "path".');
      return { json: importVideo(data.path), status: 201 };
    }
    if (req.method === 'POST' && p === '/api/import/video-upload') return { json: await importVideoUpload(url.searchParams.get('name') ?? 'video.mp4', req), status: 201 };
    throw new HttpError(404, 'Not found.');
  }

  const server = httpServer(async (req, res) => {
    const send = (status, type, data) => { res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); res.end(data); };
    try {
      // Local use only: refuse requests that reach this port under another host name (DNS rebinding) and
      // writes that another site's page tries to make.
      const host = String(req.headers.host ?? '').replace(/:\d+$/, '');
      if (!['127.0.0.1', 'localhost', '[::1]'].includes(host)) throw new HttpError(403, 'This app only answers on this machine.');
      const origin = req.headers.origin;
      if (req.method !== 'GET' && origin && (!URL.canParse(origin) || new URL(origin).host !== req.headers.host)) throw new HttpError(403, 'Cross-site request refused.');
      const out = await route(req, new URL(req.url, 'http://127.0.0.1'));
      if (out.file) send(200, MIME[extname(out.file)] ?? 'application/octet-stream', readFileSync(out.file));
      else send(out.status ?? 200, 'application/json; charset=utf-8', JSON.stringify(out.json));
    } catch (e) {
      const status = e.status ?? 500;
      if (status === 500) console.error(e);
      send(status, 'application/json; charset=utf-8', JSON.stringify({ error: e.status ? e.message : 'Something went wrong in the tracker app; the terminal has the details.' }));
    }
  });
  server.stopJobs = () => Promise.all([...jobs.values()].map(stopJob));
  server.on('close', () => { server.stopJobs(); });
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
  const sessionsDir = resolve(opt('--sessions', join(root, 'sessions')));
  const maxGb = Number(opt('--max-upload-gb', MAX_UPLOAD / 1024 ** 3));
  if (!(maxGb > 0)) { console.error('--max-upload-gb needs a number above 0.'); process.exit(1); }
  const server = createApp({ sessionsDir, maxUploadBytes: maxGb * 1024 ** 3 });
  server.listen(Number(opt('--port', 4173)), '127.0.0.1', () => {
    const url = `http://127.0.0.1:${server.address().port}/`;
    // Reading jobs run in their own process group, so Ctrl-C has to stop them by hand.
    for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => { server.stopJobs().then(() => process.exit(0)); });
    console.log(`PokéCal Tracker: ${url}\nTurn logs are kept in ${sessionsDir}\nCtrl-C stops it.`);
    if (!args.includes('--no-open')) {
      const [cmd, a] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
      spawn(cmd, a, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
    }
  });
}
