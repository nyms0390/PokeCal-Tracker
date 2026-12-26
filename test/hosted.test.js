// The app on a server (ui/server.mjs with a public host name and a password): who it answers, and what it leaves off
// because it would act on the server's own disk and devices.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../ui/server.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const PASSWORD = 'correct horse battery';
const basic = (password, user = 'me') => ({ authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}` });

// An app as a server runs it. Its live reader is a stand-in that writes nothing.
async function hosted(options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-hosted-'));
  const asked = [];
  const server = createApp({
    sessionsDir: dir, publicHosts: ['tracker.example'], password: PASSWORD, ...options,
    captures: { list: async () => [{ device: 'A camera on the server' }, { screen: 0 }], args: (source, d) => { asked.push(source); return [join(root, 'test', 'misbehaving-reader.mjs'), d, '--how', 'silent']; } },
  });
  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  const port = server.address().port;
  // fetch won't send another Host header, so requests go through node:http.
  const ask = (method, path, headers = {}, body = null) => new Promise((res, rej) => {
    const req = request(`http://127.0.0.1:${port}${path}`, { method, headers: { host: 'tracker.example', ...headers } }, (r) => {
      let d = ''; r.on('data', (c) => { d += c; }); r.on('end', () => res({ status: r.statusCode, headers: r.headers, body: d }));
    });
    req.on('error', rej); req.end(body);
  });
  return {
    dir, port, asked, ask,
    async close() { await server.stopJobs(); server.closeAllConnections(); await new Promise((res) => server.close(res)); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); },
  };
}

test('a hosted app answers under its public name only with the password', async () => {
  const a = await hosted();
  try {
    for (const path of ['/', '/api/logs', '/app.css']) {
      const refused = await a.ask('GET', path);
      assert.equal(refused.status, 401, path);
      assert.match(refused.headers['www-authenticate'], /^Basic realm="[^"]+", charset="UTF-8"$/);
    }
    for (const wrong of [basic('wrong'), basic(''), basic(`${PASSWORD}x`), basic(PASSWORD.slice(1)), { authorization: `Bearer ${PASSWORD}` }, { authorization: 'Basic ???' }]) {
      assert.equal((await a.ask('GET', '/api/logs', wrong)).status, 401, JSON.stringify(wrong));
    }
    const listed = await a.ask('GET', '/api/logs', basic(PASSWORD));
    assert.equal(listed.status, 200);
    assert.deepEqual(JSON.parse(listed.body), []);
    // Any user name: the password is what is asked for.
    assert.equal((await a.ask('GET', '/', basic(PASSWORD, ''))).status, 200);
    // A write is still refused from another site's page, and taken from the app's own (behind a proxy, https and no port).
    const log = '{"type":"match","game":1}\n{"type":"turn","turn":1}\n';
    assert.equal((await a.ask('POST', '/api/import/file?name=a.jsonl', { ...basic(PASSWORD), origin: 'https://evil.example' }, log)).status, 403);
    assert.equal((await a.ask('POST', '/api/import/file?name=a.jsonl', { ...basic(PASSWORD), origin: 'https://tracker.example' }, log)).status, 201);
  } finally { await a.close(); }
});

test('a hosted app refuses a host name it was not given, with or without the password', async () => {
  const a = await hosted();
  try {
    for (const headers of [{}, basic(PASSWORD)]) assert.equal((await a.ask('GET', '/api/logs', { host: 'evil.example', ...headers })).status, 403);
    // This machine's own names still need the password.
    assert.equal((await a.ask('GET', '/api/logs', { host: `127.0.0.1:${a.port}` })).status, 401);
    assert.equal((await a.ask('GET', '/api/logs', { host: `127.0.0.1:${a.port}`, ...basic(PASSWORD) })).status, 200);
  } finally { await a.close(); }
});

test('a hosted app reads no file by its path and captures nothing of the server\'s own', async () => {
  const a = await hosted();
  try {
    // A file that is there: locally this would start a reading.
    const file = join(a.dir, '..', `pokecal-hosted-${process.pid}.mp4`);
    writeFileSync(file, 'not a video');
    try {
      const byPath = await a.ask('POST', '/api/import/video', { ...basic(PASSWORD), 'content-type': 'application/json' }, JSON.stringify({ path: file }));
      assert.equal(byPath.status, 403);
      assert.match(JSON.parse(byPath.body).error, /cannot read a file by its path/);
    } finally { rmSync(file, { force: true }); }
    assert.deepEqual(readdirSync(a.dir), []);

    const captures = await a.ask('GET', '/api/captures', basic(PASSWORD));
    assert.equal(captures.status, 200);
    assert.deepEqual(JSON.parse(captures.body), []);
    for (const source of ['device:A camera on the server', 'screen:0']) {
      const live = await a.ask('POST', '/api/import/live', basic(PASSWORD), JSON.stringify({ source }));
      assert.equal(live.status, 400, source);
    }
    assert.deepEqual(a.asked, []);
    assert.deepEqual(readdirSync(a.dir), []);
  } finally { await a.close(); }
});

