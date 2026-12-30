// Asks ui/review-worker.mjs what a game says of the sets. The worker starts with the first question and ends when none
// has come for a while; it answers one question after the other.
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { HttpError } from './errors.mjs';

const WORKER = fileURLToPath(new URL('./review-worker.mjs', import.meta.url));
const IDLE_MS = 120_000;

export function createReviewer({ worker = WORKER, idleMs = IDLE_MS } = {}) {
  let child = null, n = 0, idle = null;
  const waiting = new Map(); // question -> { res, rej }
  const failed = (why) => new HttpError(500, `The review could not be worked out: ${why}`);
  function start() {
    const mine = child = fork(worker, [], { serialization: 'advanced', stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    mine.on('message', ({ id, view, error }) => {
      const asked = waiting.get(id);
      waiting.delete(id);
      if (error != null) asked?.rej(failed(error)); else asked?.res(view);
      rest();
    });
    // Whoever waited gets an answer, and the next question a new worker.
    const gone = (why) => {
      if (child !== mine) return;
      child = null;
      for (const w of waiting.values()) w.rej(failed(why));
      waiting.clear();
    };
    mine.on('error', (e) => gone(e.message));
    mine.on('exit', (code) => gone(`it stopped with code ${code}`));
  }
  function rest() {
    clearTimeout(idle);
    if (waiting.size) return;
    idle = setTimeout(() => { const c = child; child = null; c?.kill(); }, idleMs);
    idle.unref?.();
  }
  return {
    // asked: { games, index, teamPaste, forms, playing } -> the view (ui/review-worker.mjs)
    review(asked) {
      clearTimeout(idle);
      return new Promise((res, rej) => {
        const id = ++n;
        waiting.set(id, { res, rej });
        if (!child) start();
        child.send({ id, ...asked });
      });
    },
    close() {
      clearTimeout(idle);
      const c = child; child = null; c?.kill();
      for (const w of waiting.values()) w.rej(failed('the app was closed'));
      waiting.clear();
    },
  };
}
