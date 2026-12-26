// node:http's server as far as ui/server.mjs uses it. It listens on no port: `handle` takes a request and gives the
// answer the app's pages would get, and `open` takes the one request that is answered with a stream that does not end
// (the pictures of a shared window, for the reader).
import { Buffer } from 'buffer';

export function createServer(answer) {
  const closing = [];
  const request = ({ method = 'GET', url, body = null }) => {
    const on = {};
    const req = {
      method, url, headers: { host: 'localhost' }, destroy() {},
      on(what, f) { on[what] = f; if (what === 'end') queueMicrotask(() => { if (body?.length) on.data?.(Buffer.from(body)); on.end(); }); return req; },
    };
    return req;
  };
  return {
    on(what, f) { if (what === 'close') closing.push(f); return this; },
    address: () => ({ port: 80 }),
    close(done) { for (const f of closing) f(); done?.(); },
    // { method, url, body: bytes | null } -> { status, type, body: text }
    handle: (asked) => new Promise((res) => {
      let status = 200, headers = {};
      answer(request(asked), { writeHead(s, h) { status = s; headers = h; }, end(data) { res({ status, type: headers['content-type'], body: String(data ?? '') }); } });
    }),
    // -> a function that ends the stream. `onChunk` gets each piece the app writes; `onEnd` is told when the app ends it.
    open(url, onChunk, onEnd = () => {}) {
      const gone = [];
      answer(request({ url }), { writeHead() {}, flushHeaders() {}, write(chunk) { onChunk(chunk); return true; }, end() { onEnd(); }, on(what, f) { if (what === 'close') gone.push(f); return this; } });
      return () => { for (const f of gone) f(); };
    },
  };
}
