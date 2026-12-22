// Reading a YouTube video in the app: the link and times it accepts, what it asks yt-dlp for, and the downloaded
// clip being removed once it has been read (ui/youtube.mjs, ui/jobs.mjs, ui/server.mjs).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { clockSeconds, youtubeUrl, ytDlpArgs, ytDlpProgress } from '../ui/youtube.mjs';
import { createApp } from '../ui/server.mjs';

test('only YouTube video links are taken, given back in one plain form', () => {
  assert.equal(youtubeUrl('https://www.youtube.com/watch?v=abcDEF12345&t=30s'), 'https://www.youtube.com/watch?v=abcDEF12345');
  assert.equal(youtubeUrl(' youtu.be/abcDEF12345?si=x '), 'https://www.youtube.com/watch?v=abcDEF12345');
  assert.equal(youtubeUrl('https://m.youtube.com/watch?v=abcDEF12345'), 'https://www.youtube.com/watch?v=abcDEF12345');
  assert.equal(youtubeUrl('https://www.youtube.com/live/abcDEF12345'), 'https://www.youtube.com/watch?v=abcDEF12345');
  for (const bad of ['', 'https://example.com/watch?v=abcDEF12345', 'https://www.youtube.com/playlist?list=PL1', 'file:///etc/passwd', '--exec rm', 'https://www.youtube.com.evil.io/watch?v=abcDEF12345']) assert.equal(youtubeUrl(bad), null, bad);
});

test('times are seconds, m:ss or h:mm:ss; empty means the start or the end', () => {
  assert.equal(clockSeconds(''), null);
  assert.equal(clockSeconds('90'), 90);
  assert.equal(clockSeconds('1:30'), 90);
  assert.equal(clockSeconds('1:02:03'), 3723);
  for (const bad of ['1:75', 'abc', '-5', '1::2']) assert.ok(Number.isNaN(clockSeconds(bad)), bad);
});

test('yt-dlp is asked for the picture only, at most 1080p, and only the part asked for', () => {
  const args = ytDlpArgs({ url: 'https://www.youtube.com/watch?v=abcDEF12345', from: 90, to: 180, dir: '/s/x' });
  assert.equal(args.at(-1), 'https://www.youtube.com/watch?v=abcDEF12345');
  assert.equal(args[args.indexOf('--download-sections') + 1], '*90-180');
  // Every format choice is held to 1080p, so the docs' "at most 1080p" holds.
  assert.ok(args[args.indexOf('-f') + 1].split('/').every((f) => f.includes('[height<=1080]')), args[args.indexOf('-f') + 1]);
  // --print makes yt-dlp quiet, which hides progress unless --progress asks for it; the user's own yt-dlp config
  // (a download archive, a remux to another container) must not change what the app gets.
  assert.ok(args.includes('--progress'));
  assert.ok(args.includes('--ignore-config'));
  // Python on Windows writes a pipe in the local code page unless told otherwise.
  assert.equal(args[args.indexOf('--encoding') + 1], 'utf-8');
  assert.ok(args.includes('--no-playlist'));
  assert.equal(args[args.indexOf('-o') + 1], join('/s/x', 'clip.%(ext)s'));
  assert.equal(ytDlpArgs({ url: 'u', from: null, to: null, dir: '/d' }).includes('--download-sections'), false);
  assert.equal(ytDlpArgs({ url: 'u', from: null, to: 60, dir: '/d' })[ytDlpArgs({ url: 'u', from: null, to: 60, dir: '/d' }).indexOf('--download-sections') + 1], '*0-60');
  assert.equal(ytDlpProgress('download: 42.3%'), 42.3);
  assert.equal(ytDlpProgress('title=Some video'), null);
});

// ---------- through the app, with a stand-in for yt-dlp ----------
let server, base, sessionsDir, fakeDir;
const post = (path, body) => fetch(base + path, { method: 'POST', body: JSON.stringify(body) });
const until = async (check, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await check(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); } throw new Error('timed out'); };

