// The local app's server (ui/server.mjs), driven over HTTP on a free port with the saved fixtures.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { createApp, stopProcess } from '../ui/server.mjs';

const fixture = (name, file) => readFileSync(new URL(`../fixtures/${name}/${file}`, import.meta.url), 'utf8');
const events = (text) => text.trim().split('\n').map((l) => { const e = JSON.parse(l); delete e.video; return e; });
let server, base, sessionsDir;

before(async () => {
  sessionsDir = mkdtempSync(join(tmpdir(), 'pokecal-ui-'));
  server = createApp({ sessionsDir });
  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await new Promise((res) => server.close(res));
  rmSync(sessionsDir, { recursive: true, force: true });
});

const post = (path, body, headers = {}) => fetch(base + path, { method: 'POST', body, headers });
// fetch won't send a forged Host header, so these go through node:http.
const raw = (method, path, headers) => new Promise((res, rej) => {
  const req = request(base + path, { method, headers }, (r) => { let d = ''; r.on('data', (c) => { d += c; }); r.on('end', () => res({ status: r.statusCode, body: d })); });
  req.on('error', rej); req.end();
});

test('importing a turn log lists it with its games and serves it for replay', async () => {
  const text = fixture('floette-window2', 'turn-log.jsonl');
  const made = await post('/api/import/file?name=gdansk.jsonl', text);
  assert.equal(made.status, 201);
  const { id, title, games } = await made.json();
  assert.equal(title, 'gdansk');
  assert.deepEqual(games.map((g) => [g.turns, g.partial, g.ended]), [[3, true, true], [7, false, true], [6, false, false]]);

  const listed = await (await fetch(`${base}/api/logs`)).json();
  assert.deepEqual(listed.map((s) => [s.id, s.state]), [[id, 'done']]);

  const one = await (await fetch(`${base}/api/logs/${id}`)).json();
  assert.deepEqual(one.events, text.trim().split('\n').map((l) => JSON.parse(l)));
  assert.deepEqual(one.pokemon.Glimmora, { types: ['Rock', 'Poison'], spriteId: 'glimmora' });
  assert.deepEqual(one.pokemon['Floette-Mega'].types, ['Fairy']);

  assert.equal((await fetch(`${base}/api/logs/${id}`, { method: 'DELETE' })).status, 200);
  assert.deepEqual(await (await fetch(`${base}/api/logs`)).json(), []);
});

test('importing a saved OCR file runs the parser and gives the same turn log as the command line', async () => {
  const made = await post('/api/import/file?name=ocr.jsonl', fixture('live-1', 'ocr.jsonl'));
  assert.equal(made.status, 201);
  const { id } = await made.json();
  const one = await (await fetch(`${base}/api/logs/${id}`)).json();
  assert.deepEqual(one.events.map((e) => { delete e.video; return e; }), events(fixture('live-1', 'turn-log.jsonl')));
  await fetch(`${base}/api/logs/${id}`, { method: 'DELETE' });
});

test('a file that is not a turn log or an OCR file is refused and leaves nothing behind', async () => {
  for (const [body, why] of [['hello\nworld\n', /not JSON/], ['{"a":1}\n', /neither a turn log nor an OCR file/], ['', /empty/], ['{"type":"note"}\n', /nothing to replay/]]) {
    const r = await post('/api/import/file?name=x.jsonl', body);
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, why);
  }
  assert.deepEqual(readdirSync(sessionsDir), []);
});

test('a video path with no file is refused', async () => {
  const r = await post('/api/import/video', JSON.stringify({ path: join(sessionsDir, 'missing.mp4') }));
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /No file at/);
  assert.deepEqual(readdirSync(sessionsDir), []);
});

test('an empty video upload is refused and leaves nothing behind', async () => {
  const r = await post('/api/import/video-upload?name=clip.mp4', '');
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /empty/);
  assert.deepEqual(readdirSync(sessionsDir), []);
});

test('a video that is still being copied is listed as copying, and an aborted copy leaves nothing behind', async () => {
  const req = request(`${base}/api/import/video-upload?name=clip.mp4`, { method: 'POST', headers: { 'content-type': 'video/mp4', 'transfer-encoding': 'chunked' } });
  req.on('error', () => {});
  req.write(Buffer.alloc(4096));
  let listed;
  for (let i = 0; i < 50 && !listed?.length; i++) { await new Promise((r) => setTimeout(r, 20)); listed = await (await fetch(`${base}/api/logs`)).json(); }
  assert.deepEqual(listed.map((s) => [s.id, s.state]), [['clip', 'copying']]);
  req.destroy();
  for (let i = 0; i < 50 && readdirSync(sessionsDir).length; i++) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(readdirSync(sessionsDir), []);
});

