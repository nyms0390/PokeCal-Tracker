#!/usr/bin/env node
// Portable reader: ffmpeg frames -> pixel gates (reader/gates.mjs, ported from fasttrack.swift) -> PP-OCR recogniser on
// ONNX Runtime (reader/rec.mjs) -> ocr.jsonl, the same lines fasttrack writes, for parse.mjs and live.mjs.
//
//   node track.mjs <video> [--profile auto|ipad-zh|broadcast-en|<path.json>] [--fps 4] [--from s] [--to s]  > ocr.jsonl
//   node track.mjs --live --device "<name>" [--format dshow|avfoundation|v4l2] [--profile …] [--duration s] [--content-png f]
//   node track.mjs --live --screen [N]        the whole screen (gdigrab / avfoundation / x11grab)
//   node track.mjs --live --url <http://127.0.0.1:…>   the app's stream of a window shared from the browser (ui/frames.mjs)
//   node track.mjs --live --file <video> [--from s]   a video played at real speed, to try the live path without a capture
//       --keep-picture <file.mp4>: keep the samples a live run looked at as a video (reader/keep.mjs)
//       --stall s: give up when the source sends no picture for s seconds (default 30)
//       --stop-on-stdin-end: stop when standard input ends (live.mjs stops it this way; Windows has no polite signal)
//   node track.mjs --list-devices
//   node track.mjs --learn-choose-video <video> --profile <name> [--from s] [--to s] [--learn-fps 1]  > profiles/<name>.choose.json
//       learns the choose-screen template: each sample is labelled by reading the profile's choose box and matching
//       choose.labelRegex; the template is the mean feature of the choose samples, the threshold halfway between.
// Options: --single-choose (count a lone choose sample, as fasttrack did), --model ppocrv6-small|ppocrv5-mobile|<rec.onnx> [--dict f] (default ppocrv6-small), --threads N
// (ONNX Runtime threads, default 2), --no-icons (don't match the Pokémon icons of a profile that has them), --min-conf c (drop lines below c, default 0.7), --stretch, --widen k, --pad p, --stable, --plate-reads, --plate-gap, --tight-msg, --no-ocr, --debug.
// A profile with "sheet": true also reads open team sheets (reader/sheet.mjs) into a line's `sheet` field, and one
// with a "teamScreen" box the game's own team sheet (reader/team-screen.mjs) into `teamScreen`.
// Stats go to stderr. Model files are downloaded on first use (reader/models.mjs).
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { writePNG } from './reader/png.mjs';
import { frames, inputArgs, listDevices, offeredRate, probe, FFPROBE } from './reader/source.mjs';
import { allProfiles, chooseFeature, pearson, pickProfile, rect, Sampler } from './reader/gates.mjs';
import { profileByReading, reads } from './reader/locate.mjs';
import { readRegion, seesChooseLabel, DEFAULT_MIN_CONF, readsAsPlateHp } from './reader/read.mjs';
import { readSheet, sheetAt, SheetGate, sheetKey, sheetLike } from './reader/sheet.mjs';
import { menuAt, menuLike, readTeamTab, teamArea } from './reader/team-screen.mjs';
import { loadRecognizer } from './reader/rec.mjs';
import { modelFiles } from './reader/models.mjs';
import { fetchIcons, iconsComplete, iconsDir, LAYOUTS, loadLibrary, readIcons } from './reader/icons.mjs';
import { execFile } from 'node:child_process';
import { keepPicture } from './reader/keep.mjs';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 && i + 1 < args.length ? args[i + 1] : d; };
const has = (k) => args.includes(k);
const here = fileURLToPath(new URL('.', import.meta.url));
const log = (s) => process.stderr.write(`${s}\n`);

if (has('--list-devices')) { console.log(listDevices() || 'no capture devices found'); process.exit(0); }

const live = has('--live');
const fps = +opt('--fps', 4);
const profilesDir = opt('--profiles', `${here}profiles`);
const noOcr = has('--no-ocr'), debug = has('--debug');
const duration = opt('--duration') ? +opt('--duration') : null;
const programStart = Date.now();