before(async () => {
  sessionsDir = mkdtempSync(join(tmpdir(), 'pokecal-yt-'));
  fakeDir = mkdtempSync(join(tmpdir(), 'pokecal-ytdlp-'));
  // Writes what yt-dlp would: its title line, progress, then the clip (here not a real video, so the reader fails
  // on it fast). A link ending in "fail" stops after writing part of the clip, as a dropped download does.
  writeFileSync(join(fakeDir, 'yt-dlp.mjs'), `
    import { writeFileSync } from 'node:fs';
    const args = process.argv.slice(2), out = args[args.indexOf('-o') + 1].replace('%(ext)s', 'mp4');
    // A title that is not ASCII, written in two pieces that split a character, as a pipe may deliver it.
    const name = args.at(-1).endsWith('spoof') ? 'Real\\ndownload: 99.9%\\ntitle=Spoofed' : 'Team explanation 隊伍';
    const title = Buffer.from('title=' + (args[args.indexOf('--print') + 1].endsWith('%(title)j') ? JSON.stringify(name) : name) + '\\n'), cut = title.length - 2;
    process.stdout.write(title.subarray(0, cut)); await new Promise((r) => setTimeout(r, 50)); process.stdout.write(title.subarray(cut));
    if (args.includes('--progress')) console.log('download: 50.0%');
    if (args.at(-1).endsWith('slow')) { writeFileSync(out + '.part', 'x'); await new Promise((r) => setTimeout(r, 60000)); }
    writeFileSync(out, args.at(-1).endsWith('big0') ? 'x'.repeat(5000) : 'not a video');
    if (args.at(-1).endsWith('big0')) await new Promise((r) => setTimeout(r, 60000));
    if (args.at(-1).endsWith('fail')) { console.error('ERROR: unable to download video data'); process.exit(1); }
    console.log('download: 100%');
  `);
  server = createApp({ sessionsDir, maxUploadBytes: 1000, downloadStallMs: 600, ytDlp: [process.execPath, join(fakeDir, 'yt-dlp.mjs')] });
  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await new Promise((res) => server.close(res));
  rmSync(sessionsDir, { recursive: true, force: true });
  rmSync(fakeDir, { recursive: true, force: true });
});

test('a link that is not a YouTube video, or times that are not times, are refused and leave nothing behind', async () => {
  assert.equal((await post('/api/import/youtube', { url: 'https://example.com/v.mp4' })).status, 400);
  assert.equal((await post('/api/import/youtube', { url: 'https://youtu.be/abcDEF12345', from: '2:00', to: '1:00' })).status, 400);
  assert.equal((await post('/api/import/youtube', { url: 'https://youtu.be/abcDEF12345', from: 'soon' })).status, 400);
  assert.deepEqual(readdirSync(sessionsDir), []);
});

test('a downloaded clip is read and then removed; the session keeps the link, the times and the title', async () => {
  const made = await post('/api/import/youtube', { url: 'https://youtu.be/abcDEF12345', from: '0:10', to: '1:30', profile: 'player-zh' });
  assert.equal(made.status, 201);
  const { id, source } = await made.json();
  assert.deepEqual([source.kind, source.url, source.from, source.to, source.profile], ['youtube', 'https://www.youtube.com/watch?v=abcDEF12345', 10, 90, 'player-zh']);
  const s = await until(async () => { const x = (await (await fetch(`${base}/api/logs`)).json()).find((l) => l.id === id); return x?.state === 'failed' || x?.state === 'done' ? x : null; });
  assert.equal(s.title, 'Team explanation 隊伍');
  // The reader got the clip: its own failure on a clip that is not a video, not a download failure.
  assert.equal(s.state, 'failed');
  assert.match(s.message, /clip\.mp4/);
  assert.doesNotMatch(s.message, /yt-dlp/);
  assert.deepEqual(readdirSync(join(sessionsDir, id)).filter((f) => f.startsWith('clip.')), []);
});

test('an end time with no start is still a part with some length', async () => {
  assert.equal((await post('/api/import/youtube', { url: 'https://youtu.be/abcDEF12345', to: '0' })).status, 400);
});

const settled = (id) => until(async () => { const x = (await (await fetch(`${base}/api/logs`)).json()).find((l) => l.id === id); return x?.state === 'failed' || x?.state === 'done' ? x : null; });

test('a download larger than the limit for a dropped video is stopped and removed', async () => {
  const { id } = await (await post('/api/import/youtube', { url: 'https://www.youtube.com/watch?v=abcDEFGbig0' })).json();
  const s = await settled(id);
  assert.match(s.message, /larger than/);
  assert.deepEqual(readdirSync(join(sessionsDir, id)).filter((f) => f.startsWith('clip.')), []);
});

