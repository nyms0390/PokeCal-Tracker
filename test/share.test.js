// Sharing a window from the browser as a live capture: the stream between the page and the reader (ui/frames.mjs), the
// routes around it, and the guess for the game area (ui/public/game-area.js). The browser side was run by hand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../ui/server.mjs';
import { createFeed } from '../ui/frames.mjs';
import { createSessions } from '../ui/sessions.mjs';
import { defaultCaptures } from '../ui/captures.mjs';
import { frames, FFMPEG } from '../reader/source.mjs';
import { fitArea, holdTo, litArea, onLines, moveCorner, pictureSize, validArea } from '../ui/public/game-area.js';
import { choices, nearestRatio, profileOf, ratios, ratioText } from '../ui/screens.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const ocr = join(root, 'fixtures', 'live-1', 'ocr.jsonl');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, check, ms = 30000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) { const v = await check(); if (v) return v; }
  assert.fail(`timed out waiting for ${what}`);
}
// Not pictures, but they start as JPEGs do, which is all the app looks at.
const picture = (text) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from(text)]);

// An app whose reader is a stand-in: `how` as in misbehaving-reader.mjs, or null for the saved match.
async function app(how, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-share-'));
  const asked = [];
  const server = createApp({
    sessionsDir: dir, ...options,
    captures: { list: async () => { throw new Error('a shared window needs no device list'); }, args: (source, d) => { asked.push(source); return how ? [join(root, 'test', 'misbehaving-reader.mjs'), d, '--how', how] : ['--replay', ocr, d, '--speed', '40']; } },
  });
  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base, dir, asked,
    get: async (id) => (await fetch(`${base}/api/logs/${id}`)).json(),
    start: async (profile = 'player-zh') => (await fetch(`${base}/api/import/live`, { method: 'POST', body: JSON.stringify({ source: 'shared', profile }) })).json(),
    frame: (id, body) => fetch(`${base}/api/logs/${id}/frame`, { method: 'POST', body }),
    stop: async (id) => (await fetch(`${base}/api/logs/${id}/stop`, { method: 'POST' })).json(),
    async close() { await server.stopJobs(); server.closeAllConnections(); await new Promise((res) => server.close(res)); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); },
  };
}

test('a shared window is a live capture whose reader gets the pictures the page sends, the last one repeated', async () => {
  const a = await app('silent');
  try {
    const { id, source } = await a.start();
    assert.deepEqual(source, { kind: 'live', name: 'Shared window', shared: true, profile: 'player-zh' });
    const { url } = a.asked[0];
    assert.ok(url.startsWith(`${a.base}/api/logs/${id}/frames?key=`), url);
    assert.deepEqual(defaultCaptures.args({ url }, 'out'), ['track', 'out', '--url', url]);

    const res = await fetch(url);
    assert.match(res.headers.get('content-type'), /^multipart\/x-mixed-replace;boundary=frame$/);
    let got = '';
    const reading = (async () => { for await (const chunk of res.body) got += Buffer.from(chunk).toString('latin1'); })();
    const count = (name) => got.split(name).length - 1;
    assert.equal((await a.frame(id, picture('first'))).status, 200);
    await until('the first picture twice', () => count('first') >= 2);
    await a.frame(id, picture('second'));
    await until('the second picture', () => count('second') >= 1);
    assert.match(got, /^--frame\r\nContent-Type: image\/jpeg\r\nContent-Length: 8\r\n\r\n\xff\xd8\xfffirst\r\n--frame/);
    const firsts = count('first');
    await until('the second picture again', () => count('second') >= 3);
    assert.equal(count('first'), firsts);

    // The stream ends with the capture, and nothing is taken afterwards.
    await a.stop(id);
    await reading;
    assert.equal((await a.frame(id, picture('late'))).status, 409);
    assert.equal((await fetch(url)).status, 409);
  } finally { await a.close(); }
});

