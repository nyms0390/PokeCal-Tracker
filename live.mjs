// Live turn log: runs `track.mjs --live` on a capture device or the screen, appends its OCR lines to <outdir>/ocr.jsonl as they
// come, re-runs parse.mjs every 2 s while new lines arrive, and prints one console line per new turn-log event
// ("T2 opp Blastoise used Water Spout → you.left, you.right"). An event whose details fill in later (HP once the
// next choose screen shows the plates) prints again as "↳ …". Stops on Ctrl-C, when the window goes away, or
// 3 s after a win/lose message; then a final parse writes turn-log.jsonl and live-stats.json (latency per event
// type: console time minus the time the message settled on screen). When it ends on its own (win/lose message,
// --duration) it prints "Done — turn log at …" and plays a short system sound.
// Stops on Ctrl-C, SIGTERM, SIGHUP (terminal closed) or a failed print (terminal gone) too; fasttrack gets SIGINT, and
// SIGKILL if it is still running 4 s later (or on a second Ctrl-C). ("fasttrack" below is the reader process.)
// Usage: node live.mjs track <outdir> --device "<capture device>" | --screen [track.mjs options]   (npm run live -- …)
//        node live.mjs <reader binary> <outdir> [reader --live options]   (any reader that writes ocr.jsonl lines)
//        node live.mjs --replay <ocr.jsonl> <outdir> [--speed 10]   feeds a saved ocr.jsonl at its own timing
//        (× speed) instead of capturing, to check the console and the auto-stop offline
//        --quiet (or POKECAL_QUIET=1): no sound at the end, for replays and tests
//        --stop-on-stdin-end: stop when standard input ends. The app stops a run this way: it works on Windows, which
//        has no polite signal, and an app that crashed ends the input too, so no capture is left running.
//        --no-picture: don't keep the run's picture. By default the samples the reader looked at are kept as
//        <outdir>/picture.mp4, and only the newest KEEP_PICTURES runs of the folder keep theirs (reader/keep.mjs)
//        --matches N: stop 3 s after the Nth match ends (default 1); --matches 0 runs until Ctrl-C
import { execFile, spawn, spawnSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import { Transform } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { PICTURE, prunePictures } from './reader/keep.mjs';

const argv = process.argv.slice(2);
const replay = argv[0] === '--replay';
const quiet = argv.includes('--quiet') || !!process.env.POKECAL_QUIET;
// --matches N: stop after N matches end (default 1); 0 keeps going until Ctrl-C, for a ladder session.
const mi = argv.indexOf('--matches');
const matchLimit = mi >= 0 ? Number(argv[mi + 1]) : 1;
const stopOnStdinEnd = argv.includes('--stop-on-stdin-end');
const noPicture = argv.includes('--no-picture') || !!process.env.POKECAL_NO_PICTURE;
const KEEP_PICTURES = 3;
const [bin, out, ...rest] = (replay ? argv.slice(1) : argv).filter((a, i, all) => a !== '--quiet' && a !== '--stop-on-stdin-end' && a !== '--no-picture' && a !== '--matches' && all[i - 1] !== '--matches');
const here = fileURLToPath(new URL('.', import.meta.url));
// Replay feeder: prints the saved lines at t / speed s, then keeps running like a capture until stopped (gives up 30 s on).
const FEED = `const [p, k] = process.argv.slice(1), rows = require('fs').readFileSync(p, 'utf8').trim().split('\\n');
process.on('SIGINT', () => process.exit(0));
const t0 = Date.now(); let i = 0;
const tick = setInterval(() => { const now = (Date.now() - t0) / 1000 * k;
  while (i < rows.length && (i === 0 || (JSON.parse(rows[i]).t ?? 0) <= now)) console.log(rows[i++]);
  if (i >= rows.length) { clearInterval(tick); setTimeout(() => { console.error('replay: not stopped 30 s after the last line'); process.exit(2); }, 30000); } }, 50);`;
const speed = rest.includes('--speed') ? +rest[rest.indexOf('--speed') + 1] : 10;
const ocrPath = `${out}/ocr.jsonl`, logPath = `${out}/turn-log.jsonl`;
const teamsPath = `${out}/teams-seen.jsonl`; // teams the app saw while no reader was reading (ui/sessions.mjs)
const window = replay ? 'replay' : rest.includes('--window') ? rest[rest.indexOf('--window') + 1] : rest.includes('--device') ? rest[rest.indexOf('--device') + 1] : rest.includes('--screen') ? 'screen' : rest.includes('--display') ? 'display' : 'window';

mkdirSync(out, { recursive: true });
if (bin === 'track' && !replay && !noPicture) prunePictures(out, KEEP_PICTURES - 1); // this run's makes KEEP_PICTURES
const ocr = createWriteStream(ocrPath);
const tracked = !replay && bin === 'track';
const child = replay
  ? spawn(process.execPath, ['-e', FEED, bin, String(speed)], { stdio: ['ignore', 'pipe', 'inherit'] })
  : bin === 'track' || bin.endsWith('.mjs')
    // The portable reader (track.mjs: ffmpeg capture device or screen + the open OCR model).
    ? spawn(process.execPath, [bin === 'track' ? `${here}track.mjs` : bin, '--live', '--profiles', `${here}profiles`, '--content-png', `${out}/content.png`, ...(tracked && !noPicture ? ['--keep-picture', `${out}/${PICTURE}`] : []), ...rest, ...(tracked ? ['--stop-on-stdin-end'] : [])], { stdio: [tracked ? 'pipe' : 'ignore', 'pipe', 'inherit'] })
    : spawn(bin, ['--live', '--profiles', `${here}profiles`, '--content-png', `${out}/content.png`, ...rest], { stdio: ['ignore', 'pipe', 'inherit'] });
// Only whole lines reach ocr.jsonl: parse.mjs reads the file while it grows, and a reader that was killed can end mid-line.
const utf8 = new StringDecoder('utf8');
let partial = '';
child.stdout.pipe(new Transform({
  transform(chunk, _enc, next) {
    const lines = (partial + utf8.write(chunk)).split('\n');
    partial = lines.pop();
    next(null, lines.length ? `${lines.join('\n')}\n` : undefined);
  },
})).pipe(ocr);

let liveStart = null, lastSize = null, ended = false, stopping = false, userStop = false, endsSeen = 0;
const printed = new Map(); // event key -> printed line
const latency = {}; // type -> [seconds]
const RECENT_EVENTS = 5;
let recent = []; // latency of the last few events

const side = (e) => (e.side ? `${e.side}${e.slot ? `.${e.slot}` : ''}` : '');
const hpOf = (h) => (h == null ? '?' : h.pct != null ? `${h.pct}%` : `${h.cur}/${h.max}`);
const unit = (e, v) => (v == null ? '?' : e.unit === 'pct' ? `${v}%` : `${v}`);
function describe(e) {
  switch (e.type) {
    case 'match': return `match: ${e.players?.you ?? '?'} vs ${e.players?.opp ?? '?'}; team ${e.yourTeam.split('\n\n').map((s) => s.split(' @ ')[0]).join(', ') || '?'}`;
    case 'turn': {
      const a = e.active ?? {};
      const team = (s) => ['left', 'right'].map((k) => a[s]?.[k] && `${a[s][k].species} ${hpOf(a[s][k].hp)}`).filter(Boolean).join(', ');
      const f = e.field ?? {};
      const field = [f.weather && `${f.weather}${f.weatherTurns ? ` ${f.weatherTurns}` : ''}`, f.terrain && `${f.terrain}${f.terrainTurns ? ` ${f.terrainTurns}` : ''}`, f.trickRoom && `Trick Room${f.trickRoomTurns ? ` ${f.trickRoomTurns}` : ''}`].filter(Boolean).join(', ');
      return `begins: you ${team('you')} | opp ${team('opp')}${field ? ` | ${field}` : ''}`;
    }
    case 'move': return `${side(e)} ${e.species} used ${e.move}${e.targets?.length ? ` → ${e.targets.join(', ')}` : ''}`;
    case 'lead': return `${side(e)} ${e.species} sent out`;
    case 'switch': return `${side(e)} ${e.out ?? '–'} → ${e.in}`;
    case 'reveal': return `${e.side} ${e.species}${e.ability ? ` ability ${e.ability}` : ''}${e.item ? ` item ${e.item}` : ''}`;
    case 'mega': return `${side(e)} ${e.species} Mega Evolved`;
    case 'hp': return `${side(e) || '?'} ${e.species ?? '?'} HP ${unit(e, e.from)} → ${unit(e, e.to)}${e.crit ? ' (crit)' : ''}${e.effect ? ` (${e.effect})` : ''}${e.cause && e.cause !== 'move' ? ` [${e.cause}${e.item ? ` ${e.item}` : ''}]` : ''}`;
    case 'faint': return `${side(e)} ${e.species} fainted`;
    case 'field': return `${e.side ? `${e.side} ` : ''}${e.value ?? e.what} ${e.on ? 'started' : 'ended'}${e.by ? ` (${e.by.species}: ${e.by.move ?? e.by.ability})` : ''}`;
    case 'stat': return `${side(e)} ${e.species} ${Object.entries(e.stages ?? {}).map(([k, v]) => `${k} ${v > 0 ? '+' : ''}${v}`).join(', ')}`;
    case 'end': return `game over: ${e.winner === 'you' ? 'you won' : e.winner === 'opp' ? 'you lost' : 'result unknown'}${e.forfeit ? ' (forfeit)' : ''}`;
    default: return `${side(e)} ${e.type} ${JSON.stringify(Object.fromEntries(Object.entries(e).filter(([k]) => !['t', 'src', 'conf', 'raw', 'type', 'side', 'slot'].includes(k))))}`;
  }
}

// Moves a finished file over the one being read. Windows refuses while a reader holds it open, so it tries for a second.
function replace(from, to) {
  for (let tries = 10; ; tries--) {
    try { renameSync(from, to); return; } catch (e) { if (!tries) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100); }
  }
}

