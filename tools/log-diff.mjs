#!/usr/bin/env node
// Compares two turn logs of the same video (e.g. the Swift/Vision reader vs track.mjs) where there is no truth file.
//   node tools/log-diff.mjs <a turn-log.jsonl> <b turn-log.jsonl> [--a-name swift] [--b-name track]
// Events are compared without t, src, conf, raw and video, in order, per game; prints a count per type and an
// aligned list of the events only one side has (a longest-common-subsequence alignment).
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const files = args.filter((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const [an, bn] = [opt('--a-name', 'a'), opt('--b-name', 'b')];
const load = (p) => readFileSync(p, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const key = (e) => JSON.stringify(Object.fromEntries(Object.entries(e).filter(([k]) => !['t', 'src', 'conf', 'raw', 'video'].includes(k)).sort()));
const [A, B] = files.map(load);
const ka = A.map(key), kb = B.map(key);
// LCS table.
const n = ka.length, m = kb.length;
const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = ka[i] === kb[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
const onlyA = [], onlyB = [];
let i = 0, j = 0;
while (i < n || j < m) {
  if (i < n && j < m && ka[i] === kb[j]) { i++; j++; }
  else if (j < m && (i >= n || L[i][j + 1] >= L[i + 1][j])) onlyB.push(B[j++]);
  else onlyA.push(A[i++]);
}
const count = (xs) => xs.reduce((c, e) => ({ ...c, [e.type]: (c[e.type] ?? 0) + 1 }), {});
const ca = count(A), cb = count(B), co = count(onlyA), cob = count(onlyB);
console.log(`same: ${L[0][0]} events; only ${an}: ${onlyA.length}; only ${bn}: ${onlyB.length}\n`);
console.log(`| type | ${an} | ${bn} | only ${an} | only ${bn} |\n| --- | --- | --- | --- | --- |`);
for (const t of [...new Set([...Object.keys(ca), ...Object.keys(cb)])]) console.log(`| ${t} | ${ca[t] ?? 0} | ${cb[t] ?? 0} | ${co[t] ?? 0} | ${cob[t] ?? 0} |`);
const show = (e) => `t=${e.t} ${key(e)}${e.raw ? `  raw: ${String(e.raw).slice(0, 80)}` : ''}`;
console.log(`\nOnly ${an}:\n${onlyA.map(show).join('\n') || '(none)'}\n\nOnly ${bn}:\n${onlyB.map(show).join('\n') || '(none)'}`);