test('deleting a video while it is still being copied stops the copy and removes its folder', async () => {
  const req = request(`${base}/api/import/video-upload?name=clip.mp4`, { method: 'POST', headers: { 'content-type': 'video/mp4', 'transfer-encoding': 'chunked' } });
  req.on('error', () => {});
  req.write(Buffer.alloc(4096));
  let listed;
  for (let i = 0; i < 50 && !listed?.length; i++) { await new Promise((r) => setTimeout(r, 20)); listed = await (await fetch(`${base}/api/logs`)).json(); }
  assert.equal(listed[0]?.state, 'copying');
  assert.equal((await fetch(`${base}/api/logs/clip`, { method: 'DELETE' })).status, 200);
  for (let i = 0; i < 50 && readdirSync(sessionsDir).length; i++) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(readdirSync(sessionsDir), []);
  assert.deepEqual(await (await fetch(`${base}/api/logs`)).json(), []);
  req.destroy();
});

test('requests under another host name or from another site are refused', async () => {
  const host = server.address().port;
  assert.equal((await raw('GET', '/api/logs', { host: `evil.example:${host}` })).status, 403);
  assert.equal((await raw('POST', '/api/import/file', { host: `127.0.0.1:${host}`, origin: 'https://evil.example' })).status, 403);
  assert.equal((await raw('GET', '/api/logs', { host: `localhost:${host}` })).status, 200);
  assert.deepEqual(readdirSync(sessionsDir), []);
});

test('unknown turn logs give 404, and an id cannot reach a folder outside the sessions folder', async () => {
  for (const id of ['nope', 'A_B', '%E0%A4%A']) assert.equal((await fetch(`${base}/api/logs/${id}`)).status, 404, id);
  assert.equal((await fetch(`${base}/package.json`)).status, 404);
  // A real session-shaped folder beside the sessions folder: neither read nor deleted through "../".
  const victim = `${sessionsDir}-victim`;
  mkdirSync(victim);
  writeFileSync(join(victim, 'session.json'), JSON.stringify({ id: 'victim', title: 'victim' }));
  writeFileSync(join(victim, 'turn-log.jsonl'), fixture('live-1', 'turn-log.jsonl'));
  try {
    const host = `127.0.0.1:${server.address().port}`;
    const name = victim.split(/[\\/]/).at(-1);
    for (const method of ['GET', 'DELETE']) assert.equal((await raw(method, `/api/logs/..%2f${name}`, { host })).status, 404, method);
    assert.ok(existsSync(join(victim, 'session.json')));
  } finally { rmSync(victim, { recursive: true, force: true }); }
});

test('an OCR file the parser rejects is refused with the parser\'s reason', async () => {
  const r = await post('/api/import/file?name=ocr.jsonl', '{"profile":"nope"}\n{"t":1,"regions":{"msg":[]}}\n');
  assert.equal(r.status, 400);
  const { error } = await r.json();
  assert.doesNotMatch(error, /Node\.js v/);
  assert.match(error, /nope/);
  assert.deepEqual(readdirSync(sessionsDir), []);
});

test('malformed requests are refused, not answered with a server error', async () => {
  const host = `127.0.0.1:${server.address().port}`;
  assert.equal((await post('/api/import/file?name=x.jsonl', 'null\n')).status, 400);
  assert.equal((await post('/api/import/video', 'null')).status, 400);
  assert.equal((await raw('POST', '/api/import/file', { host, origin: 'null' })).status, 403);
  assert.deepEqual(readdirSync(sessionsDir), []);
});

test('a turn log with no events is listed without games', async () => {
  const made = await (await post('/api/import/file?name=only-match.jsonl', '{"type":"match","schema":1}\n')).json();
  assert.deepEqual(made.games, []);
  await fetch(`${base}/api/logs/${made.id}`, { method: 'DELETE' });
});