// The log is written beside turn-log.jsonl and moved over it, so whoever reads it meanwhile never sees half of one.
async function parse() {
  const next = `${out}/turn-log.next.jsonl`;
  const failed = await new Promise((res) => execFile(process.execPath, [`${here}parse.mjs`, ocrPath, next, '--video', `live:${window}`, ...(existsSync(teamsPath) ? ['--teams', teamsPath] : []), '--team-out', `${out}/team.next.json`], { maxBuffer: Infinity }, res));
  if (failed || !existsSync(next)) return [];
  replace(next, logPath);
  replace(`${out}/turn-log.next.sentences.txt`, `${out}/turn-log.sentences.txt`);
  replace(`${out}/team.next.json`, `${out}/team.json`);
  try { return readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; }
}

// One update at a time: parsing a long session takes seconds, and reading and stopping go on meanwhile.
let updating = null;
const update = () => (updating ??= readNew().finally(() => { updating = null; }));

async function readNew() {
  if (!existsSync(ocrPath)) return;
  // A team only the app saw comes in its own file while the reader has nothing new to write.
  const size = `${statSync(ocrPath).size} ${existsSync(teamsPath) ? statSync(teamsPath).size : 0}`;
  if (size === lastSize) return;
  lastSize = size;
  const text = readFileSync(ocrPath, 'utf8');
  if (liveStart == null) liveStart = JSON.parse(text.split('\n')[0] || '{}').liveStart ?? null;
  if (text.split('\n').length < 3) return;
  const events = await parse();
  const now = Date.now() / 1000;
  let turn = 0, game = 1;
  for (const e of events) {
    if (e.type === 'turn') turn = e.n;
    if (e.type === 'match') game = e.game ?? 1;
    const key = e.type === 'match' ? `match|${game}` : `${e.type}|${e.t}|${e.side ?? ''}|${e.slot ?? ''}|${game}|${e.n ?? ''}${e.type === 'field' ? `|${e.what}|${e.value ?? ''}` : ''}`;
    const line = `${e.type === 'match' ? '' : `T${turn} `}${describe(e)}`;
    const old = printed.get(key);
    if (old === line) continue;
    printed.set(key, line);
    if (old != null) { console.log(`  ↳ ${line}`); continue; }
    // a replay runs faster than the match did, so its timing says nothing about latency
    const lat = !replay && liveStart != null && e.type !== 'match' ? now - (liveStart + e.t) : null;
    if (lat != null) (latency[e.type] ??= []).push(+lat.toFixed(2));
    // HP waits for the plate to settle, or for the next choose screen, so it says nothing about how far behind the log is.
    if (lat != null && e.type !== 'hp') recent = [...recent, +lat.toFixed(2)].slice(-RECENT_EVENTS);
    console.log(`${line}${lat != null ? `   (+${lat.toFixed(1)} s)` : ''}`);
    if (e.type === 'end' && !ended && matchLimit > 0 && ++endsSeen >= matchLimit) {
      ended = true;
      setTimeout(stop, 3000);
    }
  }
  writeStats();
}