// ---------- source and profile ----------
let input, P, width, height, liveWindow = '', shape = null;
if (live) {
  if (opt('--file')) { input = { file: opt('--file'), re: true, from: opt('--from') ? +opt('--from') : undefined }; liveWindow = `file ${opt('--file')} (played in real time)`; }
  else if (has('--screen')) { const n = opt('--screen'); input = { screen: n && !n.startsWith('--') ? n : true }; liveWindow = 'screen'; }
  else if (opt('--device')) { input = { device: opt('--device'), format: opt('--format') }; liveWindow = opt('--device'); }
  else if (opt('--url')) {
    input = { url: opt('--url') }; liveWindow = 'the shared window';
    // The stream is on this machine: ffmpeg must not ask a proxy from the environment for it.
    process.env.no_proxy = [process.env.no_proxy, new URL(input.url).hostname].filter(Boolean).join(',');
  }
  else { log('usage: track.mjs --live --device "<name>" | --screen [N]  (see --list-devices)'); process.exit(1); }
} else {
  const v = opt('--learn-choose-video') ?? args[0];
  if (!v || v.startsWith('--')) { log('usage: track.mjs <video> [--profile auto|name] [--fps 4] > ocr.jsonl'); process.exit(1); }
  input = { file: v, from: opt('--from') ? +opt('--from') : undefined };
  const p = probe(v);
  P = pickProfile(profilesDir, opt('--profile', 'auto'), p.width / p.height);
  // Sample at the profile's ref size (the stroke thresholds were learned there; the iPad and broadcast recordings are that size).
  shape = p;
  width = P.refW; height = Math.round((P.refW * p.height) / p.width / 2) * 2;
}

// ---------- stopping ----------
// In place before the first ffmpeg starts, so no way of ending leaves one running and holding the device.
let stopping = false, stalled = false, ffProc = null, silentMs = 0;
let reading = false; // the main loop runs: a stop finishes what is queued. Before it, and while learning, a stop ends at once.
const endProcess = () => { const p = ffProc; p?.kill('SIGTERM'); setTimeout(() => p?.kill('SIGKILL'), 2000).unref(); };
function stop(exitCode = 0) {
  if (stopping) return;
  stopping = true;
  if (reading) { endProcess(); return; }
  ffProc?.kill('SIGKILL');
  process.exit(exitCode);
}
for (const [s, n] of [['SIGHUP', 1], ['SIGINT', 2], ['SIGTERM', 15]]) process.on(s, () => stop(128 + n));
if (has('--stop-on-stdin-end')) { process.stdin.on('end', () => stop()).on('error', () => stop()).resume(); process.stdin.unref?.(); }
// A device can open and then send nothing: ffmpeg waits for it without a word, so that is watched here. It counts
// its own ticks, not the clock, so a computer that slept does not find its capture given up on waking.
// A shared window is waited for: the app says when one is gone for good and ends the reader (ui/jobs.mjs).
const stallS = input.url ? Infinity : +opt('--stall', 30), TICK_MS = 500;
if (live) setInterval(() => { if (ffProc && !stopping && (silentMs += TICK_MS) > stallS * 1000) { stalled = true; endProcess(); } }, TICK_MS).unref();
const watched = (p) => { ffProc = p; silentMs = 0; };

// ---------- a video on Automatic: which of two screens of one shape ----------
// Two screens can have one shape (a tournament broadcast and the player's own view are both 16:9). Then the video
// says which it is: the one whose HP stand where that screen draws them, on two pictures of the first ten minutes.
// Without a battle in them it stays the first by name. Only the part asked for (--from, --to) is looked at.
const alike = !live && opt('--profile', 'auto') === 'auto' && !has('--no-ocr') && !opt('--learn-choose-video') ? allProfiles(profilesDir).filter((q) => Math.abs(q.aspect / P.aspect - 1) < 0.01) : [];
if (alike.length > 1) {
  const PROBE_EVERY_S = 3, PROBE_FOR_S = 600, w = 1280, h = Math.round((w * shape.height) / shape.width / 2) * 2;
  const probing = await loadRecognizer({ ...(await modelFiles(opt('--model', 'ppocrv6-small'), { dict: opt('--dict') })), threads: +opt('--threads', 2) });
  const pictures = (async function* () { for await (const f of frames({ input, fps: 1 / PROBE_EVERY_S, width: w, height: h, onProcess: watched })) { if (f.t - (input.from ?? 0) > PROBE_FOR_S || (opt('--to') && f.t > +opt('--to'))) return; yield f; } })();
  const read = await profileByReading(alike, pictures, (Q, f) => reads(probing, Q, f, [0, 0, f.width, f.height]));
  ffProc = null;
  await probing.release();
  log(read ? `track: the video reads as ${read.name}` : `track: no battle was read in the first ${PROBE_FOR_S / 60} minutes of what was asked for to tell ${alike.map((q) => q.name).join(' from ')}; reading as ${P.name}`);
  if (read) { P = read; width = P.refW; height = Math.round((P.refW * shape.height) / shape.width / 2) * 2; }
}

