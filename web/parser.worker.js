// Works out turn logs (parse.mjs) in a worker of its own: the thread the app runs in also takes the pictures of a
// shared window, and what holds it up is not seen. web/parser.mjs is the app's side. It stays for the next run, so the
// catalogs are fetched once.
import './node/globals.mjs';
import { T } from './node/shared.mjs';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from './node/fs.mjs';
import { dirname } from './node/path.mjs';
import { spawn } from './node/child_process.mjs';
import { loadFiles } from './static.mjs';
import parse from 'script:parse.mjs';

T.scripts['parse.mjs'] = parse;
const RUN = '/run'; // the app's files are not this worker's: a run gets copies here, at the same paths
const text = (e) => `${e?.name ?? 'Error'}: ${e?.message ?? e}\n`;

async function run({ argv, files, paths }) {
  const here = (a) => (paths.includes(a) ? RUN + a : a);
  try {
    for (const p of paths) mkdirSync(dirname(here(p)), { recursive: true });
    for (const [p, data] of files) writeFileSync(here(p), data);
    const given = new Set(files.map(([f]) => T.files.get(here(f)))); // as they came: what is written over one is another entry
    let err = '';
    const child = spawn(process.execPath, argv.map(here));
    child.stderr.on('data', (d) => { err += d; });
    const code = await new Promise((res) => { child.on('close', res); });
    const made = [...T.files].filter(([p, entry]) => p.startsWith(`${RUN}/`) && !given.has(entry)).map(([p]) => [p.slice(RUN.length), Uint8Array.from(readFileSync(p))]);
    return { code, err, files: made };
  } finally { rmSync(RUN, { recursive: true, force: true }); }
}

// One run after the other, the first once the catalogs are there.
let last = null;
self.onmessage = ({ data: { id, base, ...asked } }) => {
  if (!last) { T.base = base; last = loadFiles(); }
  const mine = last.then(() => run(asked));
  last = last.then(() => mine.catch(() => {}));
  mine.then((made) => postMessage({ id, ...made }, made.files.map(([, data]) => data.buffer)), (e) => postMessage({ id, failed: text(e) }));
};
