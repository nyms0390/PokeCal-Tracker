// The desktop app (desktop/): what it tells the tracker's server about the tools it carries, the server as the app
// runs it, and that everything the app runs is laid out for the build. The window itself needs Electron and is tried
// on a built app by desktop/check.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serverEnv, ytDlpCommand } from '../desktop/paths.mjs';
import { TARGETS } from '../desktop/binaries.mjs';
import { appPackage, DESKTOP, inApp } from '../desktop/stage.mjs';
import { ENGLISH, say } from '../desktop/texts.mjs';
import builder from '../desktop/builder.config.mjs';

const root = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const SERVE = join(root, 'desktop', 'serve.mjs');
const tmp = (name) => mkdtempSync(join(tmpdir(), `pokecal-desktop-${name}-`));
const until = async (check, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await check(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); } throw new Error('timed out'); };

test('the server is pointed at the tools the app carries, ahead of any installed ones', () => {
  const resources = tmp('res');
  try {
    for (const f of ['bin', 'models', 'icons']) mkdirSync(join(resources, f));
    const env = serverEnv({ PATH: '/usr/bin', HOME: '/h' }, { resources, platform: 'darwin' });
    assert.equal(env.PATH, `${join(resources, 'bin')}:/usr/bin`);
    assert.equal(env.POKECAL_MODELS, join(resources, 'models'));
    assert.equal(env.POKECAL_ICONS, join(resources, 'icons'));
    assert.equal(env.POKECAL_BIN, join(resources, 'bin'));
    // The readers are started with the app's own program, which runs a script only when told to be Node.
    assert.equal(env.ELECTRON_RUN_AS_NODE, '1');
    assert.equal(env.HOME, '/h');
    // Windows spells it Path: one entry, not a second PATH beside it.
    const win = serverEnv({ Path: 'C:\\Windows' }, { resources, platform: 'win32' });
    assert.equal(win.Path, `${join(resources, 'bin')};C:\\Windows`);
    assert.equal('PATH' in win, false);
  } finally { rmSync(resources, { recursive: true, force: true }); }
});

test('run from the repository, with nothing carried, the server finds its tools as npm start does', () => {
  const env = serverEnv({ PATH: '/usr/bin' }, { resources: null });
  assert.deepEqual(env, { PATH: '/usr/bin', ELECTRON_RUN_AS_NODE: '1' });
  assert.equal(ytDlpCommand({ bin: undefined, node: '/app' }), undefined);
});

test('the carried yt-dlp is told where ffmpeg is and to use the app as its only JavaScript runtime', () => {
  assert.deepEqual(ytDlpCommand({ bin: '/r/bin', node: '/Applications/T.app/Contents/MacOS/T', platform: 'darwin' }),
    [join('/r/bin', 'yt-dlp'), '--ffmpeg-location', '/r/bin', '--no-js-runtimes', '--js-runtimes', 'node:/Applications/T.app/Contents/MacOS/T']);
  assert.equal(ytDlpCommand({ bin: 'C:\\r\\bin', node: 'C:\\T.exe', platform: 'win32' })[0], join('C:\\r\\bin', 'yt-dlp.exe'));
});

