// A Zoroark under Illusion is shown as another Pokémon until a hit breaks the disguise. Once a game proves a stay was
// Zoroark's, the turn log credits that whole stay to Zoroark, with `shownAs` naming what it was shown as, and nothing
// is made up at the break. Without proof the log stays as it was read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { creditDisguise } from '../disguise.mjs';
import { loadLexicon } from '../lexicon.mjs';
import { loadContext, reviewLog } from '../review.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const lex = loadLexicon();
const line = (text) => [{ text, conf: 1, x: 0, y: 0 }];

// ---------- through the parser ----------
// A battle as ocr.jsonl lines: choose(t, {slot: [name, hp]}), say(t, message), plate(t, slot, name, ...hp each 0.25 s).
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
const START = { you_left: ['Sneasler', 100], you_right: ['Incineroar', 100], opp_left: ['Kingambit', 100], opp_right: ['Glimmora', 100] };
// Their "Kingambit" uses Shadow Ball, then your Close Combat hits it.
function opening() {
  const b = battle();
  b.say(1, 'Liam sent out Kingambit and Glimmora!');
  b.say(4, 'Go! Sneasler and Incineroar!');
  b.choose(10, START);
  b.say(20, 'The opposing Kingambit used Shadow Ball!');
  b.plate(22, 'you_right', 'Incineroar', 100, 80, 70, 70, 70);
  b.say(26, 'Sneasler used Close Combat!');
  return b;
}
const of = (log, name) => log.filter((e) => [e.species, e.in, e.out].includes(name) || (e.type === 'turn' && Object.values(e.active.opp).some((a) => a.species === name)));
const brief = (e) => [e.type, e.species ?? e.in, e.shownAs ?? null, e.move ?? (e.type === 'hp' ? `${e.from}>${e.to}` : null)];

test('the disguise breaks and Zoroark stays: its whole stay is Zoroark\'s, and nobody comes in or faints', () => {
  const b = opening();
  b.plate(28, 'opp_left', 'Kingambit', 100, 70, 45, 45, 45);
  b.say(30, "The opposing Zoroark's illusion wore off!");
  b.plate(31, 'opp_left', 'Zoroark', 45, 45, 45);
  b.choose(40, { ...START, you_right: ['Incineroar', 70], opp_left: ['Zoroark', 45] });
  b.say(50, 'The opposing Zoroark used Bitter Malice!');
  b.plate(52, 'you_left', 'Sneasler', 100, 60, 60, 60);
  b.choose(60, { ...START, you_left: ['Sneasler', 60], you_right: ['Incineroar', 70], opp_left: ['Zoroark', 45] });
  const log = b.log();
  assert.deepEqual(of(log, 'Kingambit'), [], 'nothing is Kingambit\'s');
  const theirs = log.filter((e) => e.side === 'opp' && /^Zoroark/.test(e.species ?? e.in ?? '')).map(brief);
  assert.deepEqual(theirs, [
    ['lead', 'Zoroark-Hisui', 'Kingambit', null],
    ['move', 'Zoroark-Hisui', 'Kingambit', 'Shadow Ball'],
    ['hp', 'Zoroark-Hisui', 'Kingambit', '100>45'],
    ['reveal', 'Zoroark-Hisui', null, null],
    ['move', 'Zoroark-Hisui', null, 'Bitter Malice'],
  ]);
  assert.ok(!log.some((e) => e.side === 'opp' && (e.type === 'faint' || e.type === 'switch')));
  const [first, second] = log.filter((e) => e.type === 'turn').map((e) => e.active.opp.left);
  assert.deepEqual([first.species, first.shownAs, second.species, second.shownAs ?? null], ['Zoroark-Hisui', 'Kingambit', 'Zoroark-Hisui', null]);
});

test('knocked out in disguise: the knock-out is Zoroark\'s, once', () => {
  const b = opening();
  b.plate(28, 'opp_left', 'Kingambit', 100, 50, 0, 0);
  b.say(30, "The opposing Zoroark's illusion wore off!");
  b.say(32, 'The opposing Zoroark fainted!');
  b.say(36, 'Liam sent out Garchomp!');
  b.choose(40, { ...START, you_right: ['Incineroar', 70], opp_left: ['Garchomp', 100] });
  const log = b.log();
  assert.deepEqual(of(log, 'Kingambit'), []);
  const theirs = log.filter((e) => e.side === 'opp' && /^Zoroark/.test(e.species ?? '')).map(brief);
  assert.deepEqual(theirs, [
    ['lead', 'Zoroark', 'Kingambit', null],
    ['move', 'Zoroark', 'Kingambit', 'Shadow Ball'],
    ['hp', 'Zoroark', 'Kingambit', '100>0'],
    ['reveal', 'Zoroark', null, null],
    ['faint', 'Zoroark', null, null],
  ]);
  assert.equal(log.find((e) => e.type === 'faint').slot, 'left');
});