// ---------- live: find the game picture in the capture ----------
// Non-black bounding box as fractions (x0, y0, x1, y1): rows/columns with at least 1% bright pixels.
function nonBlackBox(f) {
  const step = Math.max(2, Math.trunc(f.width / 600)), nx = Math.trunc(f.width / step), ny = Math.trunc(f.height / step);
  const rows = new Int32Array(ny), cols = new Int32Array(nx);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const p = (j * step * f.width + i * step) * 3;
    if (Math.max(f.data[p], f.data[p + 1], f.data[p + 2]) > 40) { rows[j]++; cols[i]++; }
  }
  const rmin = Math.max(2, nx / 100), cmin = Math.max(2, ny / 100);
  const y0 = rows.findIndex((v) => v >= rmin), y1 = rows.findLastIndex((v) => v >= rmin);
  const x0 = cols.findIndex((v) => v >= cmin), x1 = cols.findLastIndex((v) => v >= cmin);
  if (y0 < 0 || x0 < 0) return null;
  return [x0 / nx, y0 / ny, (x1 + 1) / nx, (y1 + 1) / ny];
}
async function probeInput(inp) {
  if (inp.file) return probe(inp.file);
  const open = () => { const a = inputArgs(inp, { probe: true }); return new Promise((res) => { ffProc = execFile(FFPROBE, ['-v', 'error', ...a.slice(0, -2), '-i', a.at(-1), '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0'], { encoding: 'utf8', timeout: inp.url ? 0 : 15000, killSignal: 'SIGKILL' }, (e, stdout, stderr) => { ffProc = null; res({ status: e ? 1 : 0, stdout, stderr: stderr || (e?.code === 'ENOENT' ? 'ffprobe is not installed' : e?.killed ? 'it did not answer in 15 s' : '') }); }); }); };
  let r = await open();
  // macOS: ffmpeg asks a device for 29.97 fps unless told otherwise, and one that offers other rates refuses.
  const rate = inp.device && r.status !== 0 ? offeredRate(r.stderr ?? '') : null;
  if (rate) { inp.options = ['-framerate', String(rate)]; r = await open(); }
  const [w, h] = (r.stdout ?? '').trim().split(',').map(Number);
  if (!w || !h) throw new Error(`can't open ${liveWindow}: ${(r.stderr || '').trim() || 'no video stream'} (see --list-devices)`);
  return { width: w, height: h };
}
let content = [0, 0, 1, 1];
if (live) {
  const nat = await probeInput(input);
  let box = null;
  const waitStart = Date.now();
  const noPicture = () => { log(`live: no picture after ${stallS} s (is the game showing in the capture?)`); process.exit(1); };
  // Wait for a frame whose non-black box covers at least 30% (not a black loading screen).
  for await (const f of frames({ input, fps: 2, width: nat.width & ~1, height: nat.height & ~1, realtime: true, onProcess: watched })) {
    silentMs = 0;
    const b = nonBlackBox(f);
    if (b && (b[2] - b[0]) * (b[3] - b[1]) >= 0.3) { box = b; break; }
    if (Date.now() - waitStart > stallS * 1000) noPicture();
  }
  ffProc = null;
  if (stalled) noPicture();
  if (!box) { log('live: the capture ended before it showed a picture'); process.exit(1); }
  const cwPx = (box[2] - box[0]) * nat.width, chPx = (box[3] - box[1]) * nat.height;
  P = pickProfile(profilesDir, opt('--profile', 'auto'), cwPx / chPx);
  // Scale the capture so the picture is the profile's ref width.
  const k = Math.min(P.refW / cwPx, 8192 / Math.max(nat.width, nat.height));
  width = Math.trunc(nat.width * k) & ~1; height = Math.trunc(nat.height * k) & ~1;
  content = box;
  log(`live: capturing ${liveWindow} at ${nat.width}×${nat.height}; picture ${cwPx.toFixed(0)}×${chPx.toFixed(0)} (aspect ${(cwPx / chPx).toFixed(3)}) → profile ${P.name}; scaled ×${k.toFixed(2)} to ${width}×${height}`);
}
// ---------- recogniser ----------
const files = await modelFiles(opt('--model', 'ppocrv6-small'), { dict: opt('--dict') });
let rec = null;
// The profile can set reader options (broadcast: widen 1.5 for the small, soft English text); the command line wins.
const widen = +opt('--widen', P.reader?.widen ?? 1);
rec = noOcr ? null : await loadRecognizer({ ...files, threads: +opt('--threads', 2), widen });
log(`track: profile ${P.name}, model ${files.model.split(/[\\/]/).pop()}, widen ${widen}`);