test('both pages and the shared model are served', async () => {
  for (const [path, type, has] of [['/', 'text/html', 'Import'], ['/replay.html', 'text/html', 'Battle'], ['/app.css', 'text/css', '--accent'], ['/replay-model.mjs', 'text/javascript', 'buildReplay'], ['/shared.js', 'text/javascript', 'export async function api'], ['/replay-text.mjs', 'text/javascript', 'export function stepText'], ['/log-edit.mjs', 'text/javascript', 'export function applyEdit'], ['/edit.js', 'text/javascript', 'export function editor'], ['/share.js', 'text/javascript', 'export function feed'], ['/game-area.js', 'text/javascript', 'export function areaEditor'], ['/battle.js', 'text/javascript', 'export async function battlePage']]) {
    const r = await fetch(base + path);
    assert.equal(r.status, 200, path);
    assert.match(r.headers.get('content-type'), new RegExp(type));
    assert.match(await r.text(), new RegExp(has));
  }
});

test('a video upload over the size limit is refused and leaves nothing behind', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-ui-cap-'));
  const small = createApp({ sessionsDir: dir, maxUploadBytes: 1024 });
  await new Promise((res) => small.listen(0, '127.0.0.1', res));
  const url = `http://127.0.0.1:${small.address().port}/api/import/video-upload?name=big.mp4`;
  try {
    // Declared too large: refused before anything is written.
    const declared = await fetch(url, { method: 'POST', body: Buffer.alloc(4096) });
    assert.equal(declared.status, 413);
    assert.match((await declared.json()).error, /larger than the limit/);
    assert.deepEqual(readdirSync(dir), []);
    // No declared length (a stream): stopped once it passes the limit, and the partial copy is removed.
    let sent = 0;
    const stream = new ReadableStream({ pull(c) { if (sent++ < 64) c.enqueue(new Uint8Array(1024)); else c.close(); } });
    const streamed = await fetch(url, { method: 'POST', body: stream, duplex: 'half' }).then((r) => r.status, () => 'dropped');
    assert.ok(streamed === 413 || streamed === 'dropped', `got ${streamed}`);
    for (let i = 0; i < 50 && readdirSync(dir).length; i++) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(readdirSync(dir), []);
    // At the limit is fine as far as size goes (it then fails as a video, which is another matter).
    const ok = await fetch(url, { method: 'POST', body: Buffer.alloc(1024) });
    assert.equal(ok.status, 201);
  } finally {
    await small.stopJobs();
    await new Promise((res) => small.close(res));
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('the app keeps answering while the parser reads an imported OCR file', async () => {
  const seen = new Set();
  let done = false;
  const importing = post('/api/import/file?name=busy.jsonl', fixture('floette-window2', 'ocr.jsonl')).then((r) => { done = true; return r; });
  while (!done) {
    for (const s of await (await fetch(`${base}/api/logs`)).json()) if (s.id === 'busy') seen.add(s.state);
    await new Promise((r) => setTimeout(r, 5));
  }
  const made = await importing;
  assert.equal(made.status, 201);
  const { id, state } = await made.json();
  assert.equal(state, 'done');
  assert.ok(seen.has('parsing'), `states seen while importing: ${[...seen]}`);
  await fetch(`${base}/api/logs/${id}`, { method: 'DELETE' });
});

test('a blank line in an imported file does not shift the line number in the error', async () => {
  const res = await post('/api/import/file?name=gap.jsonl', '{"type":"match","schema":1}\n\n\nnot json\n');
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /^Line 4 /);
  assert.deepEqual(readdirSync(sessionsDir), []);
});

test('the list follows a turn log that changes on disk', async () => {
  const made = await (await post('/api/import/file?name=grow.jsonl', fixture('live-1', 'turn-log.jsonl'))).json();
  const before = (await (await fetch(`${base}/api/logs`)).json()).find((s) => s.id === made.id).games;
  assert.deepEqual(before, made.games);
  writeFileSync(join(sessionsDir, made.id, 'turn-log.jsonl'), fixture('floette-window2', 'turn-log.jsonl'));
  const after = (await (await fetch(`${base}/api/logs`)).json()).find((s) => s.id === made.id).games;
  assert.deepEqual(after.map((g) => g.turns), [3, 7, 6]);
  await fetch(`${base}/api/logs/${made.id}`, { method: 'DELETE' });
});

test('a process that ignores the polite stop is killed', { skip: process.platform === 'win32' && 'taskkill /f is already a hard stop' }, async () => {
  const child = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); console.log('up'); setInterval(() => {}, 1000);"], { stdio: ['ignore', 'pipe', 'ignore'], detached: true });
  await new Promise((res) => child.stdout.once('data', res));
  const started = Date.now();
  await stopProcess(child, { graceMs: 200 });
  assert.equal(child.signalCode, 'SIGKILL');
  assert.ok(Date.now() - started < 3000);
});

