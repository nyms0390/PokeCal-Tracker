#!/usr/bin/env node
// Serves the built site on this computer, to try it before it is published (npm run site).
//   node web/serve.mjs [dir, default ./site] [--port 4174]
// It sends the two headers of web/_headers, as the host does, so reading uses more than one thread here too.
import { createServer } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8' };

export function serveSite(dir) {
  return createServer((req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://localhost').pathname));
    let file = join(dir, path);
    if (file.startsWith(dir + sep) || file === dir) { if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html'); } else file = '';
    if (!file || !existsSync(file)) { res.writeHead(404).end('Not found'); return; }
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store', 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'credentialless', 'x-content-type-options': 'nosniff' });
    createReadStream(file).pipe(res);
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), port = args.includes('--port') ? Number(args[args.indexOf('--port') + 1]) : 4174;
  const dir = resolve(args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--port') ?? fileURLToPath(new URL('../site', import.meta.url)));
  serveSite(dir).listen(port, '127.0.0.1', () => console.log(`The tracker website: http://127.0.0.1:${port}/\nCtrl-C stops it.`));
}
