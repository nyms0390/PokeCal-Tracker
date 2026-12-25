// The Battle page's words and summary for a saved game: one row per step grouped under its move, the line above the
// field, and who won with what. Checked on the saved live match (fixtures/live-1).
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildReplay, gameSummary, splitGames } from '../ui/replay-model.mjs';
import { eventLine, hpChange, stepRows, turnGroups, turnIsOpen, turnToggled, turnsAfterMove } from '../ui/replay-text.mjs';
import { setLocale } from '../ui/i18n.mjs';

const log = (name) => readFileSync(new URL(`../fixtures/${name}/turn-log.jsonl`, import.meta.url), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const game = (name, n) => { const g = splitGames(log(name))[n - 1]; return buildReplay(g.events, g.match); };
const live1 = () => game('live-1', 1);
const rowAt = (rows, raw, type) => { const r = rows.find((x) => x.step.event.raw === raw && (!type || x.step.event.type === type)); assert.ok(r, `no row for "${raw}"`); return r; };
afterEach(() => setLocale('en'));

test('a move is a row of its own and what it did stands under it', () => {
  const rows = stepRows(live1().steps);
  const move = rowAt(rows, '對手的仆斬將軍使出了仆斬！');
  assert.deepEqual([move.kind, move.under, move.side, move.who, move.text], ['action', false, 'opp', 'Kingambit', 'used Kowtow Cleave on Indeedee-F']);
  const hit = rowAt(rows, '對愛管侍效果絕佳！');
  assert.deepEqual([hit.kind, hit.under, hit.side, hit.who, hit.text], ['result', true, 'you', 'Indeedee-F', '−176 (1 left) · super effective']);
  // An HP change the reader could not see names its cause and says so.
  const helmet = rowAt(rows, '愛管侍使用了 / 凸凸頭盔！', 'hp');
  assert.deepEqual([helmet.under, helmet.who, helmet.text], [true, 'Kingambit', 'HP not read · Rocky Helmet']);
  assert.deepEqual([rowAt(rows, '愛管侍使用了 / 凸凸頭盔！', 'reveal').who, rowAt(rows, '愛管侍使用了 / 凸凸頭盔！', 'reveal').text], ['Indeedee-F', 'holds Rocky Helmet']);
  // A hit on a Pokémon it does nothing to.
  assert.equal(rowAt(rows, '對於對手的仆斬將軍，好像沒有效果…').text, 'no effect');
  const faint = rowAt(rows, '對手的仆斬將軍倒');
  assert.deepEqual([faint.under, faint.text], [true, 'fainted']);
});

test('a row that follows no move in its turn is not put under one', () => {
  const rows = stepRows(live1().steps);
  // The leads come first, each its own action.
  assert.deepEqual(rows.slice(0, 4).map((r) => [r.kind, r.side, r.who, r.text]), [['action', 'opp', 'Sneasler', 'came in'], ['action', 'opp', 'Garchomp', 'came in'], ['action', 'you', 'Squawkabilly', 'came in'], ['action', 'you', 'Indeedee-F', 'came in']]);
  // A switch is an action, and the choose screen that follows starts a new group.
  const sw = rowAt(rows, '訓練家派出了烈咬陸鯊！');
  assert.deepEqual([sw.kind, sw.under, sw.who, sw.text], ['action', false, 'Garchomp', 'came in']);
  const named = rowAt(rows, '訓練家派出了仆斬將軍！');
  assert.deepEqual([named.who, named.text], ['Kingambit', 'came in for Sneasler']);
  const turn = rows.find((r) => r.step.event.type === 'turn' && r.step.event.n === 3);
  assert.deepEqual([turn.kind, turn.under, turn.who, turn.text], ['turn', false, null, 'Turn 3']);
  assert.deepEqual([rows.at(-1).kind, rows.at(-1).text], ['end', 'You won']);
});

test('an HP change is told as what was lost or won and what is left', () => {
  assert.deepEqual(hpChange({ from: 177, to: 1, unit: 'hp' }), { change: '−176', left: '1 left', loss: true });
  assert.deepEqual(hpChange({ from: 100, to: 52, unit: 'pct' }), { change: '−48%', left: '52% left', loss: true });
  assert.deepEqual(hpChange({ from: 100, to: 0, unit: 'pct' }), { change: '−100%', left: null, loss: true });
  assert.deepEqual(hpChange({ from: 124, to: 137, unit: 'hp' }), { change: '+13', left: '137 left', loss: false });
  assert.deepEqual(hpChange({ from: 100, to: 100, unit: 'pct' }), { change: 'no damage', left: null, loss: false });
  assert.deepEqual(hpChange({ from: null, to: 0, unit: 'pct' }), { change: 'to 0%', left: null, loss: true });
  assert.deepEqual(hpChange({ from: 100, to: null, unit: 'pct' }), { change: 'HP not read', left: null, loss: false });
});

test('the line above the field names the move that hit, and any other step by its row', () => {
  const g = live1();
  const hit = g.steps.find((s) => s.event.raw === '對愛管侍效果絕佳！');
  assert.deepEqual(eventLine(hit), { what: 'Kingambit’s Kowtow Cleave hit Indeedee-F', result: '−176 (1 left) · super effective', loss: true });
  const move = g.steps.find((s) => s.event.raw === '對手的仆斬將軍使出了仆斬！');
  assert.deepEqual(eventLine(move), { what: 'Kingambit used Kowtow Cleave on Indeedee-F', result: null, loss: false });
  // Not a move's damage: the row's own words.
  const orb = g.steps.find((s) => s.event.raw === '紅蓮鎧騎的生命被削減了一些！');
  assert.deepEqual(eventLine(orb), { what: 'Armarouge', result: '−18 (171 left) · Life Orb', loss: true });
  setLocale('zh-TW');
  assert.match(eventLine(hit).what, /[一-鿿]/);
  assert.match(stepRows(g.steps).find((r) => r.step === move).text, /[一-鿿]/);
});

test('a game is summed up by its result, its turns and the Pokémon each side showed', () => {
  const s = gameSummary(live1());
  assert.deepEqual(s.result, { winner: 'you', forfeit: false, draw: false });
  assert.equal(s.turns, 6);
  assert.deepEqual(s.seen.you, [{ species: 'Squawkabilly', fainted: true }, { species: 'Indeedee-F', fainted: true }, { species: 'Armarouge', fainted: true }, { species: 'Annihilape', fainted: false }]);
  assert.deepEqual(s.seen.opp.map((m) => m.species), ['Garchomp', 'Sneasler', 'Kingambit', 'Delphox']);
  assert.ok(s.seen.opp.every((m) => m.fainted));
  // A game with no end line has no result, and a Mega counts once, under its form.
  const g3 = gameSummary(game('floette-window2', 3));
  assert.equal(g3.result, null);
  for (const side of ['you', 'opp']) assert.equal(new Set(g3.seen[side].map((m) => m.species.replace(/-Mega.*/, ''))).size, g3.seen[side].length);
});

// Review M-20261225-07: sentences the page must not make up.
const tiny = (events) => buildReplay([
  { type: 'turn', n: 1, t: 0, active: { you: { left: { species: 'Rotom', hp: { pct: 100 } }, right: { species: 'Sceptile', hp: { pct: 100 } } }, opp: { left: { species: 'Kingambit', hp: { pct: 100 } }, right: { species: 'Garchomp', hp: { pct: 100 } } } } },
  ...events,
], { players: {} });

test('a move is not said to have hit a Pokémon that came in after it', () => {
  const g = tiny([
    { type: 'move', t: 1, side: 'opp', slot: 'left', species: 'Kingambit', move: 'Kowtow Cleave', targets: ['you.left'] },
    { type: 'hp', t: 2, side: 'you', slot: 'left', species: 'Rotom', from: 100, to: 0, unit: 'pct', cause: 'move' },
    { type: 'faint', t: 3, side: 'you', slot: 'left', species: 'Rotom' },
    { type: 'switch', t: 4, side: 'you', slot: 'left', out: 'Rotom', in: 'Delphox' },
    { type: 'hp', t: 5, side: 'you', slot: 'left', species: 'Delphox', from: 100, to: 60, unit: 'pct', cause: 'move' },
  ]);
  assert.equal(eventLine(g.steps.find((s) => s.event.t === 2)).what, 'Kingambit’s Kowtow Cleave hit Rotom');
  const late = g.steps.find((s) => s.event.t === 5);
  assert.deepEqual([late.focus.actor, late.focus.move], [null, null]);
  assert.deepEqual(eventLine(late), { what: 'Delphox', result: '−40% (60% left)', loss: true });
});

test('an HP change that was not read is not told as a hit', () => {
  const g = tiny([
    { type: 'move', t: 1, side: 'opp', slot: 'right', species: 'Garchomp', move: 'Earthquake', targets: ['you.left', 'you.right'] },
    { type: 'hp', t: 2, side: 'you', slot: 'right', species: 'Sceptile', from: null, to: null, unit: 'pct', cause: 'move', src: 'inferred' },
  ]);
  assert.deepEqual(eventLine(g.steps.find((s) => s.event.t === 2)), { what: 'Sceptile', result: 'HP not read', loss: false });  // A hit the game announced keeps its move, also where the plate was not read (the saved broadcast, 39.5 s).
  const read = game('floette-window2', 1).steps.find((x) => x.event.t === 39.5 && x.event.type === 'hp');
  assert.deepEqual([read.event.src, read.event.to, eventLine(read).what], ['ocr', null, 'Glimmora’s Sludge Bomb hit Floette']);
});

test('HP that stayed the same is "no damage" only after a move', () => {
  assert.equal(hpChange({ from: 100, to: 100, unit: 'pct', cause: 'move' }).change, 'no damage');
  assert.equal(hpChange({ from: 150, to: 150, unit: 'hp', cause: 'item', item: 'Leftovers' }).change, 'no change');
  assert.equal(hpChange({ from: 150, to: 150, unit: 'hp', cause: 'status', status: 'brn' }).change, 'no change');
});

test('the step list is told by turn, and a turn says who fainted in it', () => {
  const steps = live1().steps, groups = turnGroups(stepRows(steps));
  // Before turn 1 and the six turns, each with its heading (what stands before the first choose screen has none).
  assert.deepEqual(groups.map((g) => [g.turnIndex, g.head?.text ?? null]), [[0, null], [1, 'Turn 1'], [2, 'Turn 2'], [3, 'Turn 3'], [4, 'Turn 4'], [5, 'Turn 5'], [6, 'Turn 6']]);
  // Every step is in one group, in the order of the game.
  assert.deepEqual(groups.flatMap((g) => [g.head, ...g.rows].filter(Boolean).map((r) => r.step.index)), steps.map((s) => s.index));
  assert.deepEqual(groups.map((g) => g.fainted.map((f) => `${f.side} ${f.who}`)), [[], ['you Squawkabilly', 'opp Delphox'], ['opp Kingambit'], ['you Armarouge', 'you Indeedee-F'], ['opp Sneasler'], [], ['opp Garchomp']]);
});

test('only the turn shown is open, until a person opens or folds one', () => {
  let chosen = new Map();
  assert.deepEqual([0, 1, 2, 3].map((i) => turnIsOpen(chosen, i, 2)), [false, false, true, false]);
  // A folded turn is opened and stays open beside the turn shown.
  chosen = turnToggled(chosen, 1, 2);
  assert.deepEqual([0, 1, 2, 3].map((i) => turnIsOpen(chosen, i, 2)), [false, true, true, false]);
  // The turn shown can be folded, and opened again.
  chosen = turnToggled(chosen, 2, 2);
  assert.equal(turnIsOpen(chosen, 2, 2), false);
  assert.equal(turnIsOpen(turnToggled(chosen, 2, 2), 2, 2), true);
  // Coming to another turn opens it and folds the one left, whatever was chosen for those two; turn 1 stays as chosen.
  chosen = turnsAfterMove(turnToggled(chosen, 3, 2), 2, 3);
  assert.deepEqual([0, 1, 2, 3].map((i) => turnIsOpen(chosen, i, 3)), [false, true, false, true]);
  // The turn a correction's form stands in is open whatever was chosen, and a click on its heading chooses nothing.
  const foldedByHand = turnToggled(new Map(), 3, 3);
  assert.equal(turnIsOpen(foldedByHand, 3, 3, 3), true);
  assert.equal(turnToggled(new Map(), 3, 3, 3).size, 0);
  assert.equal(turnIsOpen(turnToggled(new Map(), 2, 3, 3), 2, 3, 3), true);
  // A step within the same turn changes nothing.
  const folded = turnToggled(new Map(), 3, 3);
  assert.equal(turnIsOpen(turnsAfterMove(folded, 3, 3), 3, 3), false);
});