test('a correction is saved to the turn log, marked manual, and the first version is kept', async () => {
  const text = fixture('floette-window2', 'turn-log.jsonl');
  const made = await (await post('/api/import/file?name=fixme.jsonl', text)).json();
  const before = (await (await fetch(`${base}/api/logs/${made.id}`)).json());
  assert.equal(before.edited, false);
  const index = before.events.findIndex((e) => e.type === 'hp' && e.to === null);
  const edit = (body) => post(`/api/logs/${made.id}/edit`, JSON.stringify(body), { 'content-type': 'application/json' });

  const res = await edit({ rev: before.rev, op: 'update', index, fields: { to: 20 } });
  assert.equal(res.status, 200);
  const after = await res.json();
  assert.deepEqual([after.at, after.edited, after.events[index].to, after.events[index].src], [index, true, 20, 'manual']);
  assert.deepEqual(after.pokemon.Glimmora, { types: ['Rock', 'Poison'], spriteId: 'glimmora' });
  // On disk, and served again.
  const saved = readFileSync(join(sessionsDir, made.id, 'turn-log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(saved, after.events);
  assert.equal(readFileSync(join(sessionsDir, made.id, 'turn-log.original.jsonl'), 'utf8'), text);
  assert.deepEqual((await (await fetch(`${base}/api/logs/${made.id}`)).json()).events, after.events);

  // A split shows in the list's games; a second edit does not overwrite the kept first version.
  const cut = after.events.findIndex((e, i) => e.type === 'turn' && e.n === 4 && i > after.events.findIndex((m) => m.type === 'match' && m.game === 2));
  const split = await (await edit({ rev: after.rev, op: 'split', index: cut })).json();
  assert.deepEqual(split.games.map((g) => g.turns), [3, 3, 4, 6]);
  assert.deepEqual((await (await fetch(`${base}/api/logs`)).json()).find((s) => s.id === made.id).games.map((g) => g.turns), [3, 3, 4, 6]);
  assert.equal(readFileSync(join(sessionsDir, made.id, 'turn-log.original.jsonl'), 'utf8'), text);

  // Refusals change nothing.
  const onDisk = readFileSync(join(sessionsDir, made.id, 'turn-log.jsonl'), 'utf8');
  const wrong = await edit({ rev: split.rev, op: 'update', index, fields: { to: 140 } });
  assert.equal(wrong.status, 400);
  assert.match((await wrong.json()).error, /To.*0 to 100/);
  // A page that has not seen the current log is refused, also when the log is as long as the one it saw.
  for (const rev of [before.rev, after.rev, undefined]) {
    const stale = await edit({ rev, op: 'delete', index });
    assert.equal(stale.status, 409);
    assert.match((await stale.json()).error, /changed since/);
  }
  const same = await (await edit({ rev: split.rev, op: 'update', index, fields: { to: 21 } })).json();
  assert.equal(same.events.length, split.events.length);
  assert.equal((await edit({ rev: split.rev, op: 'update', index, fields: { to: 22 } })).status, 409);
  await edit({ rev: same.rev, op: 'update', index, fields: { to: 20 } });
  assert.equal((await edit('nonsense')).status, 400);
  assert.equal(readFileSync(join(sessionsDir, made.id, 'turn-log.jsonl'), 'utf8'), onDisk);

  // Reverting brings the first version back, byte for byte, and forgets the kept copy.
  const reverted = await post(`/api/logs/${made.id}/revert`, '');
  assert.equal(reverted.status, 200);
  assert.equal((await reverted.json()).edited, false);
  assert.equal(readFileSync(join(sessionsDir, made.id, 'turn-log.jsonl'), 'utf8'), text.trim().split('\n').map((l) => JSON.stringify(JSON.parse(l))).join('\n') + '\n');
  assert.equal(existsSync(join(sessionsDir, made.id, 'turn-log.original.jsonl')), false);
  assert.equal((await post(`/api/logs/${made.id}/revert`, '')).status, 400);
  await fetch(`${base}/api/logs/${made.id}`, { method: 'DELETE' });
});

test('corrections are refused for a turn log that does not exist or from another site', async () => {
  const body = JSON.stringify({ rev: 'x', op: 'delete', index: 1 });
  assert.equal((await post('/api/logs/nope/edit', body)).status, 404);
  assert.equal((await post('/api/logs/nope/revert', '')).status, 404);
  assert.equal((await post('/api/logs/..%2f..%2fui/edit', body)).status, 404);
  const made = await (await post('/api/import/file?name=guarded.jsonl', fixture('live-1', 'turn-log.jsonl'))).json();
  const host = `127.0.0.1:${server.address().port}`;
  assert.equal((await raw('POST', `/api/logs/${made.id}/edit`, { host, origin: 'http://evil.example' })).status, 403);
  await fetch(`${base}/api/logs/${made.id}`, { method: 'DELETE' });
});

test('the names the editor suggests come from the PokéCal catalog', async () => {
  const names = await (await fetch(`${base}/api/pokemon-names`)).json();
  assert.ok(Array.isArray(names) && names.length > 100);
  for (const n of ['Glimmora', 'Incineroar', 'Whimsicott']) assert.ok(names.includes(n), n);
});

test('the screens a video can be read as are listed, and one can be asked for by name', async () => {
  const profiles = await (await fetch(`${base}/api/profiles`)).json();
  assert.deepEqual(profiles.map((p) => [p.name, p.language]).sort(), [['broadcast-en', 'en'], ['ipad-zh', 'zh-TW'], ['player-zh', 'zh-TW']]);
  for (const p of profiles) assert.ok(p.aspect > 1, p.name);
  // Which screens show your own team sheet, so Replay can name a paste from it even without stat points.
  assert.deepEqual(profiles.filter((p) => p.teamScreen).map((p) => p.name).sort(), ['ipad-zh', 'player-zh']);

  const clip = join(sessionsDir, '..', `pokecal-clip-${process.pid}.mp4`);
  writeFileSync(clip, 'not a video');
  try {
    // A screen the app does not know is refused before anything is made.
    const wrong = await post('/api/import/video', JSON.stringify({ path: clip, profile: '../../etc/passwd' }));
    assert.equal(wrong.status, 400);
    assert.match((await wrong.json()).error, /ipad-zh.*broadcast-en|broadcast-en.*ipad-zh/);
    assert.equal((await post('/api/import/video-upload?name=clip.mp4&profile=nope', 'x')).status, 400);
    assert.deepEqual(readdirSync(sessionsDir), []);
    // A known one is kept with the session, so the list can say how the video was read.
    const made = await (await post('/api/import/video', JSON.stringify({ path: clip, profile: 'ipad-zh' }))).json();
    assert.equal(made.source.profile, 'ipad-zh');
    await fetch(`${base}/api/logs/${made.id}`, { method: 'DELETE' });
    const auto = await (await post('/api/import/video', JSON.stringify({ path: clip }))).json();
    assert.equal('profile' in auto.source, false);
    await fetch(`${base}/api/logs/${auto.id}`, { method: 'DELETE' });
  } finally { rmSync(clip, { force: true }); }
});

test('a video that was read without finding a battle says which screen it was read as', async () => {
  // What a finished reading leaves when no battle text matched: the reader's first line and a log with no steps.
  const dir = join(sessionsDir, 'quiet');
  mkdirSync(dir);
  writeFileSync(join(dir, 'session.json'), JSON.stringify({ id: 'quiet', title: 'quiet', source: { kind: 'video', name: 'quiet.mp4' }, created: new Date().toISOString() }));
  writeFileSync(join(dir, 'ocr.jsonl'), '{"profile":"broadcast-en"}\n{"t":0,"frame":0,"i":0,"regions":{}}\n');
  writeFileSync(join(dir, 'turn-log.jsonl'), '{"type":"match","schema":1,"profile":"broadcast-en"}\n');
  const s = (await (await fetch(`${base}/api/logs`)).json()).find((x) => x.id === 'quiet');
  assert.deepEqual([s.state, s.games], ['done', []]);
  assert.match(s.hint, /read as 16:9 \(Switch\), Broadcast, English, picked from the shape of the picture\..*read it again as 1\.44:1 \(iPad\), Gameplay, 繁體中文 or 16:9 \(Switch\), Gameplay, 繁體中文\./);
  // Asked for by name: the hint says so instead.
  writeFileSync(join(dir, 'session.json'), JSON.stringify({ id: 'quiet', title: 'quiet', source: { kind: 'video', name: 'quiet.mp4', profile: 'broadcast-en' }, created: new Date().toISOString() }));
  const named = (await (await fetch(`${base}/api/logs`)).json()).find((x) => x.id === 'quiet');
  assert.match(named.hint, /read as 16:9 \(Switch\), Broadcast, English, as asked/);
  // With text read, "no text" would be wrong. The turn logs are what the parser makes of these readings.
  const line = (t, regions, choose = false) => JSON.stringify({ t, frame: `s${t}`, i: t, choose, regions: Object.fromEntries(Object.entries(regions).map(([k, v]) => [k, [{ text: v, conf: 0.98, x: 0.1, y: 0.4 }]])) });
  const hintFor = async (...rows) => {
    writeFileSync(join(dir, 'ocr.jsonl'), `${['{"profile":"broadcast-en"}', ...rows].join('\n')}\n`);
    const r = spawnSync(process.execPath, [fileURLToPath(new URL('../parse.mjs', import.meta.url)), join(dir, 'ocr.jsonl'), join(dir, 'turn-log.jsonl')], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return (await (await fetch(`${base}/api/logs`)).json()).find((x) => x.id === 'quiet').hint;
  };
  const leads = [line(1, { msg: 'Alex sent out Garchomp and Whimsicott!' }), line(5, { msg: 'Sam sent out Incineroar and Rillaboom!' }), line(9, { msg: 'Garchomp used Protect!' })];
  assert.match(await hintFor(...leads), /^Text was read, but no move-choice screen was found\. .*as asked\./);
  assert.match(await hintFor(line(1, { msg: 'Password' }), line(3, {}, true), line(4, {}, true)), /^A move-choice screen was found, but no battle could be read from it\./);
  await fetch(`${base}/api/logs/quiet`, { method: 'DELETE' });
  // A log with a battle in it has no hint.
  const made = await (await post('/api/import/file?name=fine.jsonl', fixture('live-1', 'turn-log.jsonl'))).json();
  assert.equal('hint' in made, false);
  await fetch(`${base}/api/logs/${made.id}`, { method: 'DELETE' });
});

test('a correction interrupted before the log was replaced does not count as a correction', async () => {
  const made = await (await post('/api/import/file?name=halfway.jsonl', fixture('live-1', 'turn-log.jsonl'))).json();
  const dir = join(sessionsDir, made.id);
  // What a crash between keeping the first version and replacing the log leaves behind.
  writeFileSync(join(dir, 'turn-log.original.jsonl'), readFileSync(join(dir, 'turn-log.jsonl')));
  assert.equal((await (await fetch(`${base}/api/logs/${made.id}`)).json()).edited, false);
  await fetch(`${base}/api/logs/${made.id}`, { method: 'DELETE' });
});

test('a saved battle carries its reading: the log opens as it was corrected and the reading can be parsed again', async () => {
  const ocr = fixture('live-1', 'ocr.jsonl').replaceAll('\r\n', '\n').trimEnd();
  const { id } = await (await post('/api/import/file?name=traced.jsonl', ocr)).json();
  const folder = join(sessionsDir, id), before = readFileSync(join(folder, 'turn-log.jsonl'), 'utf8');
  // A reader that was killed leaves half a line; the app keeps teams seen between two readers in a file of their own.
  writeFileSync(join(folder, 'ocr.jsonl'), `${ocr}\n{"t":999,"regi`);
  const seen = '{"at":1700000000,"sheet":{"mons":[]}}';
  writeFileSync(join(folder, 'teams-seen.jsonl'), `${seen}\n`);
  const log = await (await fetch(`${base}/api/logs/${id}`)).json(), at = log.events.findIndex((e) => e.type === 'move');
  await post(`/api/logs/${id}/edit`, JSON.stringify({ rev: log.rev, op: 'update', index: at, fields: { move: 'Protect' } }));
  const { text } = await (await fetch(`${base}/api/logs/${id}/file`)).json();

  const again = await (await post('/api/import/file?name=again.jsonl', text)).json();
  const copy = join(sessionsDir, again.id);
  assert.equal(again.source.kind, 'turn-log');
  assert.equal((await (await fetch(`${base}/api/logs/${again.id}`)).json()).events[at].move, 'Protect');
  const { window: _window, ...first } = JSON.parse(ocr.split('\n')[0]);
  assert.equal(readFileSync(join(copy, 'ocr.jsonl'), 'utf8'), `${[JSON.stringify(first), ...ocr.split('\n').slice(1)].join('\n')}\n`);
  assert.equal(readFileSync(join(copy, 'teams-seen.jsonl'), 'utf8'), `${seen}\n`);

  // The scripts take the saved file as it is: the parser its reading, the review its log.
  const file = join(folder, 'saved.jsonl'), out = join(folder, 'parsed.jsonl');
  writeFileSync(file, text);
  const run = (...args) => spawnSync(process.execPath, args, { cwd: fileURLToPath(new URL('../', import.meta.url)), encoding: 'utf8' });
  assert.equal(run('parse.mjs', file, out).status, 0);
  assert.deepEqual(events(readFileSync(out, 'utf8')), events(before));
  const review = run('review.mjs', file, join(folder, 'review.md'));
  assert.equal(review.status, 0, review.stderr);
  for (const x of [id, again.id]) await fetch(`${base}/api/logs/${x}`, { method: 'DELETE' });
});

test('a battle with nothing read here is saved as its log alone, and a log among other lines is refused', async () => {
  const text = fixture('live-1', 'turn-log.jsonl').replaceAll('\r\n', '\n');
  const { id } = await (await post('/api/import/file?name=plain.jsonl', text)).json();
  assert.equal((await (await fetch(`${base}/api/logs/${id}/file`)).json()).text.trimEnd().split('\n').length, text.trimEnd().split('\n').length + 1); // and the file's own first line
  assert.equal((await post('/api/import/file?name=mixed.jsonl', `${text.trimEnd()}\n{"a":1}\n`)).status, 400);
  // A line in the reading that says nothing does not make it an OCR file, whose log would be written anew.
  const odd = await (await post('/api/import/file?name=odd.jsonl', `${text.trimEnd()}\n${fixture('live-1', 'ocr.jsonl').trimEnd()}\n{}\n`)).json();
  assert.equal(odd.source.kind, 'turn-log');
  await fetch(`${base}/api/logs/${odd.id}`, { method: 'DELETE' });
  await fetch(`${base}/api/logs/${id}`, { method: 'DELETE' });
});

test('the review of a game needs your stat points once, then follows the corrected log', async () => {
  const { id } = await (await post('/api/import/file?name=ladder.jsonl', fixture('live-1', 'turn-log.jsonl'))).json();
  const review = async (query = '') => (await fetch(`${base}/api/logs/${id}/review${query}`)).json();
  const card = (v, species) => v.cards.find((c) => c.species === species);
  const before = await review();
  assert.ok(before.missing.includes('Annihilape'));
  assert.equal(before.team, false);

  const refused = await post(`/api/logs/${id}/team`, 'Garchomp @ Life Orb\nJolly Nature');
  assert.equal(refused.status, 400);
  assert.match((await refused.json()).error, /stat points/);

  // A set pasted without stat points is not taken as exact.
  const team = fixture('live-1', 'team.txt');
  const partly = team.split(/\n\s*\n/).map((set) => (/^Annihilape/.test(set.trim()) ? set.replace(/^SPs:.*\n/m, '') : set)).join('\n\n');
  assert.notEqual(partly, team);
  assert.equal((await post(`/api/logs/${id}/team`, partly)).status, 200);
  assert.deepEqual((await review()).missing, ['Annihilape']);

  // Pasting only what is missing keeps the sets pasted before.
  const annihilape = team.replaceAll('\r\n', '\n').split(/\n\s*\n/).find((set) => /^Annihilape/.test(set.trim()));
  assert.equal((await post(`/api/logs/${id}/team`, annihilape.replaceAll('\n', '\r\n'))).status, 200);
  const after = await review('?game=1');
  assert.deepEqual([after.missing, after.team], [[], true]);
  assert.equal(card(after, 'Garchomp').state, 'narrowed');
  assert.match(card(after, 'Garchomp').items[0].icon, /^-?\d+px -?\d+px$/);
  assert.equal(after.pokemon.Garchomp.spriteId, 'garchomp');

  // Removing the hit removes what it said.
  const log = await (await fetch(`${base}/api/logs/${id}`)).json();
  // (The card keeps one reading: its turn-3 Earthquake cost Garchomp no HP, which says no Life Orb whatever it hit for.)
  const kinds = (v) => card(v, 'Garchomp').readings.map((r) => r.kind);
  assert.deepEqual(kinds(after), ['Item', 'Damage']);
  const step = card(after, 'Garchomp').readings.find((r) => r.kind === 'Damage').step;
  const edited = await post(`/api/logs/${id}/edit`, JSON.stringify({ rev: log.rev, op: 'delete', index: step + 1 }));
  assert.equal(edited.status, 200);
  assert.deepEqual(kinds(await review()), ['Item']);

  assert.equal((await fetch(`${base}/api/logs/${id}/review?game=2`)).status, 404);
  assert.equal((await fetch(`${base}/api/logs/nothing/review`)).status, 404);
  await fetch(`${base}/api/logs/${id}`, { method: 'DELETE' });
});

test('the form of a Pokémon whose name does not tell it can be chosen, per match, and given back to the readings', async () => {
  const e = (x) => JSON.stringify({ conf: 'sure', ...x });
  const game = (n) => [
    e({ type: 'match', players: { you: 'me', opp: `them ${n}` }, yourTeam: '' }),
    e({ type: 'turn', n: 1, field: {}, active: { you: { left: { species: 'Politoed', hp: { cur: 197, max: 197 } } }, opp: { left: { species: 'Indeedee', hp: { pct: 100 } } } } }),
    e({ type: 'move', side: 'you', slot: 'left', species: 'Politoed', move: 'Hydro Pump', targets: ['opp.left'] }),
    e({ type: 'hp', side: 'opp', slot: 'left', species: 'Indeedee', from: 100, to: 40, unit: 'pct', cause: 'move' }),
  ];
  const { id } = await (await post('/api/import/file?name=forms.jsonl', [...game(1), ...game(2)].join('\n') + '\n')).json();
  assert.equal((await post(`/api/logs/${id}/team`, 'Politoed @ Sitrus Berry\nAbility: Drizzle\nSPs: 32 HP / 12 Def / 22 SpA\nModest Nature\n- Hydro Pump\n')).status, 200);
  const card = async (n) => { const v = await (await fetch(`${base}/api/logs/${id}/review?game=${n}`)).json(); return { ...v.cards.find((c) => c.species === 'Indeedee'), pictures: Object.keys(v.pokemon) }; };
  const choose = (body) => post(`/api/logs/${id}/form`, JSON.stringify(body));
  const auto = await card(1);
  assert.deepEqual([auto.forms, auto.picked, auto.formUnsure, auto.base], [['Indeedee-F', 'Indeedee'], null, true, 'Indeedee']);

  assert.equal((await choose({ game: 1, side: 'opp', species: 'Indeedee', form: 'Indeedee' })).status, 200);
  const picked = await card(1);
  assert.deepEqual([picked.form, picked.picked, picked.formUnsure], ['Indeedee', 'Indeedee', false]);
  assert.ok(picked.total < auto.total);
  assert.ok(picked.pictures.includes('Indeedee'));
  // Another match of the session keeps its own.
  assert.equal((await card(2)).picked, null);

  for (const bad of [{ game: 1, side: 'opp', species: 'Indeedee', form: 'Rotom-Wash' }, { game: 1, side: 'opp', species: 'Politoed', form: 'Politoed' }, { game: 1, side: 'them', species: 'Indeedee', form: 'Indeedee' }, { game: 1, side: 'you', species: 'Indeedee', form: 'Indeedee' }, { game: 1, side: 'opp', species: 'Rotom', form: 'Rotom-Wash' }]) assert.equal((await choose(bad)).status, 400);
  assert.equal((await post(`/api/logs/${id}/form`, 'not json')).status, 400);
  assert.equal((await choose({ game: 9, side: 'opp', species: 'Indeedee', form: 'Indeedee' })).status, 404);
  assert.equal((await card(1)).picked, 'Indeedee');

  assert.equal((await choose({ game: 1, side: 'opp', species: 'Indeedee', form: null })).status, 200);
  assert.deepEqual(await card(1), auto);
  // A file that is not what was saved is taken as no choice.
  writeFileSync(join(sessionsDir, id, 'forms.json'), 'null');
  assert.deepEqual(await card(1), auto);
  assert.equal((await choose({ game: 1, side: 'opp', species: 'Indeedee', form: 'Indeedee-F' })).status, 200);
  assert.equal((await card(1)).picked, 'Indeedee-F');
});