test('a move that hit both of theirs: the place where Zoroark then stands is the one, not its partner', () => {
  const b = battle();
  b.say(1, 'Liam sent out Kingambit and Glimmora!');
  b.say(4, 'Go! Sneasler and Incineroar!');
  b.choose(10, START);
  b.say(20, 'Sneasler used Rock Slide!');
  b.plate(22, 'opp_left', 'Kingambit', 100, 80, 70, 70, 70);
  b.plate(24, 'opp_right', 'Glimmora', 100, 90, 85, 85, 85);
  b.say(26, "The opposing Zoroark's illusion wore off!");
  b.plate(27, 'opp_left', 'Zoroark', 70, 70, 70);
  b.choose(40, { ...START, opp_left: ['Zoroark', 70], opp_right: ['Glimmora', 85] });
  const log = b.log();
  assert.ok(!log.some((e) => e.shownAs === 'Glimmora'));
  assert.deepEqual(log.filter((e) => e.type === 'lead' && e.side === 'opp').map((e) => [e.slot, e.species.replace(/-Hisui$/, ''), e.shownAs ?? null]), [['left', 'Zoroark', 'Kingambit'], ['right', 'Glimmora', null]]);
  assert.ok(!log.some((e) => e.side === 'opp' && (e.type === 'switch' || e.type === 'faint')));
});

test('the real Kingambit comes in beside its copy: each place keeps its own lines', () => {
  const b = opening();
  b.say(30, 'Liam withdrew Glimmora!');
  b.say(32, 'Liam sent out Kingambit!');
  b.choose(40, { ...START, you_right: ['Incineroar', 70], opp_right: ['Kingambit', 100] });
  b.say(50, 'Sneasler used Close Combat!');
  b.plate(52, 'opp_left', 'Kingambit', 100, 70, 45, 45, 45);
  b.say(54, "The opposing Zoroark's illusion wore off!");
  b.plate(55, 'opp_left', 'Zoroark', 45, 45, 45);
  b.choose(60, { ...START, you_right: ['Incineroar', 70], opp_left: ['Zoroark', 45], opp_right: ['Kingambit', 100] });
  const log = b.log();
  const ball = log.find((e) => e.type === 'move' && e.move === 'Shadow Ball');
  assert.deepEqual([ball.species.replace(/-Hisui$/, ''), ball.shownAs], ['Zoroark', 'Kingambit']);
  assert.deepEqual(log.filter((e) => e.type === 'lead' && e.side === 'opp' && e.slot === 'left').map((e) => e.shownAs), ['Kingambit']);
  // The one that came in on the right is Kingambit throughout.
  assert.ok(log.filter((e) => e.side === 'opp' && e.slot === 'right' && [e.species, e.in].includes('Kingambit')).every((e) => !e.shownAs));
  assert.deepEqual(log.filter((e) => e.type === 'turn').map((e) => [e.active.opp.left.species.replace(/-Hisui$/, ''), e.active.opp.right.species]), [['Zoroark', 'Glimmora'], ['Zoroark', 'Kingambit'], ['Zoroark', 'Kingambit']]);
});

test('without the line and without a Zoroark on their team the log stays as read', () => {
  const b = opening();
  b.plate(28, 'opp_left', 'Kingambit', 100, 70, 45, 45, 45);
  b.choose(40, { ...START, you_right: ['Incineroar', 70], opp_left: ['Kingambit', 45] });
  const log = b.log();
  assert.ok(!log.some((e) => e.shownAs || /^Zoroark/.test(e.species ?? '')));
  assert.equal(log.find((e) => e.type === 'move' && e.side === 'opp').species, 'Kingambit');
});

// ---------- a move the shown Pokémon cannot learn ----------
const event = (e) => ({ conf: 'sure', src: 'ocr', ...e });
const game = ({ preview = ['Kingambit', 'Glimmora', 'Zoroark-Hisui', 'Garchomp'], move = 'Shadow Ball', before = [], conf = 'sure', hit = true } = {}) => [
  event({ type: 'match', players: {}, yourTeam: '', oppPreview: preview }),
  event({ type: 'lead', side: 'opp', slot: 'left', species: 'Kingambit' }), event({ type: 'lead', side: 'opp', slot: 'right', species: 'Glimmora' }),
  event({ type: 'lead', side: 'you', slot: 'left', species: 'Sneasler' }),
  event({ type: 'turn', n: 1, field: {}, active: { you: { left: { species: 'Sneasler', hp: { cur: 150, max: 150 } } }, opp: { left: { species: 'Kingambit', hp: { pct: 100 } }, right: { species: 'Glimmora', hp: { pct: 100 } } } } }),
  ...before,
  event({ type: 'move', side: 'opp', slot: 'left', species: 'Kingambit', move, targets: ['you.left'], conf }),
  ...(hit ? [event({ type: 'hp', side: 'you', slot: 'left', species: 'Sneasler', from: 150, to: 90, unit: 'hp', cause: 'move' })] : []),
  event({ type: 'switch', side: 'opp', slot: 'left', out: 'Kingambit', in: 'Garchomp' }),
  event({ type: 'turn', n: 2, field: {}, active: { you: { left: { species: 'Sneasler', hp: { cur: 90, max: 150 } } }, opp: { left: { species: 'Garchomp', hp: { pct: 100 } }, right: { species: 'Glimmora', hp: { pct: 100 } } } } }),
  event({ type: 'switch', side: 'opp', slot: 'left', out: 'Garchomp', in: 'Kingambit' }),
  event({ type: 'move', side: 'opp', slot: 'left', species: 'Kingambit', move: 'Iron Head', targets: ['you.left'] }),
];
const credit = (log) => { const made = creditDisguise(log, lex); return { made, log }; };