// The server as the app starts it: a process with a channel to the app.
function serve(sessions, { port = 0, env = {} } = {}) {
  const child = fork(SERVE, ['--sessions', sessions, '--port', String(port)], { env: { ...process.env, ...env }, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  let err = '';
  child.stderr.on('data', (d) => { err += d; });
  const ended = new Promise((res) => child.once('exit', (code) => res(code)));
  const started = new Promise((res, rej) => { child.once('message', (m) => res(m.port)); ended.then((code) => rej(new Error(`the server ended with ${code}: ${err}`))); });
  return { child, started, ended };
}

test('the app\'s server says which port it took, serves the pages, and ends when the app asks or is gone', async () => {
  const sessions = tmp('sessions');
  const a = serve(sessions), b = serve(sessions);
  try {
    const port = await a.started;
    const page = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /PokéCal Tracker/);
    assert.deepEqual(await (await fetch(`http://127.0.0.1:${port}/api/logs`)).json(), []);
    a.child.send('stop');
    assert.equal(await a.ended, 0);
    // The app gone without a word (it crashed): the server does not stay behind.
    await b.started;
    b.child.disconnect();
    assert.equal(await b.ended, 0);
  } finally { a.child.kill(); b.child.kill(); rmSync(sessions, { recursive: true, force: true }); }
});

test('with the app\'s port taken by another program, the server takes a free one', async () => {
  const sessions = tmp('sessions');
  const first = serve(sessions);
  let second;
  try {
    const taken = await first.started;
    second = serve(sessions, { port: taken });
    const port = await second.started;
    assert.notEqual(port, taken);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/logs`)).status, 200);
  } finally { first.child.kill(); second?.child.kill(); await Promise.all([first.ended, second?.ended]); rmSync(sessions, { recursive: true, force: true }); }
});

// A stand-in for the carried yt-dlp that writes down how it was called. A program by that name has to be a real
// program on Windows, which a script is not, so this runs where a script can be one.
test('a YouTube link is downloaded with the yt-dlp the app carries, run the app\'s way', { skip: process.platform === 'win32' && 'needs a script that runs as a program' }, async () => {
  const sessions = tmp('sessions'), bin = tmp('bin'), seen = join(bin, 'seen.json');
  writeFileSync(join(bin, 'yt-dlp'), `#!/bin/sh\nexec "${process.execPath}" "${join(bin, 'yt-dlp.mjs')}" "$@"\n`);
  chmodSync(join(bin, 'yt-dlp'), 0o755);
  writeFileSync(join(bin, 'yt-dlp.mjs'), `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(seen)}, JSON.stringify(process.argv.slice(2)));\nconsole.error('ERROR: stand-in');\nprocess.exit(1);\n`);
  const s = serve(sessions, { env: { POKECAL_BIN: bin } });
  try {
    const port = await s.started;
    const made = await fetch(`http://127.0.0.1:${port}/api/import/youtube`, { method: 'POST', body: JSON.stringify({ url: 'https://youtu.be/abcDEF12345' }) });
    assert.equal(made.status, 201);
    const args = await until(() => (existsSync(seen) ? JSON.parse(readFileSync(seen, 'utf8')) : null));
    assert.deepEqual(args.slice(0, 5), ['--ffmpeg-location', bin, '--no-js-runtimes', '--js-runtimes', `node:${process.execPath}`]);
    assert.equal(args.at(-1), 'https://www.youtube.com/watch?v=abcDEF12345');
  } finally { s.child.kill(); await s.ended; rmSync(sessions, { recursive: true, force: true }); rmSync(bin, { recursive: true, force: true }); }
});

// Every file the app runs, found by following imports and the scripts named by path, from where the app starts.
function reached(entries) {
  const seen = new Set(), queue = [...entries];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    if (!/\.m?js$/.test(file)) continue;
    const text = readFileSync(join(root, file), 'utf8'), dir = dirname(join(root, file));
    const named = [
      ...[...text.matchAll(/(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)].map((m) => resolve(dir, m[1])),
      ...[...text.matchAll(/new URL\(\s*['"](\.{1,2}\/[^'"`$]+\.m?js)['"]\s*,\s*import\.meta\.url/g)].map((m) => resolve(dir, m[1])),
      // Scripts the server and the live driver start by name from the top of the repository.
      ...[...text.matchAll(/['"`](?:\$\{here\})?((?:track|live|parse|run-track|compare)\.mjs)['"`]/g)].map((m) => join(root, m[1])),
    ];
    for (const n of named) queue.push(relative(root, n).split('\\').join('/'));
  }
  return [...seen];
}

test('everything the app runs is laid out for the build', () => {
  const files = reached(['desktop/main.mjs', 'desktop/serve.mjs']);
  // The walk really went through the tracker: the server, the readers it starts, the pages' shared code.
  for (const must of ['ui/server.mjs', 'ui/jobs.mjs', 'track.mjs', 'live.mjs', 'parse.mjs', 'run-track.mjs', 'reader/locate-worker.mjs', 'reader/rec.mjs', 'review.mjs']) assert.ok(files.includes(must), `${must} was not reached`);
  for (const f of files) {
    assert.ok(existsSync(join(root, f)), `${f} is named but is not there`);
    assert.ok(inApp(f), `${f} runs in the app but the build leaves it out: add its folder or name to desktop/stage.mjs`);
  }
  assert.equal(inApp('test/desktop.test.js'), false);
  assert.equal(inApp('desktop/check.mjs'), false);
  for (const f of DESKTOP) assert.ok(existsSync(join(root, 'desktop', f)), f);
});

test('the app\'s package names the tracker\'s own packages, and starts at the desktop window', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')), desktop = JSON.parse(readFileSync(join(root, 'desktop', 'package.json'), 'utf8'));
  const app = appPackage(pkg, desktop);
  assert.deepEqual(app.dependencies, pkg.dependencies);
  assert.equal(app.name, pkg.name); // the lock file is the tracker's
  assert.equal(app.main, 'desktop/main.mjs');
  assert.equal(app.type, 'module');
});

test('the Mac app\'s name is spelled as its helper programs\' files are, or Electron does not start them', () => {
  assert.equal(builder.mac.extendInfo.CFBundleName, builder.productName.normalize('NFD'));
});

test('every carried program is pinned to one build by its checksum, under the name the app looks for', () => {
  for (const [target, t] of Object.entries(TARGETS)) {
    const platform = target.split('-')[0], bin = join('/r', 'bin');
    assert.equal(join(bin, Object.keys(t.bin).find((n) => n.startsWith('yt-dlp'))), ytDlpCommand({ bin, node: 'n', platform })[0], target);
    assert.deepEqual(Object.keys(t.bin).map((n) => n.replace(/\.exe$/, '')).sort(), ['ffmpeg', 'ffprobe', 'yt-dlp'], target);
    assert.ok(Object.keys(t.bin).every((n) => n.endsWith('.exe') === (platform === 'win32')), target);
    for (const [name, spec] of [...Object.entries(t.bin), ...Object.entries(t.licenses)]) {
      assert.match(spec.url, /^https:\/\/github\.com\/[\w-]+\/[\w-]+\/releases\/download\/[\w.]+\/[\w.-]+$/, `${target} ${name}`);
      assert.match(spec.sha256, /^[0-9a-f]{64}$/, `${target} ${name}`);
    }
  }
  assert.ok(TARGETS['darwin-arm64'] && TARGETS['win32-x64']);
});

test('what the app says outside the pages is in English and Traditional Chinese', () => {
  for (const text of ENGLISH) {
    assert.notEqual(say('zh-TW', text, { n: 2 }), say('en', text, { n: 2 }), text);
    assert.doesNotMatch(say('zh-TW', text, { n: 2 }), /\{\w+\}/, text);
  }
  assert.equal(say('en', 'Whole screen {n}', { n: 2 }), 'Whole screen 2');
  assert.equal(say('zh-TW', 'Whole screen {n}', { n: 2 }), '整個螢幕 2');
  assert.equal(say(undefined, 'Cancel'), 'Cancel');
});
