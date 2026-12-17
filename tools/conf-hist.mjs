#!/usr/bin/env node
// How confident the open model is on real text vs on noise, to pick a --min-conf threshold.
//   node tools/conf-hist.mjs <reread ocr.jsonl> <vision ocr.jsonl> [--regions msg,ability,ability_opp]
// Each new-reader line in the chosen regions is classed by Apple Vision's reading of the same region:
//   real  = the line (≥ 3 characters) is close to part of Vision's text (edit distance ≤ 25% of the line)
//   noise = Vision read nothing there
//   other = Vision read something the line doesn't match
// Prints a histogram of conf per class, and the lines Vision read that each threshold would drop.
import { readFileSync } from 'node:fs';
import { levenshtein } from '../lexicon.mjs';

const args = process.argv.slice(2);
const files = args.filter((a) => !a.startsWith('--'));
const ri = args.indexOf('--regions');
const regions = new Set((ri >= 0 ? args[ri + 1] : 'msg,ability,ability_opp').split(','));
const load = (p) => new Map(readFileSync(p, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => r.i != null).map((r) => [r.i, r]));
const [mine, vis] = files.map(load);
const norm = (s) => s.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
// Smallest edit distance from a to any substring of b (approximate substring match).
function subDist(a, b) {
  const A = [...a], B = [...b];
  let prev = new Array(B.length + 1).fill(0);
  for (let i = 1; i <= A.length; i++) {
    const cur = [i];
    for (let j = 1; j <= B.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (A[i - 1] === B[j - 1] ? 0 : 1));
    prev = cur;
  }
  return Math.min(...prev);
}
const bins = { real: new Array(10).fill(0), noise: new Array(10).fill(0), other: new Array(10).fill(0) };
const realLow = [];
for (const [i, r] of mine) {
  const v = vis.get(i);
  if (!v) continue;
  for (const [name, ls] of Object.entries(r.regions ?? {})) {
    if (!regions.has(name)) continue;
    const vt = norm((v.regions?.[name] ?? []).map((l) => l.text).join(''));
    for (const l of ls) {
      const t = norm(l.text);
      const cls = !vt ? 'noise' : t.length >= 3 && subDist(t, vt) <= Math.floor(t.length * 0.25) ? 'real' : 'other';
      bins[cls][Math.min(9, Math.floor(l.conf * 10))]++;
      if (cls === 'real' && l.conf < 0.8) realLow.push(`${l.conf.toFixed(2)} ${name} t=${r.t}: ${l.text}`);
    }
  }
}
console.log('| conf | real | noise | other |\n| --- | --- | --- | --- |');
for (let b = 9; b >= 0; b--) console.log(`| ${(b / 10).toFixed(1)}–${((b + 1) / 10).toFixed(1)} | ${bins.real[b]} | ${bins.noise[b]} | ${bins.other[b]} |`);
console.log(`\nReal lines under 0.8 (${realLow.length}):\n${realLow.sort().slice(0, 60).join('\n')}`);