// Latency per event type, kept up to date while running, so the app can say how far behind the game the log is.
function writeStats() {
  const stats = Object.fromEntries(Object.entries(latency).map(([k, v]) => {
    const s = [...v].sort((a, b) => a - b);
    return [k, { n: s.length, median: s[Math.floor(s.length / 2)], p90: s[Math.floor(s.length * 0.9)], max: s.at(-1) }];
  }));
  const next = `${out}/live-stats.next.json`;
  writeFileSync(next, JSON.stringify({ liveStart, recent: median(recent), latency: stats, samples: latency }, null, 1) + '\n');
  replace(next, `${out}/live-stats.json`);
}
const median = (v) => (v.length ? [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)] : null);

function stop() {
  if (stopping) { child.kill('SIGKILL'); return; }
  stopping = true;
  // track.mjs is stopped by ending its input, so that it reads what it has queued on Windows too.
  if (tracked) child.stdin.end(); else child.kill('SIGINT');
  setTimeout(() => child.kill('SIGKILL'), 4000).unref();
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { userStop = true; stop(); });
if (stopOnStdinEnd) { const end = () => { if (!stopping) { userStop = true; stop(); } }; process.stdin.on('end', end).on('error', end).resume(); }
// A terminal that went away without a SIGHUP fails the next print (EIO): stop, and still write the turn log.
process.stdout.on('error', () => { userStop = true; stop(); });

const timer = setInterval(update, 2000);
child.stdin?.on('error', () => {}); // it ended by itself just as it was asked to
child.on('close', (code, signal) => {
  clearInterval(timer);
  const done = async () => {
    await updating;
    lastSize = null;
    await update();
    writeStats();
    console.log(`\nturn log: ${logPath} (${printed.size} events); latency per type in ${out}/live-stats.json`);
    console.log(`Done — turn log at ${logPath}${ended ? '' : ' (no win/lose message seen)'}`);
    if (!userStop && !quiet) spawnSync('afplay', ['/System/Library/Sounds/Glass.aiff']);
    if (signal && !stopping) console.error(`live: the reader was ended by ${signal}`);
    process.exit(code ?? (stopping ? 0 : 1));
  };
  if (ocr.writableFinished) done(); else ocr.on('finish', done);
});
