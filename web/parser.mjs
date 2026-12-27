// The app's side of the worker that works out turn logs (web/parser.worker.js): a run gets copies of the files its
// arguments name, and the files it wrote are put in their places here when it is done.
import { T } from './node/shared.mjs';
import { existsSync, readFileSync, writeFileSync } from './node/fs.mjs';

// startWorker: () -> a Worker, started at once: it fetches what it needs while the page opens, not at the first run.
// -> { run: what stands in for the script (web/node/child_process.mjs), close }
export function createParser(startWorker) {
  let worker = null, asked = 0;
  const waiting = new Map(); // run -> { res, rej }
  // Every run that waits for the worker ends with it.
  function drop(why) {
    worker?.terminate(); worker = null;
    for (const w of waiting.values()) w.rej(new Error(`Error: ${why}`));
    waiting.clear();
  }
  function start() {
    worker = startWorker();
    worker.onmessage = ({ data: { id, failed, ...made } }) => {
      // One that could not start or fell over is not asked again: the next run gets a new one.
      if (failed) { drop(failed); return; }
      waiting.get(id)?.res(made); waiting.delete(id);
    };
    worker.onerror = (e) => drop(e.message || 'the parser could not be loaded');
    worker.postMessage({ base: T.base });
  }
  start();
  return {
    async run(argv, { err, stopped }) {
      if (!worker) start();
      const paths = argv.slice(1).filter((a) => a.startsWith('/')), id = ++asked;
      const files = paths.filter((p) => existsSync(p)).map((p) => [p, Uint8Array.from(readFileSync(p))]);
      const done = new Promise((res, rej) => { waiting.set(id, { res, rej }); });
      stopped.addEventListener('abort', () => { if (waiting.delete(id) && !waiting.size) drop('stopped'); });
      worker.postMessage({ id, argv, paths, files }, files.map(([, data]) => data.buffer));
      const made = await done;
      if (made.err) err(made.err);
      for (const [p, data] of made.files) writeFileSync(p, data);
      return made.code;
    },
    close: () => drop('closed'),
  };
}
