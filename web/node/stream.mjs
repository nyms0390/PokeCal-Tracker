// The little of node:stream the tracker uses: chunks handed on as they come.
import { Buffer } from 'buffer';
import { Events } from './shared.mjs';

export class Readable extends Events {
  #kept = []; #decoder = null; #ended = false; #pull = null; #taken = null;
  setEncoding(enc) { this.#decoder = new TextDecoder(enc === 'utf8' ? 'utf-8' : enc); return this; }
  on(name, f) {
    super.on(name, f);
    if (name === 'data') for (const c of this.#kept.splice(0)) f(c);
    if (name === 'end' && this.#ended) queueMicrotask(f);
    return this;
  }
  // Resolves once the chunk was taken, so that whoever makes large chunks (a video's pictures) makes no more than are read.
  push(chunk) {
    const c = this.#decoder ? this.#decoder.decode(typeof chunk === 'string' ? Buffer.from(chunk) : chunk, { stream: true }) : typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    if (this.has('data')) { this.emit('data', c); return Promise.resolve(); }
    this.#kept.push(c);
    this.#pull?.();
    return new Promise((res) => { this.#taken = res; });
  }
  end() { if (this.#ended) return; this.#ended = true; this.emit('end'); this.#pull?.(); }
  pipe(to) { this.on('data', (c) => to.write(c)); this.on('end', () => to.end()); return to; }
  async* [Symbol.asyncIterator]() {
    for (;;) {
      while (this.#kept.length) { const c = this.#kept.shift(); this.#taken?.(); yield c; }
      if (this.#ended) return;
      await new Promise((res) => { this.#pull = res; });
    }
  }
}

export class Transform extends Readable {
  #transform;
  constructor({ transform }) { super(); this.#transform = transform; }
  write(chunk) { this.#transform(chunk, null, (_err, out) => { if (out != null) this.push(out); }); return true; }
}
