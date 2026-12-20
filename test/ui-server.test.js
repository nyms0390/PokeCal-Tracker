// The local app's server (ui/server.mjs), driven over HTTP on a free port with the saved fixtures.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../ui/server.mjs';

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
  for (const [path, type, has] of [['/', 'text/html', 'Import'], ['/replay.html', 'text/html', 'Replay'], ['/app.css', 'text/css', '--accent'], ['/replay-model.mjs', 'text/javascript', 'buildReplay']]) {
    const r = await fetch(base + path);
    assert.equal(r.status, 200, path);
    assert.match(r.headers.get('content-type'), new RegExp(type));
    assert.match(await r.text(), new RegExp(has));
  }
});