test('with a Zoroark on their team, a "Kingambit" that uses Shadow Ball is Zoroark for that stay only', () => {
  const { made, log } = credit(game());
  assert.deepEqual(made, [{ side: 'opp', slot: 'left', species: 'Zoroark-Hisui', shownAs: 'Kingambit', proof: 'move' }]);
  const first = log.slice(0, log.findIndex((e) => e.type === 'turn' && e.n === 2));
  assert.ok(!first.some((e) => e.species === 'Kingambit' || e.in === 'Kingambit' || e.out === 'Kingambit'));
  assert.deepEqual(first.filter((e) => e.shownAs).map((e) => [e.type, e.species ?? e.out]), [['lead', 'Zoroark-Hisui'], ['move', 'Zoroark-Hisui'], ['switch', 'Zoroark-Hisui']]);
  assert.deepEqual([first.find((e) => e.type === 'turn').active.opp.left.species, first.find((e) => e.type === 'turn').active.opp.left.shownAs], ['Zoroark-Hisui', 'Kingambit']);
  // The Kingambit that comes in later, and uses a move of its own, is Kingambit.
  const later = log.slice(log.findIndex((e) => e.type === 'turn' && e.n === 2));
  assert.deepEqual(later.filter((e) => e.type === 'move').map((e) => [e.species, e.shownAs ?? null]), [['Kingambit', null]]);
});

test('a move it cannot learn proves nothing where something else explains it', () => {
  const silent = (log) => credit(log).made.length === 0;
  assert.ok(silent(game({ preview: ['Kingambit', 'Glimmora', 'Garchomp'] })), 'no Zoroark on their team');
  assert.ok(silent(game({ preview: [] })), 'their team was not read');
  assert.ok(silent(game({ move: 'Iron Head' })), 'a move Kingambit learns');
  assert.ok(silent(game({ move: 'Hydro Pump' })), 'a move Zoroark does not learn either');
  assert.ok(silent(game({ conf: 'unsure' })), 'the move line is unsure');
  assert.ok(silent(game({ conf: 'likely', hit: false })), 'read once, with no damage after it');
  assert.ok(!silent(game({ conf: 'likely' })), 'read once, and its damage followed');
  // Called by Copycat, or repeated by Instruct: not its own move.
  assert.ok(silent(game({ before: [event({ type: 'move', side: 'opp', slot: 'left', species: 'Kingambit', move: 'Copycat', targets: [] })] })));
  assert.ok(silent(game({ before: [event({ type: 'move', side: 'opp', slot: 'right', species: 'Glimmora', move: 'Instruct', targets: ['opp.left'] })] })));
  // A Ditto uses the moves of what it turned into.
  const ditto = game({ preview: ['Ditto', 'Glimmora', 'Zoroark-Hisui'] }).map((e) => JSON.parse(JSON.stringify(e).replaceAll('Kingambit', 'Ditto')));
  assert.ok(silent(ditto));
  // Their Zoroark stands beside it, or has fainted.
  const beside = game(); beside[2] = event({ type: 'lead', side: 'opp', slot: 'right', species: 'Zoroark-Hisui' });
  assert.ok(silent(beside));
  assert.ok(silent(game({ before: [event({ type: 'faint', side: 'opp', slot: 'right', species: 'Zoroark-Hisui' })] })));
});

test('the review gives the credited stay to Zoroark and nothing to the Pokémon it was shown as', () => {
  const { log } = credit(game());
  const r = reviewLog(loadContext(), log, {});
  const names = r.verdicts.map((v) => v.species);
  assert.ok(names.some((n) => /^Zoroark/.test(n)));
  const kingambit = r.verdicts.find((v) => v.species === 'Kingambit');
  assert.ok(!(kingambit?.checks ?? []).some((c) => /Shadow Ball/.test(c.text)));
});
