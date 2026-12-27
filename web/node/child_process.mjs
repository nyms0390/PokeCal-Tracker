// The processes the tracker starts, in a browser. What Node runs as a script of its own runs here either in this thread
// (T.scripts: live.mjs, as a function that gets its own `process`) or in a worker (T.workers: track.mjs, the finder), and
// ffmpeg, ffprobe and the parser (web/parser.mjs) are what T.programs puts in their place. A child has the parts of
// Node's that the tracker uses: stdin.end(), stdout and stderr, 'close', kill().
import { Buffer } from 'buffer';
import { T, Events, Exit, isExit, said } from './shared.mjs';
import { Readable } from './stream.mjs';

// The page's own timers, also where this module is part of a script that was given its own.
const { setTimeout, setInterval, clearTimeout, clearInterval } = globalThis;
const base = (path) => String(path).split('/').at(-1);
const missing = (name) => Object.assign(new Error(`spawn ${name} ENOENT`), { code: 'ENOENT' });
const text = (s) => (typeof s === 'string' ? Buffer.from(s) : s);

function newChild() {
  const child = Object.assign(new Events(), {
    pid: T.nextPid++, ppid: process.pid, exitCode: null, signalCode: null, killed: false,
    stdout: new Readable(), stderr: new Readable(),
    stdin: Object.assign(new Events(), { ended: false, chunks: [], write(c, done) { child.stdin.chunks.push(text(c)); done?.(); return true; }, end(c) { if (c) child.stdin.chunks.push(text(c)); if (child.stdin.ended) return; child.stdin.ended = true; child.stdin.emit('ended'); } }),
    kill(signal = 'SIGTERM') { child.killed = true; child.signal?.(signal); return true; },
    unref() {},
  });
  T.children.set(child.pid, child);
  child.finish = (code, signal = null) => {
    if (!T.children.delete(child.pid)) return;
    child.exitCode = code; child.signalCode = signal;
    child.stdout.end(); child.stderr.end();
    child.emit('exit', code, signal); child.emit('close', code, signal);
  };
  return child;
}

// A script in this thread. Its timers are its own, so that they end with it, and it lives while it has one or a child.
function runScript(child, script, argv) {
  const timers = new Set();
  let done = false;
  const finish = (code, signal) => { if (done) return; done = true; for (const t of timers) { clearTimeout(t.id); clearInterval(t.id); } child.finish(code, signal); };
  const guard = (f, args) => { try { f(...args); } catch (e) { if (!isExit(e)) throw e; } };
  const timer = (set, once) => (f, ms, ...args) => { const t = { ref: true, unref() { t.ref = false; return t; } }; t.id = set(() => { if (once) timers.delete(t); if (!done) guard(f, args); }, ms); timers.add(t); return t; };
  const clear = (t) => { if (t == null) return; clearTimeout(t.id ?? t); clearInterval(t.id ?? t); timers.delete(t); };
  const mine = Object.assign(new Events(), {
    argv: ['node', ...argv], env: {}, platform: 'browser', pid: child.pid, execPath: 'node', exitCode: undefined,
    stdin: Object.assign(new Events(), { resume() { return this; }, unref() {} }),
    stdout: Object.assign(new Events(), { write: (s) => { child.stdout.push(text(s)); return true; } }),
    stderr: { write: (s) => { if (!T.children.get(child.pid)?.quiet) said(base(argv[0]), s); child.stderr.push(text(s)); return true; } },
    cpuUsage: () => ({ user: 0, system: 0 }),
    kill: (...a) => process.kill(...a),
    exit(code = 0) { finish(code); throw new Exit(code); },
  });
  // What it prints for a person at a terminal has no reader here; what it says went wrong is kept.
  const says = { log() {}, info() {}, warn: (...a) => mine.stderr.write(`${a.join(' ')}\n`), error: (...a) => mine.stderr.write(`${a.join(' ')}\n`) };
  child.stdin.on('ended', () => mine.stdin.emit('end'));
  child.signal = (signal) => { if (signal !== 'SIGKILL' && mine.has(signal)) guard(() => mine.emit(signal), []); else finish(null, signal); };
  setTimeout(() => {
    if (done) return;
    try { script(mine, says, timer(setTimeout, true), timer(setInterval, false), clear, clear); } catch (e) {
      if (!isExit(e)) { mine.stderr.write(`${e?.name ?? 'Error'}: ${e?.message ?? e}\n`); finish(1); }
      return;
    }
    const busy = [...timers].some((t) => t.ref) || [...T.children.values()].some((c) => c.ppid === child.pid);
    if (!busy) finish(mine.exitCode ?? 0);
  }, 0);
}