test('what is no picture, comes from another site, or asks for the stream without its key is refused', async () => {
  const a = await app('silent');
  try {
    const { id } = await a.start();
    assert.equal((await a.frame(id, 'hello')).status, 400);
    assert.equal((await a.frame('nope', picture('x'))).status, 409);
    assert.equal((await fetch(`${a.base}/api/logs/${id}/frame`, { method: 'POST', body: picture('x'), headers: { origin: 'https://example.com' } })).status, 403);
    // The key is in the address the reader was given and nowhere else, and each capture has its own.
    const { url } = a.asked[0], key = new URL(url).searchParams.get('key');
    for (const wrong of ['', '?key=', `?key=${key.slice(1)}x`]) assert.equal((await fetch(url.replace(/\?.*/, wrong))).status, 403, wrong);
    for (const path of [`/api/logs/${id}`, '/api/logs']) assert.ok(!(await (await fetch(a.base + path)).text()).includes(key), path);
    await a.stop(id);
    await a.start();
    assert.notEqual(new URL(a.asked[1].url).searchParams.get('key'), key);
    const res = await fetch(`${a.base}/api/import/live`, { method: 'POST', body: JSON.stringify({ source: 'shared', profile: 'nope' }) });
    assert.equal(res.status, 400);
    assert.equal(readdirSync(a.dir).length, 2);
  } finally { await a.close(); }
});

test('a share that breaks off shows as paused and goes on in the same capture', async () => {
  const a = await app(null, { sharePausedMs: 400 });
  try {
    const { id } = await a.start();
    const share = setInterval(() => a.frame(id, picture('x')), 50);
    await until('the first turn', async () => (await a.get(id)).events?.some((e) => e.type === 'turn'));
    assert.equal((await a.get(id)).paused, false);
    clearInterval(share);
    await until('the pause', async () => (await a.get(id)).paused);
    assert.equal((await a.get(id)).state, 'live');
    await a.frame(id, picture('again'));
    const s = await a.get(id);
    assert.equal(s.paused, false);
    assert.equal(s.state, 'live');
  } finally { await a.close(); }
});

// A JPEG's first bytes with a size in them, which is all the app reads of a picture.
const sized = (width, height, text = '') => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]), Buffer.from(text)]);

test('a capture started as the wrong screen goes on as another one: a new reader started as that screen, in the same log', async () => {
  const a = await app('silent');
  const screen = (id, profile) => fetch(`${a.base}/api/logs/${id}/screen`, { method: 'POST', body: JSON.stringify({ profile }) });
  const startedAs = (id) => { try { return readFileSync(join(a.dir, id, 'started-as.txt'), 'utf8').trim().split('\n'); } catch { return []; } };
  try {
    const { id } = await a.start('broadcast-en');
    const share = setInterval(() => a.frame(id, picture('x')), 50);
    await until('the first reader', () => startedAs(id).length === 1);
    assert.equal((await screen(id, 'nope')).status, 400);
    const res = await screen(id, 'player-zh');
    assert.equal(res.status, 200);
    const now = await res.json();
    assert.equal(now.state, 'live');
    assert.equal(now.source.profile, 'player-zh');
    await until('the second reader', () => startedAs(id).length === 2);
    assert.deepEqual(startedAs(id), ['broadcast-en', 'player-zh']);
    assert.equal((await screen(id, 'player-zh')).status, 200); // already that screen: nothing to do
    await sleep(300);
    assert.equal(startedAs(id).length, 2, 'asking for the screen in use restarts nothing');
    clearInterval(share);
    await a.stop(id);
    assert.equal((await a.get(id)).source.profile, 'player-zh');
    assert.equal((await screen(id, 'ipad-zh')).status, 409);
    assert.equal((await screen('nope', 'ipad-zh')).status, 404);
  } finally { await a.close(); }
});

