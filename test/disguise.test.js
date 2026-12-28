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

// ---------- on the Battle page ----------
import { buildReplay } from '../ui/replay-model.mjs';
import { stepRows, turnGroups } from '../ui/replay-text.mjs';
import { reviewView } from '../ui/review-view.mjs';
import { setLocale } from '../ui/i18n.mjs';

// Their "Kingambit" uses Shadow Ball in turn 1; your hit breaks the disguise in turn 2; Zoroark moves in turn 3.
const turnLine = (n, opp, mine = 150) => event({ type: 'turn', n, field: {}, active: { you: { left: { species: 'Sneasler', hp: { cur: mine, max: 150 } } }, opp: { left: opp, right: { species: 'Glimmora', hp: { pct: 100 } } } } });
const seen = () => [
  event({ type: 'match', players: {}, yourTeam: '', oppPreview: [] }),
  event({ type: 'lead', side: 'opp', slot: 'left', species: 'Zoroark-Hisui', shownAs: 'Kingambit' }), event({ type: 'lead', side: 'opp', slot: 'right', species: 'Glimmora' }),
  event({ type: 'lead', side: 'you', slot: 'left', species: 'Sneasler' }),
  turnLine(1, { species: 'Zoroark-Hisui', shownAs: 'Kingambit', hp: { pct: 100 } }),
  event({ type: 'move', side: 'opp', slot: 'left', species: 'Zoroark-Hisui', shownAs: 'Kingambit', move: 'Shadow Ball', targets: ['you.left'] }),
  event({ type: 'hp', side: 'you', slot: 'left', species: 'Sneasler', from: 150, to: 90, unit: 'hp', cause: 'move' }),
  turnLine(2, { species: 'Zoroark-Hisui', shownAs: 'Kingambit', hp: { pct: 100 } }, 90),
  event({ type: 'move', side: 'you', slot: 'left', species: 'Sneasler', move: 'Close Combat', targets: ['opp.left'] }),
  event({ type: 'hp', side: 'opp', slot: 'left', species: 'Zoroark-Hisui', shownAs: 'Kingambit', from: 100, to: 45, unit: 'pct', cause: 'move' }),
  event({ type: 'reveal', side: 'opp', species: 'Zoroark-Hisui', ability: 'Illusion' }),
  turnLine(3, { species: 'Zoroark-Hisui', hp: { pct: 45 } }, 90),
  event({ type: 'move', side: 'opp', slot: 'left', species: 'Zoroark-Hisui', move: 'Bitter Malice', targets: ['you.left'] }),
  event({ type: 'hp', side: 'you', slot: 'left', species: 'Sneasler', from: 90, to: 40, unit: 'hp', cause: 'move' }),
];

test('the Battle page tags a disguised Zoroark "as Kingambit" on its steps and on the board, until the disguise breaks', () => {
  const log = seen(), replay = buildReplay(log.slice(1), log[0]);
  const rows = stepRows(replay.steps);
  const zoroark = rows.filter((r) => r.who === 'Zoroark-Hisui').map((r) => [r.step.event.type, r.as, r.text]);
  assert.deepEqual(zoroark, [
    ['lead', 'as Kingambit', 'came in'],
    ['move', 'as Kingambit', 'used Shadow Ball on Sneasler'],
    ['hp', 'as Kingambit', zoroark[2][2]],
    ['reveal', null, 'lost its illusion'],
    ['move', null, 'used Bitter Malice on Sneasler'],
  ]);
  assert.ok(rows.filter((r) => r.who !== 'Zoroark-Hisui').every((r) => r.as == null));
  // The board: tagged from the first line to the hit, not at the break or after it.
  const board = (type, nth = 0) => replay.steps.filter((s) => s.event.type === type)[nth].state.active.opp.left;
  assert.deepEqual([board('lead').shownAs, board('turn').shownAs, board('move').shownAs, board('turn', 1).shownAs], ['Kingambit', 'Kingambit', 'Kingambit', 'Kingambit']);
  assert.deepEqual([board('reveal').shownAs, board('turn', 2).shownAs, board('move', 2).shownAs], [null, null, null]);
  assert.equal(replay.steps.at(-1).state.active.opp.right.shownAs, null);
  // A folded turn still says that the disguise broke in it.
  assert.deepEqual(turnGroups(rows).map((g) => g.broke), [[], [], [{ side: 'opp', who: 'Zoroark-Hisui' }], []]);
});

