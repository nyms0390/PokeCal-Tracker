#!/usr/bin/env node
// Reader parity on the 2026-10-30 iPad trial frames, for when the video is gone: the full frames in
// ladder-1/key-frames/fNNNN.png (2360×1640), cut with the boxes of that layout (ipad-zh-2026-10.json), against Apple Vision's reading of
// the same boxes in ladder-1/ocr-crops2.txt ("== f0106_opp1name.png" then "  text  (conf)" lines).
//   node tools/reread-crops.mjs <ladder-1 dir> [--model ppocrv6-small] [--report out.md]
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { probe, FFMPEG } from '../reader/source.mjs';
import { loadProfile, rect } from '../reader/gates.mjs';
import { fileURLToPath } from 'node:url';
import { regionLines } from '../reader/read.mjs';
import { loadRecognizer } from '../reader/rec.mjs';
import { modelFiles } from '../reader/models.mjs';
import { levenshtein } from '../lexicon.mjs';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const dir = args[0];
const vision = {};
let cur = null;
for (const l of readFileSync(join(dir, 'ocr-crops2.txt'), 'utf8').split('\n')) {
  const m = l.match(/^== (\S+)/);
  if (m) { cur = m[1]; vision[cur] = []; continue; }
  const t = l.match(/^\s+(.*?)\s+\(([\d.]+)\)\s*$/);
  if (cur && t) vision[cur].push(t[1]);
}
const files = await modelFiles(opt('--model', 'ppocrv6-small'));
const rec = await loadRecognizer({ ...files, threads: +opt('--threads', 2), widen: +opt('--widen', 1) });
const norm = (s) => s.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
const stat = {}, rows = [];
let lines = 0, ms = 0;
const P = loadProfile(fileURLToPath(new URL('./ipad-zh-2026-10.json', import.meta.url)));
const REGION = { msg: ['msg', P.msg], field: ['field', P.field], ability: ['ability', P.banners[0][1]] };
for (const [k, side] of [['opp', 'opp'], ['own', 'you']]) for (const [n, slot] of [['1', 'left'], ['2', 'right']]) {
  REGION[`${k}${n}name`] = [`${side}_${slot}`, P.plates.find(([x]) => x === `${side}_${slot}`)[1]];
  REGION[`${k}${n}hp`] = [`${side}_${slot}_hp`, P.plates.find(([x]) => x === `${side}_${slot}_hp`)[1]];
}
const frameCache = {};
for (const name of Object.keys(vision).sort()) {
  const m = name.match(/^(f\d+)_(\w+)\.png$/);
  const [region, box] = (m && REGION[m[2]]) || [];
  const full = m && join(dir, 'key-frames', `${m[1]}.png`);
  if (!box) continue;
  let f = frameCache[m[1]];
  if (!f) {
    let width, height;
    try { ({ width, height } = probe(full)); } catch { continue; }
    const r = spawnSync(FFMPEG, ['-v', 'error', '-i', full, '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'], { maxBuffer: 1 << 28 });
    f = frameCache[m[1]] = { data: r.stdout, width, height };
  }
  const ls = regionLines(P, f, region, rect(P, f, box), { stretch: args.includes('--stretch') });
  const a = performance.now();
  const res = ls.length ? await rec.read(ls) : [];
  ms += performance.now() - a; lines += ls.length;
  const mine = res.filter((o) => o.text && o.conf >= +opt('--min-conf', 0.7)).map((o) => o.text);
  // A plate name is read twice (plain and stretched): compare the first read with Vision.
  if (region && /^(opp|you)_(left|right)$/.test(region)) mine.splice(1);
  const kind = m[2].replace(/\d/, '');
  const v = vision[name] ?? [];
  const d = levenshtein(norm(v.join('')), norm(mine.join('')));
  const s = (stat[kind] ??= { n: 0, exact: 0, chars: 0, edits: 0 });
  s.n++; if (!d) s.exact++; s.chars += Math.max(1, norm(v.join('')).length); s.edits += d;
  rows.push(`| ${name} | ${v.join(' / ')} | ${mine.join(' / ')} | ${d} |`);
}
const md = [
  `# Crop parity (iPad trial frames): ${files.model.split(/[\\/]/).pop()} vs Apple Vision`, '',
  `${rows.length} crops, ${lines} lines, ${(ms / Math.max(1, lines)).toFixed(1)} ms per line.`, '',
  '| crop | reads | same as Vision | char. difference |', '| --- | --- | --- | --- |',
  ...Object.entries(stat).map(([k, s]) => `| ${k} | ${s.n} | ${s.exact} | ${((100 * s.edits) / s.chars).toFixed(1)} % |`), '',
  '| crop | Vision | new reader | edits |', '| --- | --- | --- | --- |', ...rows,
].join('\n');
if (opt('--report')) writeFileSync(opt('--report'), md + '\n');
console.log(md.split('\n').slice(0, 6 + Object.keys(stat).length).join('\n'));
await rec.release();
