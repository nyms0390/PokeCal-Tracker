#!/usr/bin/env node
// Builds the tracker as a website with no server: a folder of files any static host can publish (npm run build:site).
//   node web/build.mjs [outdir, default ./site] [--no-model]
// The pages are the app's own (ui/public/), and so is everything behind them: ui/server.mjs, parse.mjs, review.mjs,
// live.mjs and track.mjs are bundled as they are, with web/node/ standing in for Node's modules. Nothing here holds
// tracker logic. --no-model leaves out the reading model (21 MB, downloaded as the reader downloads it): the site then
// opens saved battles but cannot read a shared window.
import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { POKECAL_DIR } from '../pokecal.mjs';
import { FILES } from './models.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const web = join(root, 'web');
const rel = (file) => relative(root, file).split(sep).join('/');

// Node's modules and the two files that only make sense on a computer go to their stand-ins; a file's own address
// (import.meta.url) becomes the path it has on the site, so that it finds its neighbours as it does on disk.
const standIns = {
  name: 'stand-ins',
  setup(b) {
    b.onResolve({ filter: /^node:/ }, (a) => ({ path: join(web, 'node', `${a.path.slice(5).replace('/', '-')}.mjs`) }));
    b.onResolve({ filter: /^onnxruntime-node$/ }, () => ({ path: join(web, 'ort.mjs') }));
    b.onResolve({ filter: /\/ort\/ort\.wasm\.min\.mjs$/ }, () => ({ path: './ort/ort.wasm.min.mjs', external: true }));
    b.onResolve({ filter: /models\.mjs$/ }, (a) => (resolve(a.resolveDir, a.path) === join(root, 'reader', 'models.mjs') ? { path: join(web, 'models.mjs') } : null));
    b.onLoad({ filter: /\.m?js$/ }, (a) => {
      if (a.path.includes(`${sep}node_modules${sep}`) || !a.path.startsWith(root)) return null;
      const source = readFileSync(a.path, 'utf8');
      if (!source.includes('import.meta')) return null;
      return { loader: 'js', contents: source
        .replaceAll("import.meta.resolve('pokecal/package.json')", JSON.stringify('file:///app/node_modules/pokecal/package.json'))
        .replaceAll('import.meta.url', JSON.stringify(`file:///app/${rel(a.path)}`)) };
    });
  },
};
const common = { bundle: true, format: 'esm', platform: 'browser', target: 'es2022', logLevel: 'warning', plugins: [standIns], logOverride: { 'unsupported-dynamic-import': 'silent' } };

// A script Node runs as a process of its own, as a function that gets its own `process`, console and timers
// (web/node/child_process.mjs calls it), because it can run many times in one page.
async function script(file) {
  const { outputFiles: [{ text }] } = await build({ ...common, entryPoints: [join(root, file)], format: 'iife', write: false,
    banner: { js: 'export default function (process, console, setTimeout, setInterval, clearTimeout, clearInterval) {' }, footer: { js: '}' } });
  return text;
}

export async function buildSite(out, { model = true, log = console.log } = {}) {
  // The folder is emptied first, so it has to be an earlier build or empty: a mistyped path is not wiped.
  if (existsSync(out) && readdirSync(out).length && !existsSync(join(out, 'files.json'))) throw new Error(`${out} holds files that are not a built site. Give an empty folder or a new name.`);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });

  // ---------- the pages, at the addresses the app serves them (STATIC in ui/server.mjs) ----------
  const routes = new Function(`return ${readFileSync(join(root, 'ui/server.mjs'), 'utf8').match(/^const STATIC = (\{.*\});$/m)[1]}`)();
  for (const [route, file] of Object.entries(routes)) {
    if (route === '/') continue;
    const to = join(out, route);
    mkdirSync(dirname(to), { recursive: true });
    let text = readFileSync(join(root, 'ui', file), 'utf8');
    // The page's calls go to the app in a worker: web.js has to run before the page's own script.
    if (route.endsWith('.html')) text = text.replace(/(<script type="module")/, '<script type="module" blocking="render" src="./web.js"></script>\n$1');
    writeFileSync(to, text);
  }
  for (const file of ['web.js', 'import-page.mjs', 'app-texts.mjs', '_headers']) cpSync(join(web, file), join(out, file));

  // ---------- the app, the reader and the finder ----------
  const scripts = { 'script:parse.mjs': await script('parse.mjs'), 'script:live.mjs': await script('live.mjs') };
  const withScripts = { name: 'scripts', setup(b) {
    b.onResolve({ filter: /^script:/ }, (a) => ({ path: a.path, namespace: 'script' }));
    b.onLoad({ filter: /.*/, namespace: 'script' }, (a) => ({ contents: scripts[a.path], loader: 'js' }));
  } };
  await build({ ...common, plugins: [withScripts, standIns], outdir: out, minify: true,
    entryPoints: { app: join(web, 'app.mjs'), 'app.worker': join(web, 'app.worker.js'), 'parser.worker': join(web, 'parser.worker.js'), 'reader.worker': join(web, 'reader.worker.js'), 'locate.worker': join(web, 'locate.worker.js'), 'review.worker': join(web, 'review.worker.js') } });

  // ---------- the files the code reads from disk, under app/ ----------
  const files = [];
  const add = (from, as) => { cpSync(from, join(out, as)); files.push(as); };
  mkdirSync(join(out, 'app'), { recursive: true });
  for (const f of readdirSync(join(root, 'profiles')).filter((f) => f.endsWith('.json'))) add(join(root, 'profiles', f), `app/profiles/${f}`);
  add(join(root, 'choose-signature.json'), 'app/choose-signature.json');
  for (const folder of ['web', 'mcp-catalogs']) for (const name of ['pokemon', 'moves', 'items', 'abilities']) add(join(POKECAL_DIR, 'public', folder, `${name}.json`), `app/node_modules/pokecal/public/${folder}/${name}.json`);
  // The notices that go with the catalogs' third-party data.
  cpSync(join(POKECAL_DIR, 'THIRD_PARTY_NOTICES.md'), join(out, 'THIRD_PARTY_NOTICES.md'));
  // PokéCal's own modules that the app loads by path (names in Chinese, sprite ids): served, not read.
  cpSync(join(POKECAL_DIR, 'src'), join(out, 'app/node_modules/pokecal/src'), { recursive: true });

  // ---------- the reading model and its runtime ----------
  if (model) {
    const { modelFiles } = await import('../reader/models.mjs');
    const got = await modelFiles(undefined, { log });
    add(got.dict, FILES.dict);
    mkdirSync(dirname(join(out, FILES.model)), { recursive: true });
    cpSync(got.model, join(out, FILES.model));
    const ort = join(dirname(fileURLToPath(import.meta.resolve('onnxruntime-web'))), '');
    for (const f of ['ort.wasm.min.mjs', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']) { mkdirSync(join(out, 'ort'), { recursive: true }); cpSync(join(ort, f), join(out, 'ort', f)); }
  }
  writeFileSync(join(out, 'files.json'), JSON.stringify(files));
  log(`site: built in ${out}${model ? '' : ' (without the reading model)'}`);
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  await buildSite(resolve(args.find((a) => !a.startsWith('--')) ?? join(root, 'site')), { model: !args.includes('--no-model') });
}
