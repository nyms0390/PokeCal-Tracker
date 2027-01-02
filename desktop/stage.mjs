#!/usr/bin/env node
// Lays out what goes into the desktop app, for electron-builder to wrap (desktop/builder.config.mjs):
//   desktop/build/app/        the tracker as it is in the repository (the files of TRACKER below), desktop/'s own
//                             scripts, and the packages it runs on, for one platform only
//   desktop/build/resources/  bin/ (ffmpeg, ffprobe, yt-dlp), models/, icons/, licenses/
//   node desktop/stage.mjs [<platform>-<arch>]        (default: this machine's)
// Nothing here changes the tracker: the same files run from the repository with `npm start`.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchBinaries, TARGETS } from './binaries.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const root = resolve(here, '..');
export const APP = join(here, 'build', 'app'), RESOURCES = join(here, 'build', 'resources');

// What of the repository the app runs: its folders, and every script at its top. Tests, fixtures, truths, docs and
// tools stay out.
export const TRACKER = { folders: ['profiles', 'reader', 'ui'], files: /^([\w-]+\.mjs|choose-signature\.json)$/ };
// The desktop app's own scripts that run inside it (the rest of desktop/ builds and checks it).
export const DESKTOP = ['main.mjs', 'serve.mjs', 'paths.mjs', 'texts.mjs', 'float.mjs', 'game-window.mjs', 'preload.cjs'];
// Whether a file of the repository (its path from the top, with /) is in the app.
export const inApp = (path) => TRACKER.folders.some((f) => path.startsWith(`${f}/`)) || (!path.includes('/') && TRACKER.files.test(path))
  || (path.startsWith('desktop/') && DESKTOP.includes(path.slice(8)));
// Of the pinned PokéCal, the tracker reads src/ and public/: these folders are its site's tests and tools.
const POKECAL_LEFT_OUT = ['test', 'docs', 'mcp', 'tracker', 'scripts'];

// The app's package.json: the tracker's own, with what a packaged app needs to be named and started.
export function appPackage(pkg, desktop) {
  return {
    name: pkg.name, productName: 'PokéCal Tracker', version: desktop.version, private: true, type: 'module',
    description: desktop.description, author: 'nyms', main: 'desktop/main.mjs',
    dependencies: pkg.dependencies, engines: pkg.engines,
  };
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell: process.platform === 'win32', ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} ended with ${r.status ?? r.error?.message}`);
}

async function stage(target) {
  const [platform, arch] = target.split('-');
  if (!TARGETS[target]) throw new Error(`no programs are listed for ${target} (have ${Object.keys(TARGETS).join(', ')})`);
  rmSync(APP, { recursive: true, force: true });
  mkdirSync(join(APP, 'desktop'), { recursive: true });
  for (const f of TRACKER.folders) cpSync(join(root, f), join(APP, f), { recursive: true });
  for (const f of readdirSync(root)) if (inApp(f)) cpSync(join(root, f), join(APP, f));
  for (const f of DESKTOP) cpSync(join(here, f), join(APP, 'desktop', f));
  const read = (p) => JSON.parse(readFileSync(p, 'utf8'));
  writeFileSync(join(APP, 'package.json'), `${JSON.stringify(appPackage(read(join(root, 'package.json')), read(join(here, 'package.json'))), null, 2)}\n`);
  cpSync(join(root, 'package-lock.json'), join(APP, 'package-lock.json'));
  // The packages at the versions the lock file pins. No install scripts: ONNX Runtime's only fetches GPU libraries.
  run('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: APP });

  // ONNX Runtime ships every platform's library; the app runs on one.
  const ort = join(APP, 'node_modules', 'onnxruntime-node', 'bin');
  let kept = 0;
  for (const napi of readdirSync(ort)) for (const os of readdirSync(join(ort, napi))) for (const cpu of readdirSync(join(ort, napi, os))) {
    if (os === platform && cpu === arch) kept++; else rmSync(join(ort, napi, os, cpu), { recursive: true });
  }
  if (!kept) throw new Error(`onnxruntime-node has no library for ${target}`);
  for (const f of POKECAL_LEFT_OUT) rmSync(join(APP, 'node_modules', 'pokecal', f), { recursive: true, force: true });

  await fetchBinaries(target, RESOURCES);
  // The model and the icons, by the tracker's own download code, into the app instead of the user cache.
  rmSync(join(RESOURCES, 'icons'), { recursive: true, force: true });
  run(process.execPath, [join(APP, 'reader', 'models.mjs')], { cwd: APP, shell: false, env: { ...process.env, POKECAL_MODELS: join(RESOURCES, 'models') } });
  run(process.execPath, [join(APP, 'reader', 'icons.mjs'), 'fetch'], { cwd: APP, shell: false, env: { ...process.env, POKECAL_ICONS: join(RESOURCES, 'icons') } });
  cpSync(join(here, 'NOTICE.md'), join(RESOURCES, 'licenses', 'NOTICE.md'));
  if (!existsSync(join(RESOURCES, 'models')) || readdirSync(join(RESOURCES, 'icons')).length < 100) throw new Error('the model or the icons did not arrive');
  console.log(`staged ${target}: ${APP} and ${RESOURCES}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await stage(process.argv[2] ?? `${process.platform}-${process.arch}`);
}
