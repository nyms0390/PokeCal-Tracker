// When a match's first turn begins: a menu can look like the choose screen, and a capture is usually started before
// the battle, so parse.mjs must not count such a screen as turn 1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const line = (text) => ({ text, conf: 0.95, x: 0.1, y: 0.4 });
const choose = (t, regions = {}) => ({ t, choose: true, regions: Object.fromEntries(Object.entries(regions).map(([k, v]) => [k, v ? [line(v)] : []])) });
const msg = (t, text) => ({ t, choose: false, regions: { msg: text ? [line(text)] : [] } });
const PLATES = { opp_left: '烈咬陸鯊', opp_right: '仆刀將軍', opp_left_hp: '100%', opp_right_hp: '100%', you_left: '愛管侍', you_right: '雷吉鐸拉戈', you_left_hp: '177/177', you_right_hp: '275/275' };
const EMPTY = Object.fromEntries(Object.keys(PLATES).map((k) => [k, '']));

function parse(frames) {
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-turn-start-'));
  try {
    const ocr = join(dir, 'ocr.jsonl'), out = join(dir, 'turn-log.jsonl');
    writeFileSync(ocr, `${[{ profile: 'ipad-zh' }, ...frames.map((f, i) => ({ frame: `s${String(i).padStart(5, '0')}`, i, ...f }))].map((f) => JSON.stringify(f)).join('\n')}\n`);
    const r = spawnSync(process.execPath, [join(root, 'parse.mjs'), ocr, out], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return readFileSync(out, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const turns = (events) => events.filter((e) => e.type === 'turn').map((e) => e.t);

test('a menu taken for the choose screen before any battle starts no turn', () => {
  // As a capture of the iPad gave it: four samples of a menu, whose only text was the player's points.
  const menu = [choose(5.94), choose(6.2, EMPTY), choose(6.43, EMPTY), choose(6.68, { ...EMPTY, opp_right: '49,400VP' }), msg(20, '想打幾場寶可夢對戰都沒問題呢。')];
  assert.deepEqual(parse(menu).filter((e) => e.type !== 'match'), []);
});

test('a choose screen with its plates read starts a turn, also when no battle text came before it', () => {
  assert.deepEqual(turns(parse([msg(0.5, ''), choose(3), choose(3.25, PLATES), choose(3.5, PLATES), msg(9, '愛管侍使出了看我嘛！')])), [3]);
  assert.deepEqual(turns(parse([msg(0.5, ''), choose(3), choose(3.25, PLATES), choose(3.5, PLATES)])), [3]);
});

test('an HP read without its slash or percent sign still shows a battle, and a menu number does not', () => {
  const plates = (hp) => ({ ...PLATES, opp_left_hp: '', opp_right_hp: '', you_left_hp: '', you_right_hp: '', ...hp });
  const first = (hp) => turns(parse([msg(0.5, ''), choose(3), choose(3.25, plates(hp)), choose(3.5, plates(hp))]));
  // The slash comes back as a digit, as a letter, or not at all; a hurt Pokémon has no equal halves to go by.
  for (const own of ['1777177', '177n77', '177177', '1207177']) assert.deepEqual(first({ you_left_hp: own }), [3], own);
  assert.deepEqual(first({ opp_left_hp: '100' }), [3]);
  for (const other of ['49,400VP', '3', 'No.12']) assert.deepEqual(first({ opp_left_hp: other }), [], other);
});