test('a download that stops making progress is stopped and removed', async () => {
  const { id } = await (await post('/api/import/youtube', { url: 'https://www.youtube.com/watch?v=abcDEFGslow' })).json();
  const s = await settled(id);
  assert.match(s.message, /stopped making progress/);
  assert.deepEqual(readdirSync(join(sessionsDir, id)).filter((f) => f.startsWith('clip.')), []);
});

test('a title is one line: a title holding line breaks cannot pose as progress or as another title', async () => {
  const { id } = await (await post('/api/import/youtube', { url: 'https://www.youtube.com/watch?v=abcDEFspoof' })).json();
  const s = await settled(id);
  assert.equal(s.title, 'Real download: 99.9% title=Spoofed');
});

test('live streams are not downloaded', () => {
  const args = ytDlpArgs({ url: 'u', from: null, to: null, dir: '/d' });
  assert.equal(args[args.indexOf('--match-filters') + 1], '!is_live');
});

test('at start only YouTube sessions lose their clips, and not while another app is still downloading one', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-yt-'));
  const session = (id, kind, files) => { mkdirSync(join(dir, id)); writeFileSync(join(dir, id, 'session.json'), JSON.stringify({ id, title: id, source: { kind } })); for (const [f, c] of Object.entries(files)) writeFileSync(join(dir, id, f), c); };
  const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)']);
  try {
    session('upload', 'video', { 'clip.mp4': 'the owner\'s own file' });
    session('busy', 'youtube', { 'clip.mp4.part': 'being downloaded', 'download.pid': String(other.pid) });
    session('dead', 'youtube', { 'clip.mp4': 'left behind', 'download.pid': '999999999' });
    createApp({ sessionsDir: dir, ytDlp: [join(dir, 'no-such-yt-dlp')] });
    assert.deepEqual(readdirSync(join(dir, 'upload')).sort(), ['clip.mp4', 'session.json']);
    assert.deepEqual(readdirSync(join(dir, 'busy')).sort(), ['clip.mp4.part', 'download.pid', 'session.json']);
    assert.deepEqual(readdirSync(join(dir, 'dead')), ['session.json']);
  } finally { other.kill(); rmSync(dir, { recursive: true, force: true }); }
});

test('a clip left behind by an app that was stopped without cleaning up is removed when the app starts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-yt-'));
  mkdirSync(join(dir, 'old'));
  writeFileSync(join(dir, 'old', 'session.json'), JSON.stringify({ id: 'old', title: 'old', source: { kind: 'youtube' } }));
  writeFileSync(join(dir, 'old', 'clip.mp4'), 'left behind');
  writeFileSync(join(dir, 'old', 'clip.mp4.part'), 'left behind');
  createApp({ sessionsDir: dir, ytDlp: [join(dir, 'no-such-yt-dlp')] });
  try { assert.deepEqual(readdirSync(join(dir, 'old')), ['session.json']); } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a download that fails says why and leaves no part of the clip', async () => {
  const { id } = await (await post('/api/import/youtube', { url: 'https://www.youtube.com/watch?v=abcDEF1fail' })).json();
  const s = await until(async () => { const x = (await (await fetch(`${base}/api/logs`)).json()).find((l) => l.id === id); return x?.state === 'failed' ? x : null; });
  assert.match(s.message, /unable to download/);
  assert.deepEqual(readdirSync(join(sessionsDir, id)).filter((f) => f.startsWith('clip.')), []);
});

test('without yt-dlp on the computer the app says how to get it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-yt-'));
  const none = createApp({ sessionsDir: dir, ytDlp: [join(dir, 'no-such-yt-dlp')] });
  await new Promise((res) => none.listen(0, '127.0.0.1', res));
  try {
    const at = `http://127.0.0.1:${none.address().port}`;
    const { id } = await (await fetch(`${at}/api/import/youtube`, { method: 'POST', body: JSON.stringify({ url: 'https://youtu.be/abcDEF12345' }) })).json();
    const s = await until(async () => (await (await fetch(`${at}/api/logs`)).json()).find((l) => l.id === id && l.state === 'failed'));
    assert.match(s.message, process.platform === 'darwin' ? /yt-dlp is not installed.*brew install yt-dlp/ : /yt-dlp is not installed.*github\.com\/yt-dlp/);
  } finally { await new Promise((res) => none.close(res)); rmSync(dir, { recursive: true, force: true }); }
});
