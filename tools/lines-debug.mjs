#!/usr/bin/env node
// Shows how a region is split into lines and what the model reads in each, to debug a crop.
//   node tools/lines-debug.mjs <image or video> --region <name> [--t seconds (video)] [--profile ipad-zh] [--out dir] [--stretch]
// Region names: msg, field, a banner name (ability, ability_opp) or a plate box (opp_left, you_left_hp, …).
// Writes <out>/<region>.png (the crop with each line's box drawn in red) and prints each line's box, text and conf.
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { frames, probe } from '../reader/source.mjs';
import { pickProfile, rect } from '../reader/gates.mjs';
import { regionLines } from '../reader/read.mjs';
import { loadRecognizer } from '../reader/rec.mjs';
import { modelFiles } from '../reader/models.mjs';
import { writePNG } from '../reader/png.mjs';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const src = args[0];
const here = fileURLToPath(new URL('..', import.meta.url));
const p = probe(src);
const P = pickProfile(`${here}profiles`, opt('--profile', 'auto'), p.width / p.height);
const width = P.refW, height = Math.round((P.refW * p.height) / p.width / 2) * 2;
let f = null;
for await (const fr of frames({ input: { file: src, from: opt('--t') ? +opt('--t') : undefined }, fps: /\.(png|jpe?g|bmp|webp)$/i.test(src) ? null : 1, width, height })) { f = fr; break; }
const out = opt('--out', '.');
mkdirSync(out, { recursive: true });
const files = await modelFiles(opt('--model', 'ppocrv6-small'));
const rec = await loadRecognizer({ ...files, widen: +opt('--widen', P.reader?.widen ?? 1) });
for (const name of opt('--region', 'msg').split(',')) {
  const box = name === 'msg' ? P.msg : name === 'field' ? P.field : (P.banners.find(([n]) => n === name) ?? P.plates.find(([n]) => n === name) ?? [])[1]
    ?? (name === 'preview_own' ? P.previewOwn : name === 'preview_name' ? P.previewName : null);
  if (!box) { console.log(`${name}: no such region in ${P.name}`); continue; }
  const r = rect(P, f, box);
  const ls = regionLines(P, f, name, r, { stretch: args.includes('--stretch'), pad: opt('--pad') ? +opt('--pad') : undefined });
  const res = ls.length ? await rec.read(ls) : [];
  // Draw the line boxes on a copy of the crop.
  const img = { data: Buffer.from(f.data), width: f.width, height: f.height };
  for (const l of ls) {
    const [x, y, w, h] = l.box;
    for (let i = 0; i < w; i++) for (const yy of [y, y + h - 1]) img.data.set([255, 0, 0], (yy * f.width + x + i) * 3);
    for (let j = 0; j < h; j++) for (const xx of [x, x + w - 1]) img.data.set([255, 0, 0], ((y + j) * f.width + xx) * 3);
  }
  writePNG(`${out}/${name}.png`, img, r);
  console.log(`${name} box ${r.join(',')}: ${ls.length} lines`);
  ls.forEach((l, i) => console.log(`  [${l.box.join(',')}] ${res[i].conf.toFixed(2)} ${JSON.stringify(res[i].text)}`));
}
await rec.release();