// ---------- Pokémon icons ----------
// A profile that says where the game draws its Pokémon icons (`icons`: a layout of reader/icons.mjs) gets them
// matched on the samples that read the plates or the team select list. The sprites are downloaded on first use,
// like the models; without them (offline, --no-icons) the reader works as before and writes no icons.
let iconLibrary = null;
const iconLayout = P.icons ? LAYOUTS[P.icons] : null;
if (P.icons && !iconLayout) { log(`track: profile ${P.name} names an unknown icon layout "${P.icons}"`); process.exit(1); }
if (iconLayout && !noOcr && !has('--no-icons') && !opt('--learn-choose-video')) {
  try {
    const { loadLexicon } = await import('./lexicon.mjs');
    const names = loadLexicon().allPokemon.map((p) => p.name);
    // A download that was cut off leaves part of the library: finish it before matching against it.
    if (!iconsComplete(names)) {
      log(`track: downloading the Pokémon icons to ${iconsDir()} (first use, or the catalog or sprite set changed)`);
      await fetchIcons(names, { log });
    }
    iconLibrary = loadLibrary({ names });
    log(`track: ${iconLibrary.length} Pokémon icons from ${iconsDir()}`);
  } catch (e) {
    log(`track: reading without Pokémon icons (${e.message})`);
  }
}

if (opt('--learn-choose-video')) {
  const prof = JSON.parse(readFileSync(P.path, 'utf8'));
  const rx = prof.choose?.labelRegex ? new RegExp(prof.choose.labelRegex, 'i') : null;
  if (!rx) { log(`profile ${P.name} has no choose.labelRegex`); process.exit(1); }
  const from = +opt('--from', 0), to = +opt('--to', 1e9);
  const pos = [], neg = [], names = { pos: [], neg: [] };
  for await (const f of frames({ input: { ...input, from: from || undefined }, fps: +opt('--learn-fps', 1), width, height })) {
    if (f.t > to) break;
    const { lines } = await readRegion(rec, P, f, 'choose', rect(P, f, P.chooseBox), { minConf: 0.5 });
    const yes = rx.test(lines.map((l) => l.text).join(' '));
    (yes ? pos : neg).push(chooseFeature(P, f)); (yes ? names.pos : names.neg).push(`t=${f.t}`);
  }
  if (!pos.length || !neg.length) { log('need both choose and other samples'); process.exit(1); }
  const k = pos[0].length, mean = new Array(k).fill(0);
  for (const x of pos) for (let i = 0; i < k; i++) mean[i] += x[i] / pos.length;
  const total = (x) => x.reduce((a, b) => a + b, 0);
  const minTotal = P.chooseKind === 'strokes' ? Math.round(Math.min(...pos.map(total)) * 0.5) : 0;
  const sp = pos.map((x) => pearson(x, mean)), sn = neg.map((x) => (total(x) >= minTotal ? pearson(x, mean) : 0));
  const minPos = Math.min(...sp), maxNeg = Math.max(...sn), threshold = (minPos + maxNeg) / 2;
  log(`choose ${pos.length} samples: min r ${minPos.toFixed(3)}; others ${neg.length}: max r ${maxNeg.toFixed(3)}; threshold ${threshold.toFixed(3)}; min strokes ${minTotal}`);
  sn.forEach((v, i) => { if (v > minPos - 0.05) log(`close other: ${names.neg[i]} ${v.toFixed(3)}`); });
  sp.forEach((v, i) => { if (v < maxNeg + 0.05) log(`weak choose: ${names.pos[i]} ${v.toFixed(3)}`); });
  const b = P.chooseBox;
  console.log(JSON.stringify(sortKeys({ profile: `${P.chooseKind} feature of ${P.name} box ${b.join(',')}`, threshold: +threshold.toFixed(3), minChoose: +minPos.toFixed(3),
    maxOther: +maxNeg.toFixed(3), minTotal, chooseFrames: pos.length, otherFrames: neg.length, mean: mean.map((v) => Math.round(v * 10) / 10) })));
  process.exit(0);
}

