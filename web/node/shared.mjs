// What the stand-ins for Node's modules share. A script that runs as a process of its own in Node (parse.mjs,
// live.mjs) is built with its own copy of these modules, and all copies must see one set of files and processes.
export const T = (globalThis.__tracker ??= {
  base: '', // the site's address, with "/" at the end: /app/x is served at <base>app/x
  files: new Map(), folders: new Set(['/']), mounts: [], open: new Map(),
  scripts: {}, // 'parse.mjs' -> the script as a function, for one that runs in this thread
  workers: {}, // 'track.mjs' -> the file of the worker that runs it
  programs: {}, // 'ffmpeg', or a script that is run some other way ('parse.mjs') -> what stands in for it here
  children: new Map(), nextPid: 2,
  said: [], // the last lines the scripts wrote for a person at a terminal (their stderr), newest last
  openUrl: null, // (url, onPicture) -> close: the stream of a shared window's pictures, where the app runs
});

export class Events {
  #on = new Map();
  on(name, f) { this.#on.set(name, [...(this.#on.get(name) ?? []), f]); return this; }
  once(name, f) { const g = (...a) => { this.off(name, g); f(...a); }; return this.on(name, g); }
  off(name, f) { this.#on.set(name, (this.#on.get(name) ?? []).filter((g) => g !== f)); return this; }
  has(name) { return (this.#on.get(name) ?? []).length > 0; }
  emit(name, ...args) { for (const f of this.#on.get(name) ?? []) f(...args); }
}

// process.exit() throws this, so that nothing after it runs.
export class Exit extends Error { constructor(code) { super(`exit ${code}`); this.name = 'Exit'; this.code = code; } }
export const isExit = (e) => e?.name === 'Exit';

// Keeps what a script said went wrong or how it did: there is no terminal to look at.
export function said(who, text) {
  // A line a script passes on from one it started is kept once, under the first name.
  for (const line of String(text).split('\n')) if (line.trim() && !T.said.at(-1)?.endsWith(`: ${line.trimEnd()}`)) T.said.push(`${who}: ${line.trimEnd()}`);
  T.said.splice(0, T.said.length - 300);
}
