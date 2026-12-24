// Drop place-bearing sentences from the readings; see which places pass gives back the full-reading log.
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync, rmSync } from 'node:fs';
import { join, basename } from 'node:path';
const repo = new URL('..', import.meta.url).pathname;
const PIV = new Set(['U-turn', 'Volt Switch', 'Flip Turn', 'Parting Shot', 'Teleport', 'Baton Pass', 'Shed Tail', 'Chilly Reception']);
const KINDS = new Set(['withdraw-you', 'withdraw-opp', 'return-you', 'return', 'item-switch', 'sendout-you', 'sendout-opp', 'drag-out', 'faint']);
const inputs = process.argv.slice(2);
const run = (ocr, team, env, tag) => {
  const out = `/tmp/bf/h-${process.pid}-${tag}.jsonl`;
  execFileSync('node', [join(repo, 'parse.mjs'), ocr, out, ...(team ? ['--team', team] : [])], { env: { ...process.env, ...env }, stdio: 'ignore' });
  return readFileSync(out, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
};
const key = (log) => {
  let turn = 0; const ks = [];
  for (const e of log) {
    if (e.type === 'match') turn += 1000;
    if (e.type === 'turn') turn++;
    if (e.type === 'switch') ks.push(`${turn} sw ${e.side} ${e.slot} ${e.out}>${e.in}`);
    if (e.type === 'faint') ks.push(`${turn} ft ${e.side} ${e.slot} ${e.species}`);
  }
  return ks.sort();
};
const diff = (ref, got) => { const r = [...ref], extra = []; for (const k of got) { const i = r.indexOf(k); if (i >= 0) r.splice(i, 1); else extra.push(k); } return { missing: r, extra }; };
const total = { A: { ok: 0, miss: 0, extra: 0 }, B: { ok: 0, miss: 0, extra: 0 }, n: 0, bothOk: 0, onlyA: 0, onlyB: 0, neither: 0 };
const detail = [];
for (const ocr of inputs) {
  const dir = join(ocr, '..'), team = existsSync(join(dir, 'team.txt')) ? join(dir, 'team.txt') : null, name = basename(dir);
  const dump = `/tmp/bf/h-${process.pid}-lines.jsonl`; rmSync(dump, { force: true });
  const refLog = run(ocr, team, { DUMP_LINES: dump }, 'ref'), ref = key(refLog);
  const refB = key(run(ocr, team, { PLACES: 'board' }, 'refb'));
  const d0 = diff(ref, refB);
  console.log(`== ${name}: full readings, B vs A: missing ${d0.missing.length}, extra ${d0.extra.length}`, d0.missing, d0.extra);
  const seen = new Set(); const lines = readFileSync(dump, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((l) => !seen.has(l.t) && seen.add(l.t));
  // turn bounds per game
  const bounds = []; let cur = null;
  for (const e of refLog) { if (e.type === 'match') { cur = { turns: [], end: Infinity }; bounds.push(cur); } if (e.type === 'turn') cur.turns.push(e.t); if (e.type === 'end') cur.end = e.t; }
  const pivT = new Set(refLog.filter((e) => e.type === 'move' && PIV.has(e.move)).map((e) => e.t));
  const turnOf = (t) => { for (const [gi, g] of bounds.entries()) { if (!g.turns.length || t < g.turns[0]) continue; const nextStart = bounds[gi + 1]?.turns[0] ?? Infinity; if (t >= nextStart) continue; const i = g.turns.findLastIndex((x) => x <= t); return { id: `${gi}:${i}`, last: i === g.turns.length - 1 }; } return null; };
  const cand = lines.filter((l) => (KINDS.has(l.kind) || (l.kind === 'move' && pivT.has(l.t))) && turnOf(l.t)).map((l) => ({ ...l, turn: turnOf(l.t) }));
  const trials = cand.map((c) => [c]);
  for (let i = 0; i + 1 < cand.length; i++) if (cand[i].turn.id === cand[i + 1].turn.id) trials.push([cand[i], cand[i + 1]]);
  const per = { n: 0, A: 0, B: 0 };
  for (const tr of trials) {
    const DROP = tr.map((c) => c.t).join(',');
    // REF=self: each pass against its own log of the full readings (where the two differ on those).
    const a = diff(ref, key(run(ocr, team, { DROP }, 'a'))), b = diff(process.env.REF === 'self' ? refB : ref, key(run(ocr, team, { DROP, PLACES: 'board' }, 'b')));
    const okA = !a.missing.length && !a.extra.length, okB = !b.missing.length && !b.extra.length;
    total.n++; per.n++; if (okA) { total.A.ok++; per.A++; } if (okB) { total.B.ok++; per.B++; }
    total.A.miss += a.missing.length; total.A.extra += a.extra.length; total.B.miss += b.missing.length; total.B.extra += b.extra.length;
    total[okA && okB ? 'bothOk' : okA ? 'onlyA' : okB ? 'onlyB' : 'neither']++;
    if (okA !== okB || JSON.stringify(a) !== JSON.stringify(b)) detail.push({ name, last: tr[0].turn.last, drop: tr.map((c) => `${c.t} ${c.kind} ${c.text}`), A: a, B: b });
  }
  console.log(`   ${name}: ${cand.length} lines, ${per.n} trials, A recovers ${per.A}, B recovers ${per.B}`);
}
console.log(JSON.stringify(total));
import { writeFileSync } from 'node:fs';
writeFileSync(`/tmp/bf/detail-${process.pid}.json`, JSON.stringify(detail, null, 1));
console.log('detail', `/tmp/bf/detail-${process.pid}.json`, detail.length);
