// A worker's side of a script that runs as a process of its own in Node (web/node/child_process.mjs is the other):
// its arguments, what it prints, the end of its input, and how it ends.
import './node/globals.mjs';
import { T, isExit } from './node/shared.mjs';
import { flush, mkdirSync, mount } from './node/fs.mjs';
import { dirname } from './node/path.mjs';
import { loadFiles } from './static.mjs';
import { takePicture } from './pictures.mjs';

// run: starts the script. stays: it goes on after `run` (it answers messages) until its starter ends it.
export function serve(run, { stays = false } = {}) {
  const { process } = globalThis;
  const end = async (code) => { await flush().catch(() => {}); postMessage({ exit: code }); };
  const failed = (e) => { if (isExit(e)) return end(e.code); postMessage({ err: `${e?.name ?? 'Error'}: ${e?.message ?? e}\n` }); return end(1); };
  self.addEventListener('unhandledrejection', (e) => { e.preventDefault(); failed(e.reason); });
  // What its starter sends while the script is still loading waits until it listens.
  let started = null;
  self.onmessage = async ({ data: m }) => {
    try {
      if (m.picture) { takePicture(m.picture); return; }
      if (!m.start) await started;
      if (m.stdinEnd) process.stdin.emit('end');
      else if (m.signal) { if (process.has(m.signal)) process.emit(m.signal); else await end(null); }
      else if (m.message !== undefined) process.emit('message', m.message);
      else if (m.start) {
        T.base = m.start.base;
        process.argv = ['node', ...m.start.argv];
        process.stdout.write = (s) => { postMessage({ out: String(s) }); return true; };
        process.stderr.write = (s) => { postMessage({ err: String(s) }); return true; };
        process.send = (message) => postMessage({ message });
        let go;
        started = new Promise((res) => { go = res; });
        await Promise.all([loadFiles(), mount('/cache')]);
        // The app's folders are not this worker's: a file the script is told to write (the reader's first picture, for
        // a person to look at) has a folder here, and stays here.
        for (const a of m.start.argv.slice(1)) if (a.startsWith('/')) mkdirSync(dirname(a), { recursive: true });
        if (stays) { await run(); go(); return; }
        // A script that runs to its end is listening from its first line on.
        go();
        await run();
        if (!stays) await end(process.exitCode ?? 0);
      }
    } catch (e) { await failed(e); }
  };
}
