// The HP account of a turn (turn-solver.mjs, hpAccounts): what the plates showed and what the lines said, explained
// as the changes the game allows. Built readings, through the parser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { valueSighting } from '../sightings.mjs';
import { COST, hpAccounts } from '../turn-solver.mjs';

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
  b.say(1, 'Rival sent out Whimsicott and Glimmora!');
  b.say(4, 'Go! Sneasler and Incineroar!');
  b.choose(10, START);
  return b;
}
const hps = (log, species) => log.filter((e) => e.type === 'hp' && e.species === species).map((e) => [e.from, e.to, e.cause]);

const moves = (log) => log.filter((e) => e.type === 'move').map((e) => [e.move, e.targets]);

test('a number read twice on its way down is part of the one hit', () => {
  const b = opening();
  b.say(20, 'Sneasler used Dire Claw!');
  b.plate(22, 'opp_right', 'Glimmora', 100, 80, 80, 61, 52, 52, 52);
  b.say(25, "It's super effective on the opposing Glimmora!");
  b.choose(40, { ...START, opp_right: ['Glimmora', 52] });
  assert.deepEqual(hps(b.log(), 'Glimmora'), [[100, 52, 'move']]);
});

test('one sample with a digit lost among good ones is no change', () => {
  const b = opening();
  b.say(20, 'Sneasler used Dire Claw!');
  b.plate(22, 'opp_right', 'Glimmora', 100, 70, 52, 52, 52, 5, 52, 52);
  b.say(25, "It's super effective on the opposing Glimmora!");
  b.choose(40, { ...START, opp_right: ['Glimmora', 52] });
  assert.deepEqual(hps(b.log(), 'Glimmora'), [[100, 52, 'move']]);
});

test('two hits on one Pokémon in a turn, neither with a line, are two changes, each with its move', () => {
  const b = opening();
  b.say(20, 'Sneasler used Dire Claw!');
  b.plate(22, 'opp_right', 'Glimmora', 100, 85, 70, 70, 70);
  b.say(27, 'Incineroar used Knock Off!');
  b.plate(29, 'opp_right', 'Glimmora', 70, 55, 41, 41, 41);
  b.choose(40, { ...START, opp_right: ['Glimmora', 41] });
  const log = b.log();
  assert.deepEqual(hps(log, 'Glimmora'), [[100, 70, 'move'], [70, 41, 'move']]);
  assert.deepEqual(moves(log), [['Dire Claw', ['opp.right']], ['Knock Off', ['opp.right']]]);
});

test('a burn after a hit is a change of its own, with its cause and its size', () => {
  const b = opening();
  b.say(20, 'Sneasler used Dire Claw!');
  b.plate(22, 'opp_right', 'Glimmora', 100, 80, 60, 60, 60);
  b.say(30, 'The opposing Glimmora was hurt by its burn!');
  b.plate(30.5, 'opp_right', 'Glimmora', 60, 57, 54, 54, 54);
  b.choose(40, { ...START, opp_right: ['Glimmora', 54] });
  assert.deepEqual(hps(b.log(), 'Glimmora'), [[100, 60, 'move'], [60, 54, 'status']]);
});

test('a burn whose number was not read after a hit that was not read either leaves the hit what is left over', () => {
  const b = opening();
  b.say(20, 'Sneasler used Dire Claw!');
  b.say(30, 'The opposing Glimmora was hurt by its burn!');
  b.choose(40, { ...START, opp_right: ['Glimmora', 54] });
  assert.deepEqual(hps(b.log(), 'Glimmora'), [[100, 60, 'move'], [60, 54, 'status']]);
});

test('Leftovers after a hit heals from where the hit left the HP', () => {
  const b = opening();
  b.say(20, 'Sneasler used Dire Claw!');
  b.plate(22, 'opp_right', 'Glimmora', 100, 75, 50, 50, 50);
  b.say(33, 'The opposing Glimmora restored a little HP using its Leftovers!');
  b.plate(33.5, 'opp_right', 'Glimmora', 53, 56, 56, 56);
  b.choose(40, { ...START, opp_right: ['Glimmora', 56] });
  assert.deepEqual(hps(b.log(), 'Glimmora'), [[100, 50, 'move'], [50, 56, 'item']]);
});

test('a move that hits both foes, with no line and no plate, is what took the HP the next screen shows gone', () => {
  const b = opening();
  b.say(20, 'Incineroar used Heat Wave!');
  b.choose(40, { ...START, opp_left: ['Whimsicott', 58], opp_right: ['Glimmora', 80] });
  const log = b.log();
  assert.deepEqual(hps(log, 'Whimsicott'), [[100, 58, 'move']]);
  assert.deepEqual(hps(log, 'Glimmora'), [[100, 80, 'move']]);
  assert.deepEqual(moves(log).map(([move, targets]) => [move, [...targets].sort()]), [['Heat Wave', ['opp.left', 'opp.right']]]);
});