test('the tag and the break read in Chinese', () => {
  setLocale('zh-TW');
  try {
    const log = seen(), rows = stepRows(buildReplay(log.slice(1), log[0]).steps);
    assert.match(rows.find((r) => r.as).as, /^扮成/);
    assert.equal(rows.find((r) => r.step.event.type === 'reveal').text, '的幻覺解除了');
  } finally { setLocale('en'); }
});

test('a reading on Zoroark\'s card says which were read while it was shown as Kingambit', () => {
  const log = seen(), ctx = loadContext();
  const team = 'Sneasler @ Focus Sash\nAbility: Unburden\nSPs: 2 HP / 32 Atk / 32 Spe\nJolly Nature\n- Close Combat\n';
  const view = reviewView(ctx, reviewLog(ctx, log, { teamPaste: team }), log);
  const card = view.cards.find((c) => /^Zoroark/.test(c.species));
  const marks = Object.fromEntries(card.readings.map((r) => [r.turn, r.shownAs]));
  assert.ok(card.readings.length >= 2, JSON.stringify(card.readings.map((r) => r.text)));
  assert.equal(marks[1], 'Kingambit');
  assert.equal(marks[3], null);
  assert.ok(view.cards.filter((c) => c !== card).every((c) => c.readings.every((r) => r.shownAs == null)));
});

test('a disguised Zoroark that leaves: the tag is its own, not the Pokémon\'s that comes in', () => {
  const log = seen().slice(0, 7);
  log.push(event({ type: 'switch', side: 'opp', slot: 'left', out: 'Zoroark-Hisui', in: 'Garchomp', shownAs: 'Kingambit' }), turnLine(2, { species: 'Garchomp', hp: { pct: 100 } }, 90));
  const replay = buildReplay(log.slice(1), log[0]);
  const row = stepRows(replay.steps).find((r) => r.step.event.type === 'switch');
  assert.deepEqual([row.who, row.as], ['Garchomp', null]);
  const after = replay.steps.find((s) => s.event.type === 'switch').state;
  assert.deepEqual([after.active.opp.left.species, after.active.opp.left.shownAs], ['Garchomp', null]);
  assert.ok(after.bench.opp.every((b) => !b.shownAs));
});

// From a real game (turn 1): one Eruption knocks out their Corviknight and the Zoroark beside it that was shown as
// Primarina. Both plates drop at once with no cause read; the lines after the break say who the real one is.
const both = () => [
  event({ type: 'match', oppPreview: ['Primarina', 'Corviknight', 'Zoroark-Hisui', 'Rotom-Heat'] }),
  event({ type: 'lead', side: 'opp', slot: 'right', species: 'Primarina' }), event({ type: 'lead', side: 'opp', slot: 'left', species: 'Corviknight' }),
  event({ type: 'turn', n: 1, field: {}, active: { you: { right: { species: 'Typhlosion-Hisui', hp: { cur: 150, max: 150 } } }, opp: { left: { species: 'Corviknight', hp: { pct: 100 } }, right: { species: 'Primarina', hp: { pct: 100 } } } } }),
  event({ type: 'move', side: 'you', slot: 'right', species: 'Typhlosion-Hisui', move: 'Eruption', targets: ['opp.left'] }),
  event({ type: 'hp', side: 'opp', slot: 'left', species: 'Corviknight', from: 100, to: 0, unit: 'pct', cause: 'unknown', raw: 'HP plate', conf: 'likely' }),
  event({ type: 'hp', side: 'opp', slot: 'right', species: 'Primarina', from: 100, to: 0, unit: 'pct', cause: 'unknown', raw: 'HP plate', conf: 'likely' }),
  event({ type: 'reveal', side: 'opp', species: 'Zoroark-Hisui', ability: 'Illusion' }),
  event({ type: 'hp', side: 'opp', slot: null, species: 'Zoroark-Hisui', from: null, to: 0, unit: 'pct', cause: 'move', conf: 'likely' }),
  event({ type: 'faint', side: 'opp', slot: 'left', species: 'Zoroark-Hisui' }),
  event({ type: 'hp', side: 'opp', slot: 'left', species: 'Corviknight', from: 0, to: 0, unit: 'pct', cause: 'move', conf: 'likely' }),
  event({ type: 'faint', side: 'opp', slot: 'left', species: 'Corviknight' }),
  event({ type: 'switch', side: 'opp', slot: 'left', out: null, in: 'Primarina', conf: 'likely' }),
  // The parser put the real Primarina on the left, did not find it there on the next choose screen and made up its knock-out.
  event({ type: 'hp', side: 'opp', slot: 'left', species: 'Primarina', from: 0, to: 0, unit: 'pct', cause: 'move', src: 'inferred', raw: 'not on the next choose screen', conf: 'likely' }),
  event({ type: 'faint', side: 'opp', slot: 'left', species: 'Primarina', src: 'inferred', raw: 'not on the next choose screen', conf: 'likely' }),
  event({ type: 'switch', side: 'opp', slot: 'left', out: null, in: 'Rotom-Heat', conf: 'likely' }),
  event({ type: 'turn', n: 2, field: {}, active: { you: { right: { species: 'Typhlosion-Hisui', hp: { cur: 150, max: 150 } } }, opp: { left: { species: 'Rotom-Heat', hp: { pct: 100 } }, right: { species: 'Primarina', hp: { pct: 100 } } } } }),
];