test('the reader of a hosted app opens a shared window\'s pictures with their key, on this machine, without the password', async () => {
  const a = await hosted();
  try {
    const made = await a.ask('POST', '/api/import/live', basic(PASSWORD), JSON.stringify({ source: 'shared', profile: 'player-zh' }));
    assert.equal(made.status, 201);
    const { id } = JSON.parse(made.body);
    const url = new URL(a.asked[0].url);
    assert.equal(url.host, `127.0.0.1:${a.port}`);
    const open = (path, headers) => new Promise((res, rej) => {
      const req = request(`http://127.0.0.1:${a.port}${path}`, { headers }, (r) => { res(r.statusCode); r.destroy(); });
      req.on('error', rej); req.end();
    });
    assert.equal(await open(url.pathname + url.search, {}), 200);
    // Only on this machine: under the public name the key alone opens nothing.
    assert.equal(await open(url.pathname + url.search, { host: 'tracker.example' }), 401);
    // The key opens nothing else, and a wrong key is asked for the password like any other request.
    assert.equal(await open(`/api/logs/${id}${url.search}`, {}), 401);
    assert.equal(await open(`${url.pathname}?key=wrong`, {}), 401);
    assert.equal(await open(`${url.pathname}?key=wrong`, basic(PASSWORD)), 403);
    // The page sends its pictures with the password, like everything else it asks.
    const picture = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from('x')]);
    assert.equal((await a.ask('POST', `/api/logs/${id}/frame`, {}, picture)).status, 401);
    assert.equal((await a.ask('POST', `/api/logs/${id}/frame`, basic(PASSWORD), picture)).status, 200);
  } finally { await a.close(); }
});

// Starts the app from the command line and gives what it printed once it has ended, or after its first line.
function run(args, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-hosted-cli-'));
  const child = spawn(process.execPath, [join(root, 'ui', 'server.mjs'), '--no-open', '--port', '0', '--sessions', dir, ...args], { env: { ...process.env, POKECAL_PASSWORD: '', POKECAL_HOSTS: '', HOST: '', PORT: '', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = '';
  child.stderr.on('data', (d) => { err += d; });
  return new Promise((res) => {
    const done = (code) => { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); res({ code, out, err }); };
    child.stdout.on('data', (d) => { out += d; if (out.includes('\n')) child.kill(); });
    child.on('close', done);
  });
}

test('the app does not start where others can reach it without a password and a public name', async () => {
  const open = await run(['--host', '0.0.0.0']);
  assert.equal(open.code, 1);
  assert.match(open.err, /POKECAL_PASSWORD/);
  assert.equal(open.out, '');

  const short = await run(['--host', '0.0.0.0', '--public-host', 'tracker.example'], { POKECAL_PASSWORD: 'short' });
  assert.equal(short.code, 1);
  assert.match(short.err, /at least 12 characters/);

  const nameless = await run(['--host', '0.0.0.0'], { POKECAL_PASSWORD: PASSWORD });
  assert.equal(nameless.code, 1);
  assert.match(nameless.err, /--public-host/);

  // The same from the environment, as a host sets it.
  const started = await run([], { HOST: '0.0.0.0', POKECAL_HOSTS: 'tracker.example', POKECAL_PASSWORD: PASSWORD });
  assert.match(started.out, /tracker\.example/);
  assert.ok(!started.out.includes(PASSWORD) && !started.err.includes(PASSWORD));

  // On this machine alone nothing is asked for, as before.
  const local = await run([]);
  assert.match(local.out, /http:\/\/127\.0\.0\.1:\d+\//);
  // A shell's own HOST and PORT (tcsh sets HOST to the machine's name) are not the app's.
  const shell = await run([], { HOST: 'my-laptop', PORT: '1' });
  assert.match(shell.out, /http:\/\/127\.0\.0\.1:\d+\//);
  // Addresses the reader could not reach the app at are refused, not tried.
  for (const host of ['::1', '[::1]', 'localhost', '::']) {
    const other = await run(['--host', host, '--public-host', 'tracker.example'], { POKECAL_PASSWORD: PASSWORD });
    assert.equal(other.code, 1, host);
    assert.match(other.err, /--host takes/);
  }
});