test('a knock-out with no result line is the move before the faint, also after an earlier hit that left HP', () => {
  const b = opening();
  b.say(20, 'Incineroar used Heat Wave!');
  b.say(26, 'Sneasler used Dire Claw!');
  b.say(31, 'The opposing Glimmora fainted!');
  const log = b.log();
  assert.deepEqual(hps(log, 'Glimmora'), [[100, null, 'move'], [null, 0, 'move']]);
  assert.deepEqual(moves(log).map(([move, targets]) => [move, [...targets].sort()]), [['Heat Wave', ['opp.left', 'opp.right']], ['Dire Claw', ['opp.right']]]);
});

// ---------- the parts ----------
test('a value sighting is the runs of equal reads, and says where the number was seen to go over', () => {
  const s = valueSighting([{ t: 1, v: 100 }, { t: 1.25, v: 100 }, { t: 1.5, v: 60 }, { t: 9, v: 52 }]);
  assert.deepEqual(s.runs.map((r) => [r.v, r.reads, r.on]), [[100, 2, true], [60, 1, false], [52, 1, false]]);
  assert.equal(s.reads, 4);
});

test('an HP account has no change the numbers do not need, and one where they do', () => {
  const assume = ({ up }) => [{ key: up ? 'rise' : 'drop', cost: COST.UNEXPLAINED_DROP }];
  const stay = (runs, lines = []) => hpAccounts({ start: 100, end: 52, max: 100, unit: 'pct', t0: 0, t1: 40, lines, assume, runs: valueSighting(runs.map((v, i) => ({ t: 20 + i / 4, v }))).runs })[0];
  const hit = { t: 21, sign: -1, row: null };
  assert.deepEqual(stay([100, 80, 52, 52, 52], [hit]).steps.map((s) => [s.line, s.from, s.to]), [[0, 100, 52]]);
  assert.deepEqual(stay([100, 80, 52, 52, 52]).steps.map((s) => [s.assumed.key, s.from, s.to]), [['drop', 100, 52]]);
  assert.equal(stay([100, 52, 52, 5, 52], [hit]).cost, COST.HP_SLIP, 'the 5 is 52 with a digit lost');
});

test('one read past the closing number is weighed as a stray read against the HP going further and coming back', () => {
  const assume = ({ up }) => [{ key: up ? 'rise' : 'drop', cost: up ? COST.UNEXPLAINED_DROP : 0 }];
  const stay = (reads) => hpAccounts({ start: 100, end: 80, max: 100, unit: 'pct', t0: 0, t1: 40, lines: [], assume, runs: [{ v: 55, t0: 22, t1: 22 + (reads - 1) / 4, reads, on: false }] });
  const brief = (acc) => [acc.cost, acc.steps.map((s) => [s.assumed.key, s.from, s.to])];
  // Read once, it is a number nothing explains: one drop to where the screen has the HP.
  assert.deepEqual(brief(stay(1)[0]), [COST.HP_STRAY, [['drop', 100, 80]]]);
  assert.ok(stay(1).some((acc) => acc.steps.length === 2), 'there and back is weighed beside it');
  // Read three times, the HP was there: it went further and came back.
  assert.deepEqual(brief(stay(3)[0]), [COST.UNEXPLAINED_DROP, [['drop', 100, 55], ['rise', 55, 80]]]);
});

test('through the parser: a single plate read under the next screen\'s number is no drop and rise', () => {
  const b = battle();
  b.choose(10, { opp_left: ['Whimsicott', 100], opp_right: ['Garchomp', 100], you_left: ['Clefable', 100], you_right: ['Incineroar', 100] });
  b.say(20, 'Incineroar used Flare Blitz!');
  b.plate(22, 'opp_left', 'Whimsicott', 55);
  b.choose(40, { opp_left: ['Whimsicott', 80], opp_right: ['Garchomp', 100], you_left: ['Clefable', 100], you_right: ['Incineroar', 100] });
  const hp = b.log().filter((e) => e.type === 'hp' && e.species === 'Whimsicott').map((e) => [e.from, e.to, e.cause]);
  assert.deepEqual(hp, [[100, 80, 'move']]);
});

test('a change whose end was never read has its cause\'s size: the number is worked out, and the line is not sure of it', () => {
  const turn = () => {
    const b = opening();
    b.say(20, 'Sneasler used Dire Claw!');
    b.plate(22, 'opp_right', 'Glimmora', 100, 75, 50, 50, 50);
    b.say(33, 'The opposing Glimmora restored a little HP using its Leftovers!');
    return b;
  };
  const heal = (log) => { const e = log.find((x) => x.type === 'hp' && x.cause === 'item'); return [e.from, e.to, e.src, e.conf]; };
  // The capture ends with the line: nothing read says where the HP went.
  assert.deepEqual(heal(turn().log()), [50, 56, 'ocr', 'likely']);
  // The next screen shows the number: it was read.
  const read = turn();
  read.choose(40, { ...START, opp_right: ['Glimmora', 56] });
  assert.deepEqual(heal(read.log()), [50, 56, 'ocr', 'sure']);
});
