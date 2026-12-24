// Where the game is in a shared picture, and which screen it is: asks reader/locate-worker.mjs, which runs beside the
// app while pictures come and ends when none has come for a while. One picture is looked at at a time; one more waits,
// and a newer one takes its place, because only the newest picture says where the game is now.
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { HttpError } from './errors.mjs';

const WORKER = fileURLToPath(new URL('../reader/locate-worker.mjs', import.meta.url));
const IDLE_MS = 120_000;

export function createLocator({ worker = WORKER, idleMs = IDLE_MS } = {}) {
  let child = null, busy = null, waiting = null, n = 0, idle = null;
  const start = () => {
    child = fork(worker, [], { serialization: 'advanced', stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    const mine = child;
    mine.on('message', (m) => { if (busy?.id === m.id) { const b = busy; busy = null; b.res(m); next(); } });
    const gone = (why) => {
      if (child !== mine) return;
      child = null;
      const b = busy; busy = null;
      b?.rej(new HttpError(500, `The picture could not be looked at: ${why}`));
      next();
    };
    mine.on('error', (e) => gone(e.message));
    mine.on('exit', (code) => gone(`the finder stopped with code ${code}`));
  };
  function next() {
    clearTimeout(idle);
    if (busy) return;
    if (!waiting) { idle = setTimeout(() => { child?.kill(); child = null; }, idleMs); idle.unref?.(); return; }
    busy = waiting; waiting = null;
    if (!child) start();
    child.send({ id: busy.id, jpeg: busy.jpeg, also: busy.also, first: busy.first });
  }
  return {
    // -> { found: { area, profile } | null, guess: { area, ratio } | null }, areas as { x, y, w, h } in fractions of the
    // picture: what could be read, and the likeliest rectangle by its lines. { skipped: true } for a picture a newer
    // one overtook. `team`: the team the picture shows, as read (teamIn in reader/locate.mjs). `also`: areas to try first (the one in use), `first`: the profile to prefer among equals.
    locate(jpeg, { also = [], first = null } = {}) {
      return new Promise((res, rej) => {
        waiting?.res({ skipped: true });
        waiting = { id: ++n, jpeg, also, first, res, rej };
        next();
      }).then((m) => { if (m.error) throw new HttpError(500, `The picture could not be looked at: ${m.error}.`); return m; });
    },
    // Whoever still waits for an answer gets none: their pictures count as overtaken.
    close() {
      clearTimeout(idle);
      const c = child; child = null; c?.kill();
      for (const w of [busy, waiting]) w?.res({ skipped: true });
      busy = waiting = null;
    },
  };
}