// Open team sheets (profiles with "sheet": true): read as text, a few times per showing (reader/sheet.mjs).
const sheetGate = P.sheet ? new SheetGate() : null;
let lastSheet = null; // where the sheet stood in the sample before: it is looked for there first
// A picture with a sheet's or a menu's colours that is neither is searched in vain: the next WAIT samples are not.
const WAIT = 3;
let sheetWait = 0, menuWait = 0;
// Your own team sheet ("teamScreen": where the menu stands): each of its two tabs read the same way, a few times while it is open.
// While a tab stays open it is read again every 20 s, so the parser sees one visit to the menu (own-team.mjs).
const teamGate = P.teamScreen ? new SheetGate({ keepAlive: 20 }) : null;
let lastMenu = null; // where the menu stood in the sample before: it is looked for there first

const sampler = new Sampler(P, {
  fps, stable: +opt('--stable', 1), msgEmpty: opt('--msg-empty') ? +opt('--msg-empty') : undefined,
  plateReads: +opt('--plate-reads', 3), plateGap: +opt('--plate-gap', 0), tightMsg: has('--tight-msg'),
});

// ---------- output ----------
const liveStart = Date.now() / 1000;
const out = (o) => process.stdout.write(`${JSON.stringify(sortKeys(o))}\n`);
function sortKeys(o) {
  if (Array.isArray(o)) return o.map(sortKeys);
  if (o && typeof o === 'object') return Object.fromEntries(Object.keys(o).sort().map((k) => [k, sortKeys(o[k])]));
  return o;
}
out(live ? { profile: P.name, live: true, liveStart, window: liveWindow, reader: 'track.mjs' } : { profile: P.name });

const stats = { samples: 0, choose: 0, reads: 0, lines: 0, ocrMs: 0, gateMs: 0, icons: 0, iconMs: 0, maxPending: 0, regions: {} };
let pending = []; // in sample order: { line, done: Promise }
const MAX_PENDING = +opt('--queue', 8);

async function readJob(f, [name, r]) {
  if (!rec) return [];
  const t0 = performance.now();
  const { lines, n } = await readRegion(rec, P, f, name, r, readOpts);
  if (!n) return [];
  stats.ocrMs += performance.now() - t0;
  stats.reads++; stats.lines += n;
  (stats.regions[name] ??= { reads: 0, lines: 0 }).reads++;
  stats.regions[name].lines += n;
  return lines;
}

// An HP plate that is up during a turn. Most boxes that pass its gate are scenery: the name is read only where the HP
// box holds HP in the form this side's plates have, and a box without it leaves nothing in the line.
async function readPlate(f, [slot, nameRect, hpRect], regions) {
  const hp = await readJob(f, [`${slot}_hp`, hpRect]);
  if (!hp.some((l) => readsAsPlateHp(l.text, slot.startsWith('opp') || P.ownHp === 'pct'))) return;
  regions[`${slot}_hp`] = hp;
  regions[slot] = await readJob(f, [slot, nameRect]);
}

async function flush(all = false) {
  while (pending.length && (all || pending.length > MAX_PENDING || (pending[0].ready && !pending[0].hold))) {
    const p = pending.shift();
    await p.done;
    if (!p.platesOnly || Object.keys(p.line.regions).length || p.line.choose) out(p.line);
  }
}

let previewNameCarry = [];
let lastT = 0, idx = 0, lastPNG = false, lastBoxCheck = -Infinity;
let held = null;
const readOpts = { stretch: has('--stretch'), minConf: +opt('--min-conf', DEFAULT_MIN_CONF), pad: opt('--pad') ? +opt('--pad') : undefined };
const confirmChoose = !has('--single-choose');
if (duration) setTimeout(stop, Math.max(0, duration * 1000 - (Date.now() - programStart))).unref();