test('a team the window showed before the capture started, or before a reader read it, is kept for the capture', async () => {
  const area = { x: 0, y: 0, w: 1, h: 1 };
  let team = { teamScreen: { tab: 'ability', mons: [] } };
  const locator = { locate: async () => ({ found: { area, profile: 'player-zh', menu: true }, guess: null, ...(team ? { team } : {}) }), close() {} };
  const a = await app('silent', { locator });
  const look = async (query) => (await fetch(`${a.base}/api/locate?${query}`, { method: 'POST', body: picture('x') })).json();
  const begin = async (share) => (await (await fetch(`${a.base}/api/import/live`, { method: 'POST', body: JSON.stringify({ source: 'shared', profile: 'player-zh', share }) })).json()).id;
  const kept = (id) => { try { return readFileSync(join(a.dir, id, 'teams-seen.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch { return []; } };
  try {
    const from = Date.now() / 1000;
    await look('share=old');
    assert.equal((await look('share=mine')).team, undefined); // the page has no use for it
    team = { teamScreen: { tab: 'status', mons: [] } };
    const id = await begin('mine');
    await look('share=mine'); // a look that was under way when the capture started names no capture
    team = null;
    await look(`share=mine&log=${id}`);
    team = { sheet: { side: 'left', player: 'X', mons: [] } };
    await look(`share=mine&log=${id}`);
    const rows = kept(id);
    assert.deepEqual(rows.map((r) => r.teamScreen?.tab ?? r.sheet.side), ['ability', 'status', 'left']);
    assert.ok(rows.every((r) => r.at >= from && r.at <= Date.now() / 1000));
    await a.stop(id);
    await look(`share=mine&log=${id}`);
    assert.equal(kept(id).length, 3, 'nothing is added to a capture that ended');
    // Another share starts with none of it. Its first team is still being looked at when its capture starts.
    const next = await begin('other');
    assert.deepEqual(kept(next), []);
    await look('share=other');
    assert.equal(kept(next).length, 1);
    await a.stop(next);
    // A tab left open for minutes does not push out the other one, nor pile up.
    team = { teamScreen: { tab: 'ability', mons: [] } };
    await look('share=long');
    team = { teamScreen: { tab: 'status', mons: [] } };
    for (let n = 0; n < 210; n++) await look('share=long');
    const long = await begin('long');
    assert.deepEqual(kept(long).map((r) => r.teamScreen.tab), ['ability', ...Array(5).fill('status')]);
    // Nor during the capture.
    for (let n = 0; n < 10; n++) await look(`share=long&log=${long}`);
    assert.equal(kept(long).length, 6);
    await a.stop(long);
  } finally { await a.close(); }
});

test('teams read before the capture went over to another screen stay with it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-share-'));
  try {
    const sessions = createSessions(dir), { id } = sessions.create('x', { kind: 'live' });
    const teamScreen = { tab: 'ability', mons: [] }, sheet = { side: 'right', player: 'X', mons: [] };
    writeFileSync(sessions.file(id, 'ocr.jsonl'), [{ profile: 'player-zh', liveStart: 1000 }, { t: 2.5, regions: {}, teamScreen }, { t: 3, regions: {} }, { t: 4, regions: {}, sheet }].map((r) => JSON.stringify(r)).join('\n') + '\n');
    sessions.keepTeamsRead(id);
    assert.deepEqual(readFileSync(sessions.file(id, 'teams-seen.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)), [{ at: 1002.5, teamScreen }, { at: 1004, sheet }]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a capture with turns goes on as it is when its own screen was read in its pictures; else it is switched and the old log set aside', async () => {
  // The app's finder, standing in: a picture shows the iPad's team menu at first, then every one reads as the broadcast.
  const area = { x: 0, y: 0, w: 1, h: 1 };
  let found = { area, profile: 'ipad-zh', menu: true };
  const locator = { locate: async () => ({ found, guess: null }), close() {} };
  const a = await app(null, { locator });
  const screen = (id, profile) => fetch(`${a.base}/api/logs/${id}/screen`, { method: 'POST', body: JSON.stringify({ profile }) });
  const look = (id) => fetch(`${a.base}/api/locate?log=${id}`, { method: 'POST', body: picture('x') });
  const turns = (id, folder = '') => { try { return /"type":"turn"/.test(readFileSync(join(a.dir, id, folder, 'turn-log.jsonl'), 'utf8')); } catch { return false; } };
  try {
    // Started as the iPad by mistake: turns of noise, and no look ever read a battle as the iPad: its team menu alone is no
    // reason to keep them.
    const { id } = await a.start('ipad-zh');
    const share = setInterval(() => a.frame(id, picture('x')), 50);
    await until('the first turn', async () => (await a.get(id)).events?.some((e) => e.type === 'turn'));
    for (let n = 0; n < 2; n++) assert.equal((await look(id)).status, 200);
    found = { area, profile: 'broadcast-en' };
    assert.equal((await look(id)).status, 200);
    const res = await screen(id, 'broadcast-en');
    assert.equal(res.status, 200);
    assert.equal((await res.json()).source.profile, 'broadcast-en');
    assert.ok(turns(id, 'before-ipad-zh'), 'what the first reader wrote is set aside');
    // Now it runs as the screen the looks read, and has turns again: those stay.
    await until('a turn as the broadcast', async () => (await a.get(id)).events?.some((e) => e.type === 'turn'));
    assert.equal((await look(id)).status, 200); // the second look that reads the broadcast: once is not enough
    const no = await screen(id, 'player-zh');
    assert.equal(no.status, 409);
    assert.match((await no.json()).error, /has turns read as .*Broadcast.*stop the capture and start a new one/);
    const s = await a.get(id);
    assert.equal(s.state, 'live');
    assert.equal(s.source.profile, 'broadcast-en');
    assert.ok(s.events.some((e) => e.type === 'turn'), 'the turns are still there');
    clearInterval(share);
    await a.stop(id);
  } finally { await a.close(); }
});

test('a second change away from one screen keeps the first log that was set aside', async () => {
  const a = await app(null);
  const screen = (id, profile) => fetch(`${a.base}/api/logs/${id}/screen`, { method: 'POST', body: JSON.stringify({ profile }) });
  try {
    const { id } = await a.start('ipad-zh');
    const share = setInterval(() => a.frame(id, picture('x')), 50);
    for (const to of ['player-zh', 'ipad-zh', 'player-zh']) {
      await until('a turn', async () => (await a.get(id)).events?.some((e) => e.type === 'turn'));
      assert.equal((await screen(id, to)).status, 200);
    }
    assert.deepEqual(readdirSync(join(a.dir, id)).filter((f) => f.startsWith('before-')).sort(), ['before-ipad-zh', 'before-ipad-zh-2', 'before-player-zh']);
    clearInterval(share);
    await a.stop(id);
  } finally { await a.close(); }
});

test('after a change of screen the reader gets no picture of the old shape: neither the last one nor a late one', async () => {
  const feed = createFeed({ fps: 50 });
  const got = [];
  const res = { writableNeedDrain: false, writeHead() {}, flushHeaders() {}, on() { return res; }, write(b) { got.push(b); }, end() {} };
  try {
    assert.ok(feed.push(sized(2360, 1640, 'ipad')));
    feed.only(16 / 9);
    feed.attach(res);
    await sleep(100);
    assert.equal(got.length, 0, 'the last picture was of the old shape');
    assert.ok(feed.push(sized(2360, 1640, 'late')), 'a late picture is taken without a complaint');
    await sleep(100);
    assert.equal(got.length, 0);
    assert.ok(feed.push(sized(1920, 1080, 'switch')));
    await until('the first picture of the new shape', () => got.length > 0, 2000);
    assert.ok(got.every((b) => b.includes('switch')));
  } finally { feed.close(); }
});

test('a share that never comes back ends the capture and keeps its log', async () => {
  const a = await app(null, { shareGoneMs: 1500 });
  try {
    const { id } = await a.start();
    const share = setInterval(() => a.frame(id, picture('x')), 50);
    await until('the first turn', async () => (await a.get(id)).events?.some((e) => e.type === 'turn'));
    clearInterval(share);
    const s = await until('the end', async () => { const x = await a.get(id); return x.state !== 'live' && x; });
    assert.equal(s.state, 'done');
    assert.match(s.message, /no picture came from the shared window/);
    assert.ok(s.events.some((e) => e.type === 'turn'));
  } finally { await a.close(); }
});

test('the reader takes the stream as frames, through a break and a change of size', { skip: spawnSync(FFMPEG, ['-version']).status !== 0 && 'ffmpeg is not installed' }, async () => {
  const jpeg = (color, size) => spawnSync(FFMPEG, ['-loglevel', 'error', '-f', 'lavfi', '-i', `color=${color}:s=${size}`, '-frames:v', '1', '-f', 'mjpeg', 'pipe:1']).stdout;
  const red = jpeg('red', '320x180'), blue = jpeg('blue', '480x270');
  const feed = createFeed();
  const server = createServer((_req, res) => feed.attach(res));
  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  try {
    feed.push(red);
    const seen = [], started = Date.now();
    for await (const { data } of frames({ input: { url: `http://127.0.0.1:${server.address().port}/` }, fps: 4, width: 160, height: 90, realtime: true })) {
      seen.push(data[0] > 150 && data[2] < 80 ? 'red' : data[2] > 150 && data[0] < 80 ? 'blue' : 'other');
      if (seen.length === 8) feed.push(blue);
      if (seen.at(-1) === 'blue' && seen.filter((c) => c === 'blue').length === 4) break;
      assert.ok(seen.length < 40, `never turned blue: ${seen}`);
    }
    assert.ok(seen.filter((c) => c === 'red').length >= 8);
    assert.ok(!seen.includes('other'), String(seen));
    // About four a second: neither dropped nor piled up.
    assert.ok(Date.now() - started > (seen.length / 4 - 1.5) * 1000);
  } finally { feed.close(); server.closeAllConnections(); await new Promise((res) => server.close(res)); }
});

test('the reader waits for a shared window that sends no picture yet, or a dark one', { skip: spawnSync(FFMPEG, ['-version']).status !== 0 && 'ffmpeg is not installed' }, async () => {
  const jpeg = (color) => spawnSync(FFMPEG, ['-loglevel', 'error', '-f', 'lavfi', '-i', `color=${color}:s=320x180`, '-frames:v', '1', '-f', 'mjpeg', 'pipe:1']).stdout;
  const feed = createFeed(), server = createServer((_req, res) => feed.attach(res));
  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  // A device would be given up after a second of either.
  const child = spawn(process.execPath, [join(root, 'track.mjs'), '--live', '--url', `http://127.0.0.1:${server.address().port}/`, '--stall', '1', '--no-ocr', '--stop-on-stdin-end'], { stdio: ['pipe', 'ignore', 'pipe'] });
  let err = '', code = null; child.stderr.on('data', (d) => { err += d; });
  const closed = new Promise((res) => child.once('close', (c) => { code = c; res(c); }));
  try {
    await sleep(2500);
    assert.equal(code, null, err);
    feed.push(jpeg('black'));
    await sleep(3500);
    assert.equal(code, null, err);
    assert.doesNotMatch(err, /capturing/);
    feed.push(jpeg('red'));
    await until('the picture', () => /live: capturing the shared window at 320×180/.test(err));
    child.stdin.end();
    assert.equal(await closed, 0);
  } finally { child.kill('SIGKILL'); await closed; feed.close(); server.closeAllConnections(); await new Promise((res) => server.close(res)); }
});

const near = (a, b) => { for (const k of ['x', 'y', 'w', 'h']) assert.ok(Math.abs(a[k] - b[k]) < 0.005, `${k}: ${a[k]} is not ${b[k]}`); };
test('the game area leaves out a title bar, black borders and the sides', () => {
  const aspect = 16 / 9;
  // A 1280x720 game under a 28 px title bar.
  near(fitArea({ width: 1280, height: 748, aspect }), { x: 0, y: 28 / 748, w: 1, h: 720 / 748 });
  // The game filling a 16:10 screen, black above and below.
  const width = 160, height = 100, data = new Uint8ClampedArray(width * height * 4);
  for (let y = 5; y < 95; y++) for (let x = 0; x < width; x++) data[(y * width + x) * 4] = 200;
  const lit = litArea({ data, width, height });
  near(lit, { x: 0, y: 0.05, w: 1, h: 0.9 });
  near(fitArea({ width: 1600, height: 1000, aspect, lit }), { x: 0, y: 0.05, w: 1, h: 0.9 });
  // An iPad's shape in the middle of a wide picture.
  near(fitArea({ width: 1920, height: 1080, aspect: 4 / 3 }), { x: 0.125, y: 0, w: 0.75, h: 1 });
  // A dark scene says nothing about borders.
  near(litArea({ data: new Uint8ClampedArray(width * height * 4), width, height }), { x: 0, y: 0, w: 1, h: 1 });
});

test('a corner moves alone and stays inside the picture, the box never closes', () => {
  const area = { x: 0.1, y: 0.1, w: 0.8, h: 0.8 };
  near(moveCorner(area, 'nw', 0.2, 0.3), { x: 0.2, y: 0.3, w: 0.7, h: 0.6 });
  near(moveCorner(area, 'se', 2, 2), { x: 0.1, y: 0.1, w: 0.9, h: 0.9 });
  near(moveCorner(area, 'ne', 0, 1), { x: 0.1, y: 0.8, w: 0.1, h: 0.1 });
});

test('the picture sent has the shape of the game\'s screen, whatever box it was first taken from', () => {
  const player = 16 / 9, ipad = 2360 / 1640;
  assert.deepEqual(pictureSize(1280, player), { width: 1920, height: 1080 });
  assert.deepEqual(pictureSize(2100, player), { width: 2100, height: 1182 });
  assert.deepEqual(pictureSize(5000, ipad), { width: 2360, height: 1640 });
});

test('a remembered box that is no box inside the picture is not used', () => {
  assert.ok(validArea({ x: 0, y: 0.06, w: 1, h: 0.94 }));
  assert.ok(validArea({ x: 0.1 + 0.2, y: 0, w: 0.7, h: 1 })); // a little over 1 by rounding
  for (const a of [null, undefined, 'x', {}, { x: 0, y: 0, w: 1 }, { x: 0, y: 0, w: 0, h: 1 }, { x: -0.1, y: 0, w: 1, h: 1 }, { x: 0.5, y: 0, w: 0.6, h: 1 }, { x: 0, y: 0, w: '1', h: 1 }, { x: 0, y: null, w: 1, h: 1 }]) assert.ok(!validArea(a), JSON.stringify(a));
});

test('the picture\'s shape with a view and a language names the screen, and one choice settles what follows from it', async () => {
  const a = await app('silent');
  try {
    const all = await (await fetch(`${a.base}/api/profiles`)).json();
    assert.deepEqual(ratios(all).map((r) => ratioText(all, r)), ['16:9 (Switch)', '1.44:1 (iPad)']);
    const wide = nearestRatio(all, 1280 / 748), ipad = nearestRatio(all, 2360 / 1640); // the first with a title bar
    assert.deepEqual([wide, ipad], ratios(all));

    const name = (ratio, like) => profileOf(all, ratio, like)?.name ?? null;
    assert.equal(name(ipad), 'ipad-zh');
    assert.equal(name(wide), null);
    assert.equal(name(wide, { view: 'gameplay' }), 'player-zh');
    assert.equal(name(wide, { language: 'en' }), 'broadcast-en');
    // The view counts before a language it can't be read in, and what a shape can't be read in gives way.
    assert.equal(name(wide, { view: 'broadcast', language: 'zh-TW' }), 'broadcast-en');
    assert.equal(name(ipad, { view: 'broadcast', language: 'en' }), 'ipad-zh');
    const shown = (...of) => choices(all, ...of).map((c) => [c.text, c.can]).sort();
    assert.deepEqual(shown('view', wide), [['Broadcast', true], ['Gameplay', true]]);
    assert.deepEqual(shown('view', ipad), [['Broadcast (not supported yet)', false], ['Gameplay', true]]);
    assert.deepEqual(shown('language', wide), [['English', true], ['繁體中文', true]]);
    assert.deepEqual(shown('language', wide, 'gameplay'), [['English (not supported yet)', false], ['繁體中文', true]]);
    // Two profiles alike in all three could not be told apart in the lists.
    assert.equal(new Set(all.map((p) => `${p.aspect} ${p.view} ${p.language}`)).size, all.length);
  } finally { await a.close(); }
});

test('a dragged side comes to rest on the nearest line within reach, and stays where it was dragged otherwise', () => {
  const lines = [0.1, 0.104, 0.5];
  assert.equal(holdTo(0.102, lines, 0.01), 0.1);
  assert.equal(holdTo(0.1035, lines, 0.01), 0.104);
  assert.equal(holdTo(0.3, lines, 0.01), 0.3);
  assert.equal(holdTo(0.3, null, 0.01), 0.3);
  assert.equal(holdTo(0.49, lines, 0), 0.49);
});

test('a box kept from an earlier share is the game\'s here only when its sides lie on this picture\'s lines or edges', () => {
  const lines = { x: [0.1, 0.9], y: [0.2] }, reach = 0.004;
  assert.ok(onLines({ x: 0.101, y: 0.2, w: 0.8, h: 0.8 }, lines, reach), 'three lines and the bottom edge');
  assert.ok(!onLines({ x: 0.101, y: 0.23, w: 0.8, h: 0.7 }, lines, reach), 'the video stands higher now');
  assert.ok(!onLines({ x: 0.1, y: 0.2, w: 0.8, h: 0.8 }, { x: [], y: [] }, reach));
  assert.ok(onLines({ x: 0, y: 0, w: 1, h: 1 }, null, reach), 'the whole picture');
});
