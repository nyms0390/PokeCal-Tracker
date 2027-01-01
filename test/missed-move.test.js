// A move that missed is marked on its line of the turn log (`missed`, docs/design.md): a fixture's reading with a
// miss message added, through the parser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const fixture = (name, file = 'turn-log.jsonl') => readFileSync(join(root, 'fixtures', name, file), 'utf8');

// A fixture's reading with lines changed, through the parser.
function parsed(name, change) {
  const rows = change(fixture(name, 'ocr.jsonl').trim().split('\n').map((l) => JSON.parse(l)));
  rows.sort((a, b) => (a.profile ? -1 : b.profile ? 1 : a.t - b.t));
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-totals-'));
  try {
    writeFileSync(join(dir, 'ocr.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    execFileSync(process.execPath, ['parse.mjs', join(dir, 'ocr.jsonl'), join(dir, 'turn-log.jsonl')], { cwd: root, stdio: 'pipe' });
    return readFileSync(join(dir, 'turn-log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const said = (t, text) => ({ t, frame: `x${t}`, i: 0, regions: { msg: [{ text, conf: 1, x: 0.1, y: 0.85 }] } });

test('a move that missed says so on its line, with the target the message names', () => {
  // Game 2 of live-2: the opponent's Head Smash at 991.77 s, with a miss line after it.
  const zh = parsed('live-2', (rows) => [...rows, said(993.1, '沒有擊中八爪武師！')]);
  const smash = zh.find((e) => e.type === 'move' && e.move === 'Head Smash' && e.t === 991.77);
  assert.deepEqual([smash.targets, smash.missed], [['you.left'], ['you.left']]);
  // No other line of the log changed, and no other move carries the mark.
  const plain = fixture('live-2').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(zh.filter((e) => e.type === 'move' && e.missed).length, 1);
  assert.deepEqual(zh.filter((e) => e !== smash && e.type === 'move').map((e) => e.raw), plain.filter((e) => e.type === 'move' && e.t !== 991.77).map((e) => e.raw));
  assert.ok(plain.every((e) => !('missed' in e)), 'a log with no miss has no such field');

  // The broadcast: Fake Out at 188.25 s, its hit's line at 191.25 s replaced by the miss.
  const en = parsed('floette-window2', (rows) => [...rows.filter((r) => r.t !== 191.25), said(191.25, 'The opposing Glimmora avoided the attack!')]);
  const fake = en.find((e) => e.type === 'move' && e.move === 'Fake Out' && e.t === 188.25);
  assert.deepEqual([fake.targets, fake.missed], [['opp.right'], ['opp.right']]);
  assert.ok(!en.some((e) => e.type === 'hp' && e.t === 191.25), 'a missed move took no HP');
  // A message that names the user and no target: the move missed, whom is not said.
  const own = parsed('floette-window2', (rows) => [...rows.filter((r) => r.t !== 191.25), said(191.25, "Rillaboom's attack missed!")]);
  assert.deepEqual(own.find((e) => e.type === 'move' && e.move === 'Fake Out' && e.t === 188.25).missed, []);
});
