// The local app's server (ui/server.mjs), driven over HTTP on a free port with the saved fixtures.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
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

test('requests under another host name or from another site are refused', async () => {
  const host = server.address().port;
  assert.equal((await raw('GET', '/api/logs', { host: `evil.example:${host}` })).status, 403);
  assert.equal((await raw('POST', '/api/import/file', { host: `127.0.0.1:${host}`, origin: 'https://evil.example' })).status, 403);
  assert.equal((await raw('GET', '/api/logs', { host: `localhost:${host}` })).status, 200);
  assert.deepEqual(readdirSync(sessionsDir), []);
});

test('unknown turn logs and paths outside the sessions folder give 404', async () => {
  for (const id of ['nope', '..', '%2e%2e%2f%2e%2e', 'A_B']) assert.equal((await fetch(`${base}/api/logs/${id}`)).status, 404, id);
  assert.equal((await fetch(`${base}/package.json`)).status, 404);
});

test('both pages and the shared model are served', async () => {
  for (const [path, type, has] of [['/', 'text/html', 'Import'], ['/replay.html', 'text/html', 'Replay'], ['/app.css', 'text/css', '--accent'], ['/replay-model.mjs', 'text/javascript', 'buildReplay']]) {
    const r = await fetch(base + path);
    assert.equal(r.status, 200, path);
    assert.match(r.headers.get('content-type'), new RegExp(type));
    assert.match(await r.text(), new RegExp(has));
  }
});