// A script in a worker of its own (web/script-worker.mjs is its side of this).
function runWorker(child, file, argv) {
  const worker = new Worker(new URL(file, T.base), { type: 'module', name: file });
  let close = null;
  const end = (code, signal) => { close?.(); worker.terminate(); child.finish(code, signal); };
  worker.onerror = (e) => { child.stderr.push(text(`Error: ${e.message ?? 'the worker could not start'}\n`)); end(1); };
  worker.onmessage = ({ data: m }) => {
    if (m.out != null) child.stdout.push(text(m.out));
    else if (m.err != null) { said(file, m.err); child.stderr.push(text(m.err)); }
    else if (m.message !== undefined) child.emit('message', m.message);
    else if (m.exit !== undefined) end(m.exit, null);
    else if (m.open) close ??= T.openUrl?.(m.open, (jpeg) => worker.postMessage({ picture: jpeg }));
  };
  worker.postMessage({ start: { argv, base: T.base } });
  child.stdin.on('ended', () => worker.postMessage({ stdinEnd: true }));
  child.send = (message) => worker.postMessage({ message });
  child.signal = (signal) => { if (signal === 'SIGKILL') end(null, signal); else worker.postMessage({ signal }); };
}

// What stands in for a program: `run(args, { input, out, err, stopped })` -> its exit code.
function runProgram(child, name, run, args) {
  const stop = new AbortController();
  const input = new Promise((res) => { if (child.stdin.ended) res(Buffer.concat(child.stdin.chunks)); else child.stdin.on('ended', () => res(Buffer.concat(child.stdin.chunks))); });
  child.signal = (signal) => { stop.abort(); child.finish(null, signal); };
  const err = (s) => { said(name, s); child.stderr.push(text(s)); };
  Promise.resolve().then(() => run(args, { input, out: (chunk) => child.stdout.push(chunk), err, stopped: stop.signal }))
    .then((code) => child.finish(code ?? 0), (e) => { err(`${e.message}\n`); child.finish(1); });
}

export function spawn(name, args = [], options = {}) {
  const child = newChild();
  // What it says went wrong is its starter's to say, where Node would let it write to the same place.
  if (options.stdio?.[2] === 'inherit') child.stderr.on('data', (d) => process.stderr.write(d));
  const script = name === process.execPath ? base(args[0]) : null;
  if (script && T.scripts[script]) runScript(child, T.scripts[script], args);
  else if (script && T.workers[script]) runWorker(child, T.workers[script], args);
  else if (T.programs[script ?? name]) runProgram(child, script ?? name, T.programs[script ?? name], args);
  else { child.signal = () => {}; setTimeout(() => { T.children.delete(child.pid); child.emit('error', missing(script ?? name)); }, 0); }
  return child;
}
export const fork = (file, args = [], options = {}) => spawn(process.execPath, [file, ...args], { stdio: options.stdio?.slice(0, 3) });

export function execFile(name, args, options, done = options) {
  const child = spawn(name, args);
  child.ppid = process.pid;
  let out = '', err = '';
  child.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
  child.stderr.setEncoding('utf8').on('data', (d) => { err += d; });
  child.on('error', (e) => done(e, out, err));
  child.on('close', (code, signal) => done(code ? Object.assign(new Error(`Command failed: ${name}\n${err}`), { code, killed: child.killed, signal }) : null, out, err));
  return child;
}
export const spawnSync = (name) => ({ status: 1, stdout: '', stderr: '', error: missing(name) });
