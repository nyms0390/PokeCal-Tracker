#!/usr/bin/env node
// The tracker's server (ui/server.mjs) as the desktop app runs it: a process of its own beside the window, started by
// desktop/main.mjs with the environment of desktop/paths.mjs.
//   node desktop/serve.mjs --sessions <dir> [--port N]
// It tells the app which port it took ({ port } over the channel it was started with) and ends, stopping every read
// and capture first, when the app asks ('stop') or is gone.
import { createApp } from '../ui/server.mjs';
import { PORT, ytDlpCommand } from './paths.mjs';

const args = process.argv.slice(2);
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const sessionsDir = opt('--sessions');
if (!sessionsDir) { console.error('serve: --sessions <dir> is required'); process.exit(1); }

const server = createApp({ sessionsDir, ytDlp: ytDlpCommand({ bin: process.env.POKECAL_BIN, node: process.execPath }) });
const listen = (port) => new Promise((res, rej) => { server.once('error', rej); server.listen(port, '127.0.0.1', () => { server.off('error', rej); res(); }); });
// Another program on the app's port costs what the pages remember for this run, not the run.
await listen(Number(opt('--port', PORT))).catch((e) => { if (e.code !== 'EADDRINUSE') throw e; return listen(0); });
const { port } = server.address();
console.log(`serve: http://127.0.0.1:${port}/ sessions in ${sessionsDir}`);
process.send?.({ port });

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  await server.stopJobs().catch(() => {});
  process.exit(0);
}
process.on('message', (m) => { if (m === 'stop') stop(); });
process.on('disconnect', stop);
for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, stop);
