#!/usr/bin/env node
// Tries a built desktop app the way a person would meet it: starts the packaged program, waits for its window, and
// asks its own pages' server to do the work that needs what the app carries.
//   node desktop/check.mjs [--app <program>] [--video <file> --profile <name> --turns <n>] [--out <result.json>]
// Checked: the window shows the Import page; the capture list answers (ffmpeg starts); a video is read to the end
// (ffmpeg, ffprobe, ONNX Runtime, the model, and the icons for a profile that has them) without anything being
// downloaded into the user cache; yt-dlp starts and finds ffmpeg and a JavaScript runtime; closing the window ends
// the server. Without --video, a test picture made with the app's own ffmpeg is read: it holds no battle, and that
// the reader gets through it is the check. Not checked: a YouTube download, a capture device, sharing a window.
import { _electron } from 'playwright-core';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cacheDir } from '../reader/models.mjs';
import { serverEnv, ytDlpCommand } from './paths.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const args = process.argv.slice(2);
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);

// The program electron-builder left in desktop/dist for this machine.
function builtApp() {
  const dist = join(here, 'dist');
  const dirs = existsSync(dist) ? readdirSync(dist).filter((d) => /unpacked$|^mac/.test(d)) : [];
  for (const d of dirs) {
    if (process.platform === 'darwin') { const app = readdirSync(join(dist, d)).find((f) => f.endsWith('.app')); if (app) return join(dist, d, app, 'Contents', 'MacOS', app.replace(/\.app$/, '')); }
    const exe = readdirSync(join(dist, d)).find((f) => (process.platform === 'win32' ? /\.exe$/.test(f) && !/^Uninstall/.test(f) : statSync(join(dist, d, f)).isFile() && !/\.|^chrome|LICENSE/.test(f)));
    if (exe) return join(dist, d, exe);
  }
  throw new Error(`no built app in ${dist}; build one with "npm run dist" in desktop/`);
}

const program = resolve(opt('--app', null) ?? builtApp());
const resources = process.platform === 'darwin' ? resolve(dirname(program), '..', 'Resources') : join(dirname(program), 'resources');
const result = { program, platform: `${process.platform}-${process.arch}`, checks: {} };
const failures = [];
const check = (name, ok, detail) => { result.checks[name] = { ok: !!ok, ...(detail !== undefined ? { detail } : {}) }; if (!ok) failures.push(name); console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail !== undefined ? `: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`); };

const data = mkdtempSync(join(tmpdir(), 'pokecal-desktop-'));
const cache = cacheDir(), cached = (f) => existsSync(join(cache, f));
const before = { models: cached('models'), icons: cached('icons') };
const env = serverEnv(process.env, { resources });
const bin = join(resources, 'bin'), exe = (n) => join(bin, process.platform === 'win32' ? `${n}.exe` : n);

check('carries ffmpeg, ffprobe and yt-dlp', ['ffmpeg', 'ffprobe', 'yt-dlp'].every((n) => existsSync(exe(n))));
check('carries the model', existsSync(join(resources, 'models')) && readdirSync(join(resources, 'models')).some((f) => f.endsWith('.onnx')));
check('carries the icons', existsSync(join(resources, 'icons')) && readdirSync(join(resources, 'icons')).length, existsSync(join(resources, 'icons')) ? readdirSync(join(resources, 'icons')).length : 0);

