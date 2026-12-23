// HP read from the plates that come up during a turn, and the winner from a broadcast's win screen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadProfile, Sampler } from '../reader/gates.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const line = (text) => [{ text, conf: 1, x: 0, y: 0 }];

// ---------- parser ----------
// A battle as ocr.jsonl lines. choose(t, {slot: [name, hp]}), say(t, message), plate(t, slot, name, ...hp each 0.25 s).
function battle() {
  const rows = [];
  const add = (t, choose, regions) => rows.push({ t, choose, regions });
  return {
    choose(t, mons) {
      const regions = Object.fromEntries(Object.entries(mons).flatMap(([slot, [name, hp]]) => [[slot, line(name)], [`${slot}_hp`, line(`${hp}%`)]]));
      add(t, true, regions); add(t + 0.25, true, regions);
    },
    say(t, msg) { add(t, false, { msg: line(msg) }); },
    plate(t, slot, name, ...hps) { hps.forEach((hp, i) => add(t + i / 4, false, { [slot]: line(name), [`${slot}_hp`]: line(`${hp}%`) })); },
    win(t, samples = 3, text = 'WIN!') { for (let i = 0; i < samples; i++) add(t + i / 4, false, { result: line(text) }); },
    log() {
      const dir = mkdtempSync(join(tmpdir(), 'pokecal-tracker-'));
      try {
        const input = join(dir, 'ocr.jsonl'), out = join(dir, 'turn-log.jsonl');
        const all = [{ profile: 'broadcast-en' }, ...rows.sort((a, b) => a.t - b.t).map((r, i) => ({ frame: `s${i}`, i, ...r }))];
        writeFileSync(input, all.map((r) => JSON.stringify(r)).join('\n') + '\n');
        execFileSync(process.execPath, ['parse.mjs', input, out], { cwd: root, stdio: 'pipe' });
        return readFileSync(out, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}
const START = { you_left: ['Sneasler', 100], you_right: ['Incineroar', 100], opp_left: ['Whimsicott', 100], opp_right: ['Glimmora', 100] };
function opening() {
  const b = battle();
  b.say(1, 'Liam sent out Whimsicott and Glimmora!');
  b.say(4, 'Go! Sneasler and Incineroar!');
  b.choose(10, START);
  return b;
}
const hps = (log, species) => log.filter((e) => e.type === 'hp' && e.species === species).map((e) => [e.from, e.to, e.cause]);

test('HP fills in during the turn, before any later choose screen', () => {
  const b = opening();
  b.say(20, 'Sneasler used Dire Claw!');
  b.plate(22, 'opp_right', 'Glimmora', 100, 81, 60, 52, 52, 52);
  b.say(25, "It's super effective on the opposing Glimmora!");
  assert.deepEqual(hps(b.log(), 'Glimmora'), [[100, 52, 'move']]);
});

test('two losses in one turn are told apart, and agree with the next choose screen', () => {
  const b = opening();
  b.say(20, 'Incineroar used Flare Blitz!');
  b.plate(22, 'opp_left', 'Whimsicott', 100, 70, 41, 41, 41);
  b.say(24, "It's super effective on the opposing Whimsicott!");
  b.plate(25.75, 'you_right', 'Incineroar', 96, 90, 85, 85, 85);
  b.say(26, 'Incineroar was damaged by the recoil!');
  b.say(30, 'The opposing Glimmora used Power Gem!');
  b.plate(32, 'you_right', 'Incineroar', 85, 60, 33, 33, 33);
  b.say(34, "It's super effective on Incineroar!");
  b.choose(40, { ...START, you_right: ['Incineroar', 33], opp_left: ['Whimsicott', 41] });
  const log = b.log();
  assert.deepEqual(hps(log, 'Incineroar'), [[100, 85, 'recoil'], [85, 33, 'move']]);
  assert.deepEqual(hps(log, 'Whimsicott'), [[100, 41, 'move']]);
});

test('a neutral hit, which prints no line, is logged with its attack as soon as the plate shows it', () => {
  const b = opening();
  b.say(20, 'The opposing Whimsicott used Moonblast!');
  b.plate(22.5, 'you_left', 'Sneasler', 100, 80, 71, 64, 64, 64);
  const log = b.log();
  assert.deepEqual(hps(log, 'Sneasler'), [[100, 64, 'move']]);
  assert.deepEqual(log.find((e) => e.type === 'move').targets, ['you.left']);
});

test('a multi-hit move with one result line, or none, is one change', () => {
  for (const hits of [2, 3, 5]) for (const said of [1, 2, 3, null]) {
    const b = opening();
    b.say(20, 'Sneasler used Triple Axel!');
    for (let i = 0; i < hits; i++) b.plate(22 + i, 'opp_left', 'Whimsicott', 100 - i * 10 - 5, 90 - i * 10, 90 - i * 10, 90 - i * 10);
    if (said) b.say(21 + hits + said, "It's not very effective on the opposing Whimsicott.");
    assert.deepEqual(hps(b.log(), 'Whimsicott'), [[100, 100 - hits * 10, 'move']], `${hits} hits, line ${said}`);
  }
});

test('numbers on their way past, names not read and other text in the boxes are not HP', () => {
  const b = opening();
  b.say(20, 'Sneasler used Dire Claw!');
  b.plate(22, 'opp_right', 'Glimmora', 100, 80, 60);
  b.plate(23, 'opp_left', 'TOP', 32, 32, 32);
  b.plate(24, 'you_left', 'R', 5, 5, 5);
  assert.deepEqual(b.log().filter((e) => e.type === 'hp'), []);
});

test('a plate shown in the other slot belongs to the Pokémon it names', () => {
  const b = opening();
  b.say(20, 'Incineroar used Flare Blitz!');
  b.plate(22, 'opp_right', 'Whimsicott', 100, 60, 30, 30, 30);
  b.say(24, "It's super effective on the opposing Whimsicott!");
  const log = b.log();
  assert.deepEqual(hps(log, 'Whimsicott'), [[100, 30, 'move']]);
  assert.deepEqual(hps(log, 'Glimmora'), []);
});

test('a bare crit line belongs to the knock-out the plate shows', () => {
  const b = opening();
  b.say(20, 'Sneasler used Dire Claw!');
  b.plate(22, 'opp_right', 'Glimmora', 100, 40, 0, 0, 0);
  b.say(24, 'A critical hit!');
  b.say(26, 'The opposing Glimmora fainted!');
  assert.deepEqual(b.log().filter((e) => e.type === 'hp').map((e) => [e.species, e.from, e.to, e.crit]), [['Glimmora', 100, 0, true]]);
});

test('a bare crit line goes to the Pokémon the attack hit, never to the attacker or an earlier target', () => {
  const b = opening();
  b.say(18, 'The opposing Whimsicott used Moonblast!');
  b.plate(20, 'you_left', 'Sneasler', 100, 80, 64, 64, 64);
  b.say(24, 'Incineroar used Flare Blitz!');
  b.plate(26, 'opp_right', 'Glimmora', 100, 70, 40, 40, 40);
  b.say(28, 'A critical hit!');
  b.plate(29.5, 'you_right', 'Incineroar', 95, 90, 85, 85, 85);
  b.say(30, 'Incineroar was damaged by the recoil!');
  assert.deepEqual(b.log().filter((e) => e.type === 'hp').map((e) => [e.species, e.from, e.to, e.cause, e.crit ?? false]),
    [['Sneasler', 100, 64, 'move', false], ['Glimmora', 100, 40, 'move', true], ['Incineroar', 100, 85, 'recoil', false]]);
});

test('a hit whose plate was missed keeps its loss apart from the heal after it', () => {
  const b = opening();
  b.say(20, 'Sneasler used Dire Claw!');
  b.plate(22, 'opp_right', 'Glimmora', 100, 70, 52, 52, 52);
  b.say(24, "It's super effective on the opposing Glimmora!");
  b.say(27, 'Incineroar used Knock Off!');
  b.say(29, "It's not very effective on the opposing Glimmora.");
  b.say(33, 'The opposing Glimmora restored a little HP using its Leftovers!');
  b.plate(33, 'opp_right', 'Glimmora', 30, 36, 36, 36);
  b.choose(40, { ...START, opp_right: ['Glimmora', 36] });
  assert.deepEqual(hps(b.log(), 'Glimmora'), [[100, 52, 'move'], [52, 30, 'move'], [30, 36, 'item']]);
});

test('a heal of no fixed size after a missed plate leaves the low unread', () => {
  const b = opening();
  b.say(20, 'Sneasler used Dire Claw!');
  b.say(24, "It's super effective on the opposing Glimmora!");
  b.say(30, 'The opposing Glimmora had its HP restored.');
  b.plate(30, 'opp_right', 'Glimmora', 41, 50, 60, 66, 66, 66);
  assert.deepEqual(hps(b.log(), 'Glimmora'), [[100, null, 'move'], [null, 66, 'heal']]);
});

test('a plate misread the same way twice gives way to the choose screen', () => {
  const b = opening();
  b.say(20, 'Sneasler used Dire Claw!');
  b.plate(22, 'opp_right', 'Glimmora', 100, 70, 5, 5, 5);
  b.say(24, "It's super effective on the opposing Glimmora!");
  b.choose(40, { ...START, opp_right: ['Glimmora', 52] });
  b.say(50, 'Sneasler used Protect!');
  assert.deepEqual(hps(b.log(), 'Glimmora'), [[100, 52, 'move']]);
});

test('a plate that comes up long after its attack is in the log before the next message', () => {
  const b = opening();
  b.say(20, 'The opposing Whimsicott used Moonblast!');
  b.plate(25, 'you_left', 'Sneasler', 100, 80, 64, 64, 64);
  assert.deepEqual(hps(b.log(), 'Sneasler'), [[100, 64, 'move']]);
});

// The last turn of a game: the opponent's last two faint and no "lost" line comes.
function lastTurn() {
  const b = opening();
  b.say(20, 'Sneasler used Dire Claw!');
  b.plate(22, 'opp_left', 'Whimsicott', 100, 50, 0, 0, 0);
  b.say(24, 'The opposing Whimsicott fainted!');
  b.say(28, 'The opposing Glimmora used Power Gem!');
  b.plate(30, 'you_right', 'Incineroar', 100, 70, 44, 44, 44);
  b.say(32, "It's super effective on Incineroar!");
  return b;
}

test('the last turn gets its HP, and the win screen gives the winner', () => {
  const b = lastTurn();
  b.say(36, 'Incineroar used Flare Blitz!');
  b.plate(38, 'opp_right', 'Glimmora', 100, 50, 0, 0, 0);
  b.say(40, 'The opposing Glimmora fainted!');
  b.win(42);
  const log = b.log();
  assert.deepEqual(hps(log, 'Incineroar'), [[100, 44, 'move']]);
  assert.deepEqual(hps(log, 'Glimmora'), [[100, 0, 'move']]);
  assert.deepEqual(log.filter((e) => e.type === 'end').map((e) => [e.t, e.winner, e.conf]), [[42, 'you', 'likely']]);
});

test('a win screen with Pokémon standing on both sides ends the game without naming a winner', () => {
  const b = lastTurn();
  b.win(42);
  assert.deepEqual(b.log().filter((e) => e.type === 'end').map((e) => [e.winner, e.conf]), [[null, 'unsure']]);
});

test('one sample that reads WIN, or another text there, does not end a game', () => {
  const b = lastTurn();
  b.win(36, 1);
  b.win(38, 3, 'GAME');
  b.choose(45, { you_left: ['Sneasler', 100], you_right: ['Incineroar', 44], opp_right: ['Glimmora', 100] });
  b.say(48, 'Sneasler used Protect!');
  const log = b.log();
  assert.deepEqual(log.filter((e) => e.type === 'end'), []);
  assert.equal(log.filter((e) => e.type === 'turn').length, 2);
});

// ---------- reader ----------
const P = loadProfile(join(root, 'profiles', 'broadcast-en.json'));
// A dark frame with `n` white 4 px bars, 10 px apart, in each box; or a box filled as the win screen is.
function frame(bars, win) {
  const f = { data: new Uint8Array(P.refW * P.refH * 3).fill(20), width: P.refW, height: P.refH };
  const px = (x, y, c) => f.data.set(c, (y * f.width + x) * 3);
  for (const [name, n] of Object.entries(bars)) {
    const [x, y] = P.plates.find(([k]) => k === name)[1];
    for (let i = 0; i < n; i++) for (let dy = 0; dy < 20; dy++) for (let dx = 0; dx < 8; dx++) if (dy % 10 < 4) px(x + 4 + i * 10 + dx, y + 6 + dy, [255, 255, 255]);
  }
  if (win) { const [x, y, w, h] = P.result.box; for (let j = 0; j < h - 40; j++) for (let i = 0; i < w; i++) px(x + i, y + j, i % 10 < 4 ? [246, 252, 254] : [200, 25, 40]); }
  return f;
}

test('a plate during a turn is read while its number moves and twice more, then left alone', () => {
  const s = new Sampler(P);
  const up = (n) => frame({ opp_left: 10, opp_left_hp: n });
  const reads = [frame({}), up(9), up(7), up(5), up(5), up(5), up(5), up(5), frame({}), up(5)].map((f, i) => s.next(f, i / 4).plates.map((p) => p[0]).join());
  assert.deepEqual(reads, ['', 'opp_left', 'opp_left', 'opp_left', 'opp_left', 'opp_left', '', '', '', 'opp_left']);
});

test('an HP box without a name beside it is not read, nor is any plate where the profile does not ask for it', () => {
  assert.deepEqual(new Sampler(P).next(frame({ opp_left_hp: 9 }), 0).plates, []);
  assert.deepEqual(new Sampler({ ...P, hpDuringTurn: false }).next(frame({ opp_left: 10, opp_left_hp: 9 }), 0).plates, []);
});

test('the win box is read only on a red ground with white letters', () => {
  const regions = (f) => new Sampler(P).next(f, 0).jobs.map((j) => j[0]);
  assert.ok(regions(frame({}, true)).includes('result'));
  assert.ok(!regions(frame({})).includes('result'));
});

// ---------- a real broadcast ----------
// Gdańsk games 2 and 3: the saved OCR lines (HP on choose screens only) with the plates and win screens read between
// them added, scored against the hand-checked truth. Without the plates game 2 has 67 of 77 exact and game 3 has 25 of 26.
const PLACE = { yl: 'you_left', yr: 'you_right', ol: 'opp_left', or: 'opp_right' };
function gdansk() {
  const dir = join(root, 'fixtures', 'floette-window2');
  const [head, ...rows] = readFileSync(join(dir, 'ocr.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  for (const l of readFileSync(join(dir, 'plates-during-turns.txt'), 'utf8').split('\n').filter((x) => x && !x.startsWith('#'))) {
    const [start, place, name, ...values] = l.split(' ');
    let t = +start;
    for (const v of values) {
      const [hp, n = 1] = v.split('x');
      for (let i = 0; i < +n; i++, t += 0.25) {
        if (i > 2) continue; // the reader stops at a number that stands still
        rows.push({ t, choose: false, regions: { [PLACE[place]]: line(name), [`${PLACE[place]}_hp`]: line(`${hp}%`) } });
      }
    }
  }
  for (const t of [220.75, 900.75, 1362.25]) for (const d of [0, 0.25, 0.5]) rows.push({ t: t + d, choose: false, regions: { result: line('WIN!') } });
  return [head, ...rows.sort((a, b) => a.t - b.t)].map((r) => JSON.stringify(r)).join('\n') + '\n';
}

test('every event of Gdańsk games 2 and 3 is exact with the plates read during turns', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-tracker-'));
  try {
    const input = join(dir, 'ocr.jsonl'), out = join(dir, 'turn-log.jsonl');
    writeFileSync(input, gdansk());
    execFileSync(process.execPath, ['parse.mjs', input, out], { cwd: root, stdio: 'pipe' });
    for (const [game, n] of [[2, 77], [3, 26]]) {
      const report = execFileSync(process.execPath, ['compare.mjs', out, '--truth', join('truth', `floette-g${game}.json`)], { cwd: root, encoding: 'utf8' });
      assert.match(report, new RegExp(`\\*\\*all\\*\\* \\| ${n} \\| ${n} \\| ${n} \\| ${n} \\|`));
    }
    const log = readFileSync(out, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    // The forfeit's win screen names nobody; game 2 ends on "Liam lost!"; game 3 has only the win screen.
    assert.deepEqual(log.filter((e) => e.type === 'end').map((e) => [e.t, e.winner]), [[220, null], [899.75, 'you'], [1362.25, 'you']]);
    // Game 1 is cut in: Incineroar came in at 48%, so its plate standing at 48% is no loss from 100%.
    assert.deepEqual(hps(log.slice(0, log.findIndex((e) => e.game === 2)), 'Incineroar'), [[48, 48, 'move'], [48, 35, 'status']]);
    assert.deepEqual(log.filter((e) => e.type === 'hp' && (e.from == null || e.to == null)), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
