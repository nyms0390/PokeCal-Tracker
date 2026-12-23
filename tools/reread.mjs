#!/usr/bin/env node
// Reader parity: re-reads exactly the samples and regions an Apple Vision run read (a saved ocr.jsonl), from the same
// video, with the open recogniser, and writes an ocr.jsonl of the same shape. Parsing and scoring both files then
// shows what the reader alone changes, with the frame picking held fixed.
//
//   node tools/reread.mjs <video> <vision ocr.jsonl> <out ocr.jsonl> [--model ppocrv6-small] [--report out.md] [--threads 2]
//     [--min-conf c] (drop lines below c, default 0.7) [--stretch] (stretch each line's contrast) [--widen k] [--pad p]
//
// The report gives, per region type, how many reads match Vision exactly (whitespace and case ignored) and the
// character error rate against Vision, plus every message that differs. Vision is not ground truth: compare.mjs is.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { frames, probe } from '../reader/source.mjs';
import { pickProfile, PLATE_NAMES, rect } from '../reader/gates.mjs';
import { regionLines } from '../reader/read.mjs';
import { loadRecognizer } from '../reader/rec.mjs';
import { modelFiles } from '../reader/models.mjs';
import { levenshtein } from '../lexicon.mjs';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const [video, visionPath, outPath] = args;
if (!outPath) { console.error('usage: reread.mjs <video> <vision ocr.jsonl> <out ocr.jsonl> [--model m] [--report f.md]'); process.exit(1); }
const here = fileURLToPath(new URL('..', import.meta.url));

const rows = readFileSync(visionPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const header = rows[0].profile ? rows.shift() : null;
const p = probe(video);
const P = pickProfile(`${here}profiles`, opt('--profile', header?.profile ?? 'auto'), p.width / p.height);
const fps = +opt('--fps', 4);
const width = P.refW, height = Math.round((P.refW * p.height) / p.width / 2) * 2;
const boxOf = (name) => {
  if (name === 'msg') return args.includes('--tight-msg') ? P.msgTight : P.msg;
  if (name === 'field') return P.field;
  if (name === 'preview_name') return P.previewName;
  if (name === 'preview_own') return P.previewOwn;
  const b = P.banners.find(([n]) => n === name) ?? P.plates.find(([n]) => n === name);
  return b?.[1] ?? null;
};

const files = await modelFiles(opt('--model', 'ppocrv6-small'));
const rec = await loadRecognizer({ ...files, threads: +opt('--threads', 2), widen: +opt('--widen', P.reader?.widen ?? 1) });
const want = new Map(rows.filter((r) => Object.keys(r.regions ?? {}).length).map((r) => [r.i, r]));
const lastI = Math.max(...want.keys());

const norm = (s) => s.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
const stat = {}; // region kind -> { n, exact, chars, edits }
const diffs = [];
const kind = (name) => (PLATE_NAMES.has(name) ? 'plate name' : name.endsWith('_hp') ? 'plate HP' : name.startsWith('ability') ? 'banner' : name);
let lines = 0, ms = 0;
const t0 = performance.now();
for await (const f of frames({ input: { file: video }, fps, width, height })) {
  if (f.i > lastI) break;
  const row = want.get(f.i);
  if (!row) continue;
  for (const [name, vis] of Object.entries(row.regions)) {
    const box = boxOf(name);
    if (!box) continue;
    const ls = regionLines(P, f, name, rect(P, f, box), { stretch: args.includes('--stretch'), pad: opt('--pad') ? +opt('--pad') : undefined });
    const a = performance.now();
    const res = ls.length ? await rec.read(ls) : [];
    ms += performance.now() - a; lines += ls.length;
    const mine = res.map((o, i) => ({ text: o.text, conf: o.conf, x: ls[i].x, y: ls[i].y })).filter((o) => o.text && o.conf >= +opt('--min-conf', 0.7));
    row.regions[name] = mine;
    // Vision's plate reads hold a 2× and a 1× read of the same name: compare with the distinct lines.
    const vt = norm([...new Set(vis.map((l) => l.text))].join(PLATE_NAMES.has(name) ? '' : ' ').replace(/^(.+)\1$/, '$1'));
    const mt = norm(mine.map((l) => l.text).join(' '));
    const s = (stat[kind(name)] ??= { n: 0, exact: 0, chars: 0, edits: 0, emptyV: 0, emptyM: 0 });
    s.n++;
    if (!vt) s.emptyV++;
    if (!mt) s.emptyM++;
    const d = levenshtein(vt, mt);
    if (d === 0) s.exact++;
    s.chars += Math.max(1, vt.length); s.edits += d;
    if (d && (name === 'msg' || name.startsWith('ability') || PLATE_NAMES.has(name))) diffs.push({ t: row.t, name, vision: vis.map((l) => l.text).join(' / '), mine: mine.map((l) => l.text).join(' / ') });
  }
}
const elapsed = (performance.now() - t0) / 1000;
writeFileSync(outPath, [header, ...rows].filter(Boolean).map((r) => JSON.stringify(r)).join('\n') + '\n');

const md = [
  `# Reader parity: ${files.model.split(/[\\/]/).pop()} vs Apple Vision`,
  '',
  `Video ${video.split(/[\\/]/).pop()}, profile ${P.name}, ${want.size} samples re-read; ${lines} lines in ${(ms / 1000).toFixed(1)} s of OCR (${(ms / Math.max(1, lines)).toFixed(1)} ms per line); ${elapsed.toFixed(0)} s in all.`,
  '',
  '| region | reads | same text as Vision | char. difference | Vision empty | new reader empty |',
  '| --- | --- | --- | --- | --- | --- |',
  ...Object.entries(stat).map(([k, s]) => `| ${k} | ${s.n} | ${s.exact} (${((100 * s.exact) / s.n).toFixed(0)} %) | ${((100 * s.edits) / s.chars).toFixed(1)} % | ${s.emptyV} | ${s.emptyM} |`),
  '',
  `## Differences (${diffs.length})`,
  '',
  '| t | region | Vision | new reader |',
  '| --- | --- | --- | --- |',
  ...diffs.map((d) => `| ${d.t} | ${d.name} | ${d.vision.replace(/\|/g, '\\|')} | ${d.mine.replace(/\|/g, '\\|')} |`),
].join('\n');
if (opt('--report')) writeFileSync(opt('--report'), md + '\n');
console.log(md.split('\n').slice(0, 6 + Object.keys(stat).length).join('\n'));
await rec.release();
