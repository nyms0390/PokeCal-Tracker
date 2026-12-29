// Live capture as an Import source: the real live driver (live.mjs) and parser behind the app's server, fed by a
// saved live match instead of a capture device (live.mjs --replay), since CI has no capture device or OCR model.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../ui/server.mjs';
import { readerError } from '../ui/jobs.mjs';
import { offeredRate, parseDevices } from '../reader/source.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const ocr = join(root, 'fixtures', 'live-1', 'ocr.jsonl');
const jsonl = (file) => readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => { const e = JSON.parse(l); delete e.video; return e; });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, check, ms = 30000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) { const v = await check(); if (v) return v; }
  assert.fail(`timed out waiting for ${what}`);
}

let server, base, sessionsDir, devices;
before(async () => {
  sessionsDir = mkdtempSync(join(tmpdir(), 'pokecal-live-'));
  devices = [{ device: 'idle' }, { device: 'Webcam' }, { device: 'OBS Virtual Camera' }, { device: 'no-picture' }, { device: 'killed' }, { device: 'silent' }, { screen: '0' }];
  server = createApp({
    sessionsDir,
    captures: {
      list: async () => devices,
      // The last three devices have a reader that goes wrong that way; the others play the saved match 40 times faster.
      args: (source, dir) => (/^[a-z]/.test(source.device ?? '') ? [join(root, 'test', 'misbehaving-reader.mjs'), dir, '--how', source.device] : ['--replay', ocr, dir, '--speed', '40']),
    },
  });
  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await server.stopJobs();
  await new Promise((res) => server.close(res));
  rmSync(sessionsDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const get = async (path) => (await fetch(base + path)).json();
const post = (path, body) => fetch(base + path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body), headers: { 'content-type': 'application/json' } });
const remove = (id) => fetch(`${base}/api/logs/${id}`, { method: 'DELETE' });

test('the capture sources are listed, OBS first', async () => {
  assert.deepEqual((await get('/api/captures')).filter((c) => !/:[a-z]/.test(c.id)), [
    { id: 'device:OBS Virtual Camera', label: 'OBS Virtual Camera' },
    { id: 'device:Webcam', label: 'Webcam' },
    { id: 'screen:0', label: 'Whole screen' },
  ]);
});

test('a live capture can be watched while it runs, and stopping it keeps the turn log', async () => {
  const res = await post('/api/import/live', { source: 'device:OBS Virtual Camera', profile: 'ipad-zh' });
  assert.equal(res.status, 201);
  const { id, state, source } = await res.json();
  assert.equal(state, 'live');
  assert.deepEqual(source, { kind: 'live', name: 'OBS Virtual Camera', profile: 'ipad-zh' });

  // The replay page sees the battle grow before anything is stopped.
  const early = await until('the first turn', async () => { const s = await get(`/api/logs/${id}`); return s.events?.some((e) => e.type === 'turn') && s; });
  assert.equal(early.state, 'live');
  assert.ok(early.pokemon && early.rev);
  const later = await until('a later turn', async () => { const s = await get(`/api/logs/${id}`); return s.events.length > early.events.length && s; });
  assert.equal(later.state, 'live');
  assert.equal((await get('/api/logs')).find((s) => s.id === id).games.length, 1);

  // What the battle says of their sets so far, with a team pasted meanwhile.
  const sets = await get(`/api/logs/${id}/review?game=1`);
  assert.ok(sets.cards.length > 0, sets.error);
  assert.equal(sets.team, false);
  assert.equal((await fetch(`${base}/api/logs/${id}/team`, { method: 'POST', body: readFileSync(join(root, 'fixtures', 'live-1', 'team.txt')) })).status, 200);
  assert.equal((await get(`/api/logs/${id}/review?game=1`)).team, true);

  // Neither a second capture nor a correction while it runs.
  const second = await post('/api/import/live', { source: 'device:Webcam' });
  assert.equal(second.status, 409);
  assert.match((await second.json()).error, /already running/);
  assert.equal((await post(`/api/logs/${id}/edit`, { rev: later.rev, op: 'delete', index: 1 })).status, 409);

  // All of the match is in, then Stop: the log is the one the command line gives, and it can be corrected.
  await until('the end of the match', async () => (await get(`/api/logs/${id}`)).events.some((e) => e.type === 'end'));
  const stopped = await post(`/api/logs/${id}/stop`);
  assert.equal(stopped.status, 200);
  assert.equal((await stopped.json()).state, 'done');
  assert.deepEqual(jsonl(join(sessionsDir, id, 'turn-log.jsonl')), jsonl(join(root, 'fixtures', 'live-1', 'turn-log.jsonl')));
  assert.deepEqual(readdirSync(join(sessionsDir, id)).filter((f) => /next/.test(f)), []);
  const done = await get(`/api/logs/${id}`);
  assert.equal((await post(`/api/logs/${id}/edit`, { rev: done.rev, op: 'delete', index: 1 })).status, 200);
  assert.equal((await post(`/api/logs/${id}/stop`)).status, 409);
  await remove(id);
});

test('a team read while no battle runs is given with the capture, also one only the app saw', async () => {
  const { id } = await (await post('/api/import/live', { source: 'device:idle', profile: 'ipad-zh' })).json();
  const first = await until('the first look at what was read', async () => { const s = await get(`/api/logs/${id}`); return s.team && s; });
  assert.deepEqual([first.team, first.events.filter((e) => e.type !== 'match'), first.readAs], [{ team: null, visit: null, before: null }, [], 'ipad-zh']);
  // The app sees the team menu's 能力 tab in the shared picture; the reader has nothing new to say meanwhile.
  const liveStart = JSON.parse(readFileSync(ocr, 'utf8').split('\n', 1)[0]).liveStart;
  const mons = ['雷丘', '幽尾玄魚', '具甲武者', '轟擂金剛猩', '蚊香蛙皇', '勾魂眼'].map((species) => ({ species, ability: '', item: '', moves: ['守住', '', '', ''] }));
  writeFileSync(join(sessionsDir, id, 'teams-seen.jsonl'), `${JSON.stringify({ at: liveStart + 5, teamScreen: { tab: 'ability', mons } })}\n`);
  const { team, pokemon } = await until('the team', async () => { const s = await get(`/api/logs/${id}`); return s.team?.team && s; });
  assert.deepEqual([team.visit, team.team.tabs, team.team.at], [{ t: 5, tabs: ['ability'], at: liveStart + 5 }, ['ability'], liveStart + 5]);
  assert.deepEqual(team.team.sets.map((s) => s.species), ['Raichu', 'Basculegion', 'Golisopod', 'Rillaboom', 'Politoed', 'Sableye']);
  assert.ok(pokemon.Raichu.spriteId, 'the page gets the pictures of the team');
  assert.equal((await (await post(`/api/logs/${id}/stop`)).json()).team, undefined);
  assert.equal((await get(`/api/logs/${id}`)).team, undefined, 'a capture that ended has games or nothing');
  await remove(id);
});

test('deleting a running capture stops it and removes its folder', async () => {
  const { id } = await (await post('/api/import/live', { source: 'screen:0' })).json();
  await until('the reader', () => existsSync(join(sessionsDir, id, 'ocr.jsonl')));
  assert.equal((await remove(id)).status, 200);
  assert.equal(existsSync(join(sessionsDir, id)), false);
  assert.deepEqual(await get('/api/logs'), []);
});

test('a capture that cannot start says why in the list', async () => {
  const { id } = await (await post('/api/import/live', { source: 'device:no-picture' })).json();
  const s = await until('the failure', async () => { const x = await get(`/api/logs/${id}`); return x.state === 'failed' && x; });
  assert.equal(s.message, 'no picture after 30 s (is the game showing in the capture?)');
  await remove(id);
});

test('a reader that dies in the middle of a match keeps the log and says the capture ended early', async () => {
  const { id } = await (await post('/api/import/live', { source: 'device:killed' })).json();
  const s = await until('the end', async () => { const x = await get(`/api/logs/${id}`); return x.state !== 'live' && x; });
  assert.equal(s.state, 'done');
  assert.ok(s.events.some((e) => e.type === 'turn'));
  assert.match(s.message, process.platform === 'win32' ? /./ : /ended by SIGKILL/);
  await remove(id);
});

test('a capture stopped before any text says that, not that there was no picture', async () => {
  const { id } = await (await post('/api/import/live', { source: 'device:silent' })).json();
  await until('the picture', async () => (await get(`/api/logs/${id}`)).picture);
  const s = await (await post(`/api/logs/${id}/stop`)).json();
  assert.equal(s.message ?? s.hint, 'Stopped before any battle text was read.');
  await remove(id);
});

test('a device that opens and then sends nothing is given up, and no ffmpeg is left holding it', { skip: process.platform === 'win32' && 'the stand-in ffmpeg is a shell script' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-live-silent-'));
  const script = (name, text) => { const f = join(dir, name); writeFileSync(f, `#!/bin/sh\n${text}\n`); chmodSync(f, 0o755); return f; };
  const env = { ...process.env, FFPROBE: script('ffprobe', 'echo 1280,720'), FFMPEG: script('ffmpeg', `echo $$ > "${dir}/pid"; exec sleep 60`) };
  const alive = () => { try { process.kill(Number(readFileSync(join(dir, 'pid'), 'utf8')), 0); return true; } catch { return false; } };
  const run = (...more) => {
    rmSync(join(dir, 'pid'), { force: true });
    const child = spawn(process.execPath, [join(root, 'track.mjs'), '--live', '--device', 'Quiet', '--stop-on-stdin-end', ...more], { env, stdio: ['pipe', 'ignore', 'pipe'] });
    let err = ''; child.stderr.on('data', (d) => { err += d; });
    return { child, closed: new Promise((res) => child.once('close', (code) => res({ code, err }))) };
  };
  try {
    const { code, err } = await run('--stall', '1').closed;
    assert.equal(code, 1);
    assert.match(err, /no picture after 1 s/);
    await until('ffmpeg to be gone', () => !alive(), 3000); // the kill lands just after the reader has ended
    // Stopped while still waiting for the picture.
    const { child, closed } = run();
    await until('ffmpeg', alive);
    child.stdin.end();
    assert.equal((await closed).code, 0);
    await until('ffmpeg to be gone', () => !alive(), 3000); // the kill lands just after the reader has ended
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a stop signal ends the reader at once while it is still starting on a video, and not as a success', { skip: process.platform === 'win32' && 'Windows has no signals to handle' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-reader-stop-'));
  // The model download never answers, as on a dead connection.
  writeFileSync(join(dir, 'hang.mjs'), "globalThis.fetch = () => { console.error('fetching'); return new Promise(() => setInterval(() => {}, 1000)); };\n");
  const probe = join(dir, 'ffprobe');
  writeFileSync(probe, `#!/bin/sh\necho '{"streams":[{"width":1280,"height":720}],"format":{}}'\n`); chmodSync(probe, 0o755);
  try {
    const child = spawn(process.execPath, ['--import', join(dir, 'hang.mjs'), join(root, 'track.mjs'), 'any.mp4'], { env: { ...process.env, FFPROBE: probe, POKECAL_MODELS: join(dir, 'models') }, stdio: ['ignore', 'ignore', 'pipe'] });
    const closed = new Promise((res) => child.once('close', res));
    let err = ''; child.stderr.on('data', (d) => { err += d; });
    await until('the download', () => /fetching/.test(err));
    child.kill('SIGINT');
    assert.equal(await Promise.race([closed, sleep(5000).then(() => { child.kill('SIGKILL'); return 'still running'; })]), 130);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a source that is not connected, or an unknown screen, is refused and leaves nothing behind', async () => {
  for (const body of [{ source: 'device:Gone' }, { source: '--file' }, {}, null]) assert.equal((await post('/api/import/live', body)).status, 400, JSON.stringify(body));
  assert.equal((await post('/api/import/live', { source: 'device:Webcam', profile: 'nope' })).status, 400);
  assert.equal((await post('/api/logs/nope/stop')).status, 404);
  assert.deepEqual(readdirSync(sessionsDir), []);
});

test('closing the app ends the capture and keeps what it read', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-live-close-'));
  const app = createApp({ sessionsDir: dir, captures: { list: async () => devices, args: (_s, d) => ['--replay', ocr, d, '--speed', '40'] } });
  await new Promise((res) => app.listen(0, '127.0.0.1', res));
  const url = `http://127.0.0.1:${app.address().port}`;
  try {
    const { id } = await (await fetch(`${url}/api/import/live`, { method: 'POST', body: '{"source":"device:Webcam"}' })).json();
    await until('a turn', () => existsSync(join(dir, id, 'turn-log.jsonl')) && jsonl(join(dir, id, 'turn-log.jsonl')).some((e) => e.type === 'turn'));
    await app.stopJobs();
    assert.equal((await (await fetch(`${url}/api/logs/${id}`)).json()).state, 'done');
  } finally {
    await new Promise((res) => app.close(res));
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('the live driver ends by itself when the app that started it is gone', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-live-orphan-'));
  try {
    const child = spawn(process.execPath, [join(root, 'live.mjs'), '--replay', ocr, dir, '--speed', '40', '--matches', '0', '--quiet', '--stop-on-stdin-end'], { stdio: ['pipe', 'ignore', 'inherit'] });
    const closed = new Promise((res) => child.once('close', res));
    await until('a turn log', () => existsSync(join(dir, 'turn-log.jsonl')));
    child.stdin.destroy();
    assert.equal(await Promise.race([closed, sleep(10000).then(() => { child.kill('SIGKILL'); return 'still running'; })]), 0);
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('ffmpeg device listings give the video sources only', () => {
  assert.deepEqual(parseDevices(`[AVFoundation indev @ 0x7f8] AVFoundation video devices:
[AVFoundation indev @ 0x7f8] [0] FaceTime HD Camera
[AVFoundation indev @ 0x7f8] [1] OBS Virtual Camera
[AVFoundation indev @ 0x7f8] [2] Capture screen 0
[AVFoundation indev @ 0x7f8] AVFoundation audio devices:
[AVFoundation indev @ 0x7f8] [0] MacBook Pro Microphone
[in#0 @ 0x600] Error opening input: Input/output error`, 'avfoundation'), [{ device: 'FaceTime HD Camera' }, { device: 'OBS Virtual Camera' }, { screen: '0' }]);
  assert.deepEqual(parseDevices(`[dshow @ 0001] "Integrated Camera" (video)\r
[dshow @ 0001]   Alternative name "@device_pnp_\\\\?\\usb#vid"\r
[dshow @ 0001] "OBS Virtual Camera" (none)\r
[dshow @ 0001] "Microphone (Realtek)" (audio)\r
dummy: Immediate exit requested`, 'dshow'), [{ device: 'Integrated Camera' }, { device: 'OBS Virtual Camera' }]);
  assert.deepEqual(parseDevices(`[dshow @ 01] DirectShow video devices (some may be both video and audio devices)
[dshow @ 01]  "Capture Card"
[dshow @ 01]     Alternative name "@device_sw"
[dshow @ 01] DirectShow audio devices
[dshow @ 01]  "Line In"`, 'dshow'), [{ device: 'Capture Card' }]);
});

test('a device that refuses the default frame rate is asked for one it offers', () => {
  const refusal = (modes) => `[avfoundation @ 0x1] Selected framerate (29.970030) is not supported by the device.\n[avfoundation @ 0x1] Supported modes:\n${modes.map((m) => `[avfoundation @ 0x1]   1920x1080@[${m}]fps`).join('\n')}\nInput/output error`;
  assert.equal(offeredRate(refusal(['60.000240 60.000240', '1.000000 30.000030'])), 30.00003);
  assert.equal(offeredRate(refusal(['1.000000 60.000000'])), 60); // ffmpeg takes only a mode's highest rate
  assert.equal(offeredRate(refusal(['25.000000 25.000000', '50.000000 50.000000'])), 50);
  assert.equal(offeredRate('[avfoundation @ 0x1] Video device not found'), null);
});

test('a reader that could not start says why, also when a package it needs is not installed', () => {
  // What Node prints on standard error, with the source line before the message and the stack after it.
  const died = (message, code) => `node:internal/modules/package_json_reader:314\n  throw new ERR(packageName);\n        ^\n\n${message}\n    at packageResolve (node:internal/modules/esm/resolve:772:81) {\n  code: '${code}'\n}\n\nNode.js v22.24.0\n`;
  assert.equal(readerError(died("Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'onnxruntime-node' imported from /x/reader/rec.mjs", 'ERR_MODULE_NOT_FOUND')),
    'The package onnxruntime-node is not installed. Run "npm install" in the tracker\'s folder, then start the app again.');
  assert.equal(readerError(died('TypeError [ERR_INVALID_ARG_TYPE]: The "path" argument must be of type string', 'ERR_INVALID_ARG_TYPE')), 'The "path" argument must be of type string');
  assert.equal(readerError(died("Error: can't open the shared window: no video stream", '')), "can't open the shared window: no video stream");
});
