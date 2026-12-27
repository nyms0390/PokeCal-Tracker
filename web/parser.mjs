// The app's side of the worker that works out turn logs (web/parser.worker.js): a run gets copies of the files its
// arguments name, and the files it wrote are put in their places here when it is done.
import { T } from './node/shared.mjs';
import { existsSync, readFileSync, writeFileSync } from './node/fs.mjs';

// startWorker: () -> a Worker. -> { run: what stands in for the script (web/node/child_process.mjs), close }
export function createParser(startWorker) {
  let worker = null, asked = 0;
  const waiting = new Map(); // run -> { res, rej }
  const drop = () => { worker?.terminate(); worker = null; };
  function start() {
    worker = startWorker();
    worker.onmessage = ({ data: { id, ...made } }) => { waiting.get(id)?.res(made); waiting.delete(id); };
    // One that could not start or fell over is not asked again: the next run gets a new one.
    worker.onerror = (e) => { drop(); for (const w of waiting.values()) w.rej(new Error(e.message ?? 'the parser could not start')); waiting.clear(); };
  }
  return {
    async run(argv, { err, stopped }) {
      if (!worker) start();
      const paths = argv.slice(1).filter((a) => a.startsWith('/')), id = ++asked;
      const files = paths.filter((p) => existsSync(p)).map((p) => [p, Uint8Array.from(readFileSync(p))]);
      const done = new Promise((res, rej) => { waiting.set(id, { res, rej }); });
      stopped.addEventListener('abort', () => { if (waiting.delete(id) && !waiting.size) drop(); });
      worker.postMessage({ id, base: T.base, argv, paths, files }, files.map(([, data]) => data.buffer));
      const made = await done;
      if (made.failed) { drop(); throw new Error(made.failed.trim()); }
      if (made.err) err(made.err);
      for (const [p, data] of made.files) writeFileSync(p, data);
      return made.code;
    },
    close: drop,
  };
}
