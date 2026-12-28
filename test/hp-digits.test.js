// HP numbers read with a digit too many or too few, and changes of a known size read while the number still ran, as in
// the owner's two captures of 2026-12-27 (iPad, Traditional Chinese).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const lines = (...texts) => texts.map((text, i) => ({ conf: 1, x: 0, y: i / 2, text }));
const START = { you_left: ['智揮猩', '197/197'], you_right: ['巨金怪', '177/177'], opp_left: ['愛管侍', '100%'], opp_right: ['紅蓮鎧騎', '100%'] };

// One battle from its leads and first choose screen (at 10 s) on -> its turn log.
function parsed(build) {
  const rows = [], add = (t, choose, regions) => rows.push({ t, choose, regions });
  const b = {
    say: (t, ...msg) => add(t, false, { msg: lines(...msg) }),
    plate: (t, slot, name, ...hps) => hps.forEach((hp, i) => add(t + i / 4, false, { [slot]: lines(name), [`${slot}_hp`]: lines(hp) })),
    choose: (t, mons = {}) => { for (const at of [t, t + 0.25]) add(at, true, Object.fromEntries(Object.entries({ ...START, ...mons }).flatMap(([slot, [name, hp]]) => [[slot, lines(name)], [`${slot}_hp`, lines(hp)]]))); },
  };
  b.say(1, 'RIVAL03派出了', '愛管侍和紅蓮鎧騎！'); b.say(4, '上吧！', '智揮猩！巨金怪！'); b.choose(10);
  build(b);
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-tracker-'));
  try {
    const input = join(dir, 'ocr.jsonl'), out = join(dir, 'turn-log.jsonl');
    writeFileSync(input, [{ profile: 'ipad-zh' }, ...rows.sort((x, y) => x.t - y.t).map((r, i) => ({ frame: `s${i}`, i, ...r }))].map((r) => JSON.stringify(r)).join('\n') + '\n');
    execFileSync(process.execPath, ['parse.mjs', input, out], { cwd: root, stdio: 'pipe' });
    return readFileSync(out, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const hps = (log, species) => log.filter((e) => e.type === 'hp' && e.species === species).map((e) => [e.from, e.to, e.cause]);
const shown = (log, side, slot) => log.filter((e) => e.type === 'turn').map((e) => e.active[side][slot].hp.pct ?? e.active[side][slot].hp.cur);
const hit = (b, t) => b.say(t, '對手的紅蓮鎧騎使出了', '精神衝擊！');

test('the "/" read as one letter with the first digit after it leaves the number before it whole', () => {
  for (const [raw, cur] of [['171n77', 171], ['150n77', 150], ['177m77', 177], ['17n77', 17]]) {
    const log = parsed((b) => { hit(b, 20); b.choose(40, { you_right: ['巨金怪', raw] }); });
    assert.deepEqual(shown(log, 'you', 'right'), [177, cur], raw);
  }
});

test('a digit too many that comes and goes with no heal is no change of HP', () => {
  const log = parsed((b) => {
    hit(b, 20);
    b.plate(22, 'you_right', '巨金怪', '93/177', '38/177', '38/177', '38/177');
    b.plate(24.5, 'you_right', '巨金怪', '138/177', '138/177', '138/177');
    b.plate(36, 'you_right', '巨金怪', '38/177', '38/177', '38/177');
    b.choose(40, { you_right: ['巨金怪', '38/177'] });
  });
  assert.deepEqual(hps(log, 'Metagross'), [[177, 38, 'move']]);
});

test('a digit lost on a choose screen is put back, also before any other number of that Pokémon was read', () => {
  const log = parsed((b) => {
    b.say(20, '智揮猩使出了', '守住！');
    b.choose(30, { opp_left: ['愛管侍', '10%'] });
    b.plate(34, 'opp_left', '愛管侍', '100%', '100%', '100%');
    b.say(38, '智揮猩使出了', '守住！');
    b.choose(50);
  });
  assert.deepEqual(shown(log, 'opp', 'left'), [100, 100, 100]);
  assert.deepEqual(hps(log, 'Indeedee'), []);
});

test('a Pokémon that is hit to a tenth and heals back to full did both', () => {
  const log = parsed((b) => {
    hit(b, 20);
    b.plate(22, 'opp_left', '愛管侍', '10%', '10%', '10%');
    b.say(30, '對手的愛管侍的', '體力回復了！');
    b.plate(31, 'opp_left', '愛管侍', '50%', '100%', '100%', '100%');
    b.choose(40);
  });
  assert.deepEqual(hps(log, 'Indeedee').map(([from, to]) => [from, to]), [[100, 10], [10, 100]]);
});

test('the same digit misread twice is dropped twice, and the number read right stays', () => {
  const log = parsed((b) => {
    hit(b, 20);
    b.plate(22, 'you_right', '巨金怪', '93/177', '38/177', '38/177', '38/177');
    for (const t of [40, 60, 80]) { b.choose(t, { you_right: ['巨金怪', '38/177'] }); if (t < 80) { b.say(t + 5, '智揮猩使出了', '守住！'); b.plate(t + 8, 'you_right', '巨金怪', '138/177', '138/177', '138/177'); } }
  });
  assert.deepEqual(shown(log, 'you', 'right'), [177, 38, 38, 38]);
  assert.deepEqual(hps(log, 'Metagross'), [[177, 38, 'move']]);
});

test('numbers that go to and fro and end with the other one are left as read', () => {
  const log = parsed((b) => {
    hit(b, 20);
    b.plate(22, 'you_right', '巨金怪', '138/177', '138/177', '138/177');
    for (const [t, hp] of [[40, '38/177'], [60, '138/177'], [80, '38/177']]) { b.choose(t, { you_right: ['巨金怪', hp] }); b.say(t + 5, '智揮猩使出了', '守住！'); }
  });
  assert.deepEqual(shown(log, 'you', 'right'), [177, 38, 138, 38]);
});

test('a hit and a way back to the same number that were really there stay', () => {
  const at = (then) => parsed((b) => {
    hit(b, 20);
    b.plate(22, 'opp_left', '愛管侍', '80%', '56%', '56%', '56%');
    b.choose(30, { opp_left: ['愛管侍', '56%'] });
    hit(b, 35);
    b.plate(37, 'opp_left', '愛管侍', '30%', '6%', '6%', '6%');
    then(b);
  });
  const back = { opp_left: ['愛管侍', '56%'] };
  const losses = (log) => hps(log, 'Indeedee').map(([from, to]) => `${from}-${to}`);
  assert.deepEqual(losses(at((b) => { b.say(44, '對手的愛管侍的', '體力回復了！'); b.choose(60, back); })), ['100-56', '56-6', '6-56'], 'the heal line came long before the next number');
  assert.deepEqual(losses(at((b) => { b.plate(44, 'opp_left', '愛管侍', '20%', '35%', '48%', '56%', '56%', '56%'); b.choose(60, back); })), ['100-56', '56-6', '6-56'], 'its number was seen running');
  const benched = at((b) => {
    b.choose(50, { opp_left: ['愛管侍', '6%'] });
    b.say(55, 'RIVAL03收回了', '愛管侍！'); b.say(57, 'RIVAL03派出了', '智揮猩！');
    b.choose(70, { opp_left: ['智揮猩', '100%'] });
    b.say(75, 'RIVAL03收回了', '智揮猩！'); b.say(77, 'RIVAL03派出了', '愛管侍！');
    b.choose(90, back);
  });
  assert.equal(benched.filter((e) => e.type === 'turn')[2].active.opp.left.hp.pct, 6, 'it healed on the bench (Regenerator)');
});

test('a heal of a known size whose number was read on its way is one heal, to where it stopped', () => {
  const healed = (then) => hps(parsed((b) => {
    b.say(15, '腳下青草如茵！');
    hit(b, 20);
    b.plate(22, 'you_right', '巨金怪', '160/177', '138/177', '138/177', '138/177');
    b.plate(30, 'you_right', '巨金怪', '143/177', '143/177', '143/177');
    b.say(31, '巨金怪的', '體力回復了！');
    then(b);
  }), 'Metagross');
  // 1/16 of 177 is 11: from 138 to 149.
  assert.deepEqual(healed((b) => { b.plate(36, 'you_right', '巨金怪', '149/177', '149/177', '149/177'); b.choose(40, { you_right: ['巨金怪', '149/177'] }); }), [[177, 138, 'move'], [138, 149, 'terrain']]);
  assert.deepEqual(healed((b) => b.choose(40, { you_right: ['巨金怪', '149/177'] })), [[177, 138, 'move'], [138, 149, 'terrain']], 'seen on the choose screen only');
  assert.deepEqual(healed((b) => b.choose(40, { you_right: ['巨金怪', '170/177'] })).at(-1), [143, 170, 'unknown'], 'more than the heal gives is another change');
});
