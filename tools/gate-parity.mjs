#!/usr/bin/env node
// Gate parity: which samples each reader classed as choose screens and which regions it read, track.mjs vs fasttrack.
//   node tools/gate-parity.mjs <track ocr.jsonl> <fasttrack ocr.jsonl>
// A read counts as matched if the other run read the same region within ±1 sample.
import { readFileSync } from 'node:fs';

const load = (p) => readFileSync(p, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => r.i != null);
const [a, b] = process.argv.slice(2).filter((x) => !x.startsWith('--')).map(load);
if (!b) { console.error('usage: gate-parity.mjs <track ocr.jsonl> <fasttrack ocr.jsonl>'); process.exit(1); }
const lastI = Math.min(a.at(-1).i, b.at(-1).i);
const chooseSet = (rows) => new Set(rows.filter((r) => r.choose && r.i < lastI).map((r) => r.i));
const ca = chooseSet(a), cb = chooseSet(b);
const onlyA = [...ca].filter((i) => !cb.has(i)), onlyB = [...cb].filter((i) => !ca.has(i));
console.log(`choose samples: track ${ca.size}, fasttrack ${cb.size}; both ${ca.size - onlyA.length}; only track ${onlyA.length}${onlyA.length ? ` (${onlyA.slice(0, 12).join(', ')}…)` : ''}; only fasttrack ${onlyB.length}${onlyB.length ? ` (${onlyB.slice(0, 12).join(', ')}…)` : ''}`);
const reads = (rows) => {
  const m = {};
  for (const r of rows) if (r.i < lastI) for (const k of Object.keys(r.regions ?? {})) (m[k] ??= new Map()).set(r.i, r);
  return m;
};
const ra = reads(a), rb = reads(b);
console.log('\n| region | track | fasttrack | matched (±1) | only track | only fasttrack |\n| --- | --- | --- | --- | --- | --- |');
for (const k of [...new Set([...Object.keys(ra), ...Object.keys(rb)])].sort()) {
  const A = ra[k] ?? new Map(), B = rb[k] ?? new Map();
  const near = (S, i) => S.has(i) || S.has(i - 1) || S.has(i + 1);
  const oa = [...A.keys()].filter((i) => !near(B, i)), ob = [...B.keys()].filter((i) => !near(A, i));
  console.log(`| ${k} | ${A.size} | ${B.size} | ${A.size - oa.length} | ${oa.length} | ${ob.length} |`);
  if (process.argv.includes('--list')) {
    for (const i of ob.slice(0, 20)) console.log(`  only fasttrack ${k} t=${B.get(i).t}: ${(B.get(i).regions[k] ?? []).map((l) => l.text).join(' / ')}`);
    for (const i of oa.slice(0, 20)) console.log(`  only track ${k} t=${A.get(i).t}: ${(A.get(i).regions[k] ?? []).map((l) => l.text).join(' / ')}`);
  }
}