const loopStart = performance.now();
let failure = null;
reading = true;
const src = frames({ input, fps, width, height, realtime: live, onProcess: watched });
const keep = live && opt('--keep-picture') ? keepPicture(opt('--keep-picture'), { width, height, fps, log }) : null;
try {
  for await (const f0 of src) {
    silentMs = 0;
    if (stopping) break;
    if (!live && opt('--to') && f0.t > +opt('--to')) break;
    const t = live ? +(Date.now() / 1000 - liveStart).toFixed(2) : f0.t;
    keep?.write(f0.data, idx);
    const f = { ...f0 };
    if (live) {
      // Grow the picture box as brighter scenes show more of it (a dark scene never shrinks it).
      if (t - lastBoxCheck >= 2) {
        lastBoxCheck = t;
        const b = nonBlackBox(f0);
        if (b) {
          const g = [Math.min(content[0], b[0]), Math.min(content[1], b[1]), Math.max(content[2], b[2]), Math.max(content[3], b[3])];
          if (g.some((v, i) => v !== content[i])) { content = g; log(`live: picture box grew to x ${g[0].toFixed(3)}–${g[2].toFixed(3)}, y ${g[1].toFixed(3)}–${g[3].toFixed(3)}`); }
        }
      }
      f.cx = Math.trunc(content[0] * f.width); f.cy = Math.trunc(content[1] * f.height);
      f.cw = Math.trunc((content[2] - content[0]) * f.width); f.ch = Math.trunc((content[3] - content[1]) * f.height);
      if (!lastPNG && opt('--content-png')) { writePNG(opt('--content-png'), f, [f.cx, f.cy, f.cw, f.ch]); lastPNG = true; }
    }
    lastT = t;
    const g0 = performance.now();
    // Reading the label costs about 10 ms, on a sample with something like text at its place.
    const s = sampler.next(f, t, rec && P.chooseLabel ? await seesChooseLabel(rec, P, f) : undefined);
    stats.gateMs += performance.now() - g0;
    stats.samples++;
    if (s.choose) stats.choose++;
    if (debug) log(`${t.toFixed(2).padStart(7)} choose=${+s.choose} score=${s.score.toFixed(2)} ${s.jobs.map((j) => j[0]).join(',')}`);
    let jobs = noOcr ? [] : s.jobs, plates = noOcr ? [] : s.plates;
    // A choose screen counts from its 2nd sample: a lone choose sample (a scene that happens to look like the move
    // panel or the "choosing actions" line for 1/fps s) would start a false turn. The first sample of a run is held
    // back until the next one decides it.
    const run = sampler.chooseRun;
    const line = { frame: `s${String(idx).padStart(5, '0')}`, i: idx, t: s.t, choose: s.choose && (run >= 2 || !confirmChoose), regions: {} };
    if (held) {
      if (s.choose && run === 2) held.line.choose = true;
      else if (!Object.keys(held.line.regions).length && !held.line.sheet && !held.line.teamScreen && !held.jobs && pending.includes(held)) pending.splice(pending.indexOf(held), 1);
      held.hold = false; held = null;
    }
    if (sheetGate && rec) {
      if (sheetWait > 0) sheetWait--;
      else { lastSheet = sheetAt(f, lastSheet); if (!lastSheet && sheetLike(f)) sheetWait = WAIT; }
      const side = lastSheet?.side ?? null, shown = lastSheet?.area;
      if (side) plates = [];
      if (sheetGate.next(side, t, side ? sheetKey(shown, side) : null)) {
        const t0 = performance.now();
        line.sheet = await readSheet(rec, shown, side);
        stats.ocrMs += performance.now() - t0;
        stats.sheets = (stats.sheets ?? 0) + 1;
        if (!jobs.length && !s.choose) { pending.push({ line, ready: true, done: Promise.resolve(), jobs: 0 }); }
      }
    }
    if (teamGate && rec) {
      if (menuWait > 0) menuWait--;
      else { const where = teamArea(P, f); lastMenu = menuAt(where, lastMenu); if (!lastMenu && menuLike(where)) menuWait = WAIT; }
      const menu = lastMenu?.area, tab = lastMenu?.tab ?? null;
      // The team menu is neither battle nor team select (its list looks like a team preview): nothing else on it is read.
      if (tab) { jobs = []; plates = []; }
      if (teamGate.next(tab, t)) {
        const t0 = performance.now();
        line.teamScreen = await readTeamTab(rec, menu, tab, { library: iconLibrary });
        stats.ocrMs += performance.now() - t0;
        stats.teamScreens = (stats.teamScreens ?? 0) + 1;
        if (!jobs.length && !s.choose && !line.sheet) { pending.push({ line, ready: true, done: Promise.resolve(), jobs: 0 }); }
      }
    }
    // Matching takes longer than a live sample's time slot, so a live run looks at the icons once per choose
    // screen (its first plate read) and on team select reads; a file run looks on every plate read.
    const iconTurn = !live || sampler.runReads <= 1;
    if (iconLibrary && jobs.length && iconTurn) {
      const g1 = performance.now();
      const icons = readIcons(iconLibrary, iconLayout, f, jobs.map((j) => j[0]));
      stats.iconMs += performance.now() - g1;
      if (Object.keys(icons).length) { line.icons = icons; stats.icons += Object.keys(icons).length; }
    }
    if (jobs.length || plates.length) {
      // The preview name is read first so later preview_own reads can carry it and know a preview is up.
      const pn = jobs.find((j) => j[0] === 'preview_name');
      if (pn) {
        const res = await readJob(f, pn);
        sampler.previewNameSeen = res.length > 0; previewNameCarry = res;
        line.regions.preview_name = res;
        jobs = jobs.filter((j) => j !== pn);
      } else if (jobs.some((j) => j[0] === 'preview_own')) line.regions.preview_name = previewNameCarry;
      const entry = { line, ready: false, jobs: jobs.length, platesOnly: !jobs.length && !line.sheet && !line.teamScreen };
      entry.done = Promise.all([...jobs.map(async (j) => { const ls = line.regions[j[0]] = await readJob(f, j); sampler.read(j, ls.map((l) => l.text)); }), ...plates.map((p) => readPlate(f, p, line.regions))]).then(() => { entry.ready = true; });
      pending.push(entry);
      // What a text read decides the next sample's reads (TextGate), so a file is read in step: the same video
      // gives the same lines on every run. A live run cannot wait for a read, and takes each as it comes.
      if (!live) await entry.done;
      if (s.choose && run === 1 && confirmChoose) { entry.hold = true; held = entry; }
    } else if (s.choose) {
      const entry = { line, ready: true, done: Promise.resolve(), jobs: 0 };
      pending.push(entry);
      if (run === 1 && confirmChoose) { entry.hold = true; held = entry; }
    }
    stats.maxPending = Math.max(stats.maxPending, pending.length);
    await flush();
    idx++;
  }
} catch (e) {
  if (!stopping) { failure = e.message; process.exitCode = 1; }
}
// A device or screen has no end of its own: one that stopped sending pictures was unplugged or closed.
if (live && !input.file && !stopping && !failure) { failure = 'the capture stopped sending pictures'; process.exitCode = 1; }
await flush(true);
// A trailing empty line keeps parse.mjs's "last frame time" the same as a full-frame run.
out({ frame: `s${String(idx).padStart(5, '0')}`, i: idx, t: +lastT.toFixed(2), choose: false, regions: {} });
const total = (performance.now() - loopStart) / 1000;
const cpu = process.cpuUsage();
const cpuS = (cpu.user + cpu.system) / 1e6;
log(`track: ${stats.samples} samples at ${fps} fps (${(stats.samples / total).toFixed(1)} per s), ${stats.choose} choose; ${stats.reads} reads, ${stats.lines} lines; `
  + `gates ${(stats.gateMs / 1000).toFixed(1)} s, ${iconLibrary ? `${stats.icons} icons in ${(stats.iconMs / 1000).toFixed(1)} s, ` : ''}OCR ${(stats.ocrMs / 1000).toFixed(1)} s (${(stats.ocrMs / Math.max(1, stats.lines)).toFixed(1)} ms per line); `
  + `total ${total.toFixed(1)} s; CPU ${cpuS.toFixed(1)} s in node (ffmpeg not counted); max queue ${stats.maxPending}`);
if (failure) log(`track: ${failure}`); // last, so whoever shows the end of stderr shows the reason
if (opt('--stats')) writeFileSync(opt('--stats'), JSON.stringify({ ...stats, total, cpu: cpuS, fps, model: files.model }, null, 1));
await keep?.end(); // last: the readings and the stats do not wait for the encoder
await rec?.release();