test('one move knocks out Zoroark and its partner: the one with a knock-out line of its own is the real one', () => {
  const { made, log } = credit(both());
  assert.deepEqual(made, [{ side: 'opp', slot: 'right', species: 'Zoroark-Hisui', shownAs: 'Primarina', proof: 'broke' }]);
  const first = log.find((e) => e.type === 'turn');
  assert.deepEqual([first.active.opp.right.species, first.active.opp.right.shownAs, first.active.opp.left.species], ['Zoroark-Hisui', 'Primarina', 'Corviknight']);
  // The plate that dropped on the right is Zoroark's hit, its knock-out is on the right and is said once.
  assert.deepEqual(log.filter((e) => e.species === 'Zoroark-Hisui' && e.type !== 'reveal').map((e) => [e.type, e.slot, e.shownAs ?? null, e.to ?? null]),
    [['lead', 'right', 'Primarina', null], ['hp', 'right', 'Primarina', 0], ['faint', 'right', null, null]]);
  // Corviknight keeps its own lines, and the real Primarina comes in where the next choose screen shows it.
  assert.deepEqual(log.filter((e) => e.type === 'faint').map((e) => [e.species, e.slot]), [['Zoroark-Hisui', 'right'], ['Corviknight', 'left']]);
  assert.deepEqual(log.filter((e) => e.type === 'switch').map((e) => [e.in, e.slot, e.shownAs ?? null]), [['Primarina', 'right', null], ['Rotom-Heat', 'left', null]]);
  assert.equal(log.at(-1).active.opp.right.shownAs, undefined);
  // What the Pokémon that came in is read doing before the next choose screen moves with it.
  const hazard = both(); hazard.splice(hazard.findIndex((e) => e.in === 'Rotom-Heat'), 0, event({ type: 'hp', side: 'opp', slot: 'left', species: 'Primarina', from: 100, to: 88, unit: 'pct', cause: 'hazard' }));
  assert.equal(credit(hazard).log.find((e) => e.cause === 'hazard').slot, 'right');
  // A plate of the partner that dropped before your move is not the hit that broke the disguise.
  const chip = event({ type: 'hp', side: 'opp', slot: 'left', species: 'Corviknight', from: 100, to: 90, unit: 'pct', cause: 'unknown', raw: 'HP plate' });
  const early = (cause) => { const log = both().filter((e) => !(e.species === 'Corviknight' && (e.type === 'faint' || e.type === 'hp'))); log.splice(log.findIndex((e) => e.type === 'move'), 0, chip); log.find((e) => e.species === 'Primarina' && e.type === 'hp' && e.raw === 'HP plate').cause = cause; return log; };
  assert.deepEqual(credit(early('move')).made.map((c) => [c.slot, c.shownAs]), [['right', 'Primarina']]);
  assert.deepEqual(credit(early('unknown')).made.map((c) => [c.slot, c.shownAs]), [['right', 'Primarina']]);
  const only = early('unknown').filter((e) => !(e.species === 'Primarina' && e.raw === 'HP plate'));
  assert.deepEqual(credit(only).made, []);
  // With no knock-out line for either, the two places cannot be told apart: nothing is credited.
  const open = both().filter((e) => !(e.species === 'Corviknight' && e.type === 'faint'));
  assert.deepEqual(credit(open).made, []);
});