let video = opt('--video', null);
const profile = opt('--profile', 'player-zh'); // a profile with icons, so the icon library is loaded too
if (!video) {
  video = join(data, 'test-picture.mp4');
  const made = spawnSync(exe('ffmpeg'), ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=s=1280x720:r=10', '-t', '8', '-pix_fmt', 'yuv420p', video], { encoding: 'utf8' });
  check('its ffmpeg makes a video', made.status === 0 && existsSync(video), made.stderr?.trim() || undefined);
}

const app = await _electron.launch({ executablePath: program, args: [`--user-data-dir=${data}`, ...(process.platform === 'linux' && process.getuid?.() === 0 ? ['--no-sandbox'] : [])], timeout: 120_000 });
let origin = null;
try {
  const page = await app.firstWindow({ timeout: 120_000 });
  await page.waitForLoadState('domcontentloaded');
  origin = new URL(page.url()).origin;
  check('the window shows the Import page', /PokéCal Tracker/.test(await page.title()) && await page.locator('[data-source-line]').count() === 1, await page.title());
  check('a page may copy to the clipboard', await page.evaluate(() => navigator.clipboard.writeText('PokéCal').then(() => true, (e) => e.message)) === true);
  // The page can open the see-through window for the overlay, which stays hidden until there is a game to stand on.
  check('the overlay\'s floating window opens', await page.evaluate(async () => {
    if (typeof window.pokecalFloat?.place !== 'function') return 'no pokecalFloat';
    const w = window.open('./floating.html', window.pokecalFloat.name);
    for (let i = 0; i < 50 && !w?.document.documentElement.classList.contains('overlay-floats'); i++) await new Promise((r) => setTimeout(r, 100));
    const ok = w?.document.documentElement.classList.contains('overlay-floats');
    w?.close();
    return ok;
  }) === true);
  const api = async (path, init) => { const r = await fetch(origin + path, init); return { status: r.status, body: await r.json().catch(() => null) }; };

  const profiles = await api('/api/profiles');
  check('the server answers', profiles.status === 200 && profiles.body.length >= 3, profiles.body?.map((p) => p.name));
  const captures = await api('/api/captures');
  check('the capture list answers', captures.status === 200 || !/ffmpeg is not installed/.test(captures.body?.error ?? ''), captures.status === 200 ? captures.body.map((c) => c.label) : captures.body?.error);

  const made = await api('/api/import/video', { method: 'POST', body: JSON.stringify({ path: video, profile }) });
  check('a video is taken', made.status === 201, made.body?.error);
  if (made.status === 201) {
    const { id } = made.body, end = Date.now() + Number(opt('--read-minutes', 10)) * 60_000;
    let s;
    do { await new Promise((r) => setTimeout(r, 500)); s = (await api(`/api/logs/${encodeURIComponent(id)}`)).body; } while (!['done', 'failed'].includes(s?.state) && Date.now() < end);
    const turns = (s?.events ?? []).filter((e) => e.type === 'turn').length;
    check('the video is read to the end', s?.state === 'done', s?.state === 'done' ? `${s.games?.length ?? 0} game(s), ${turns} turn(s)` : s?.message ?? s?.state);
    const ocr = join(data, 'sessions', id, 'ocr.jsonl');
    check('the reader wrote its readings', existsSync(ocr) && readFileSync(ocr, 'utf8').trim().split('\n').length > 1);
    if (opt('--turns', null) != null) check(`the video gives at least ${opt('--turns')} turns`, turns >= Number(opt('--turns')), turns);
  }
  // Says something only where the cache was empty before, as on a fresh build machine.
  if (!before.models || !before.icons) check('nothing was downloaded into the user cache', before.models === cached('models') && before.icons === cached('icons'), cache);

  const yt = spawnSync(...((c) => [c[0], [...c.slice(1), '-v']])(ytDlpCommand({ bin, node: program })), { env, encoding: 'utf8', timeout: 120_000 });
  const said = `${yt.stdout}\n${yt.stderr}`;
  check('yt-dlp starts', /yt-dlp version/.test(said), said.match(/yt-dlp version \S+/)?.[0] ?? (yt.error?.message || said.slice(0, 300)));
  check('yt-dlp finds the app as its JavaScript runtime', /JS runtimes: node-\d/.test(said), said.match(/JS runtimes: .*/)?.[0]);
  check('yt-dlp finds the app\'s ffmpeg', /exe versions: .*ffmpeg \S+.*ffprobe \S+/.test(said), said.match(/exe versions: .*/)?.[0]);
} finally {
  await app.close().catch(() => {});
}
if (origin) {
  let gone = false;
  for (let i = 0; i < 40 && !gone; i++) { gone = await fetch(`${origin}/api/profiles`).then(() => false, () => true); if (!gone) await new Promise((r) => setTimeout(r, 250)); }
  check('closing the window ends the server', gone);
}
try { rmSync(data, { recursive: true, force: true }); } catch { /* Windows may still hold a file */ }

result.ok = failures.length === 0;
if (opt('--out', null)) writeFileSync(opt('--out'), `${JSON.stringify(result, null, 2)}\n`);
console.log(result.ok ? 'The built app passed every check.' : `Failed: ${failures.join('; ')}`);
process.exit(result.ok ? 0 : 1);
