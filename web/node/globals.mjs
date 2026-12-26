// What Node gives every module and a browser does not. Loaded first by each worker of the site.
import { Buffer } from 'buffer';
import { Events, Exit } from './shared.mjs';

class Input extends Events { resume() { return this; } unref() { return this; } }
const line = (text) => { console.info(String(text).trimEnd()); return true; };

export const process = Object.assign(new Events(), {
  argv: ['node'], env: {}, platform: 'browser', pid: 1, execPath: 'node', exitCode: undefined,
  stdin: new Input(), stdout: Object.assign(new Events(), { write: line }), stderr: { write: line },
  cpuUsage: () => ({ user: 0, system: 0 }),
  exit(code = 0) { throw new Exit(code); },
  // A process and all it started, as the app stops a job (ui/jobs.mjs): a negative id names the group.
  kill(pid, signal = 'SIGTERM') {
    const T = globalThis.__tracker, child = T.children.get(Math.abs(pid));
    if (!child) throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
    if (signal === 0) return true;
    if (pid < 0) for (const c of [...T.children.values()]) if (c.ppid === child.pid) process.kill(-c.pid, signal);
    child.kill(signal);
    return true;
  },
});
globalThis.Buffer ??= Buffer;
globalThis.process ??= process;
// Node's timers can be let go of (`setTimeout(…).unref()`); a browser's are numbers.
Number.prototype.unref ??= function unref() { return this; }; // eslint-disable-line no-extend-native
