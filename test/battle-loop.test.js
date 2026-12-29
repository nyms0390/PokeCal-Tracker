// The game loop (battle-loop.mjs): one battle state that a turn log drives. These tests are about what it keeps and
// about its end-of-turn step: the HP changes read at the end of a turn set beside what the table expects there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { endOfTurnReport, formatEndOfTurn } from '../battle-loop.mjs';
import { battleOf, loadContext, reviewLog } from '../review.mjs';

const ctx = loadContext();
const TEAM = 'Politoed @ Leftovers\nAbility: Drizzle\nSPs: 32 HP / 12 Def / 22 SpA\nModest Nature\n- Protect\n';
const event = (e) => ({ conf: 'sure', ...e });
const match = () => event({ type: 'match', players: { you: 'me', opp: 'them' }, yourTeam: '' });
// A choose screen: your left Pokémon with its HP of 200, their left one with its percent.
const turn = (n, [you, cur = 200, mine = {}], [opp, pct = 100, theirs = {}], field = {}) => event({
  type: 'turn', n, field,
  active: { you: { left: { species: you, hp: { cur, max: 200 }, ...mine } }, opp: { left: { species: opp, hp: { pct }, ...theirs } } },
});
const mine = (species, move) => event({ type: 'move', side: 'you', slot: 'left', species, move, targets: ['opp.left'] });
const theirs = (species, move) => event({ type: 'move', side: 'opp', slot: 'left', species, move, targets: ['you.left'] });
const hp = (side, species, from, to, cause, more = {}) => event({ type: 'hp', side, slot: 'left', species, from, to, unit: side === 'you' ? 'hp' : 'pct', cause, ...more });
const played = (log, teamPaste = '') => battleOf(ctx, log, { teamPaste }).play();
const report = (log, teamPaste) => endOfTurnReport(played(log, teamPaste));

test('a turn is closed against the choose screen after it, and only then', () => {
  const log = [match(), turn(1, ['Politoed'], ['Kingambit']), mine('Politoed', 'Protect'), turn(2, ['Politoed'], ['Kingambit']), mine('Politoed', 'Scald'), turn(4, ['Politoed'], ['Kingambit'])];
  const battle = played(log);
  assert.deepEqual(battle.turns.map((t) => t.n), [1], 'turn 2 has no turn 3 after it: a choose screen is missing');
  assert.equal(battle.counted, false);
});

test('an end-of-turn change with no text read is named by the row whose size it has', () => {
  // 12 of 200 HP is a sixteenth; the held item is known from the pasted set.
  const log = [match(), turn(1, ['Politoed', 100], ['Kingambit']), mine('Politoed', 'Protect'), hp('you', 'Politoed', 100, 112, 'unknown', { src: 'inferred' }), turn(2, ['Politoed', 112], ['Kingambit'])];
  const { unnamed } = report(log, TEAM);
  assert.equal(unnamed.length, 1);
  assert.deepEqual(unnamed[0].fits, ['leftovers']);
  assert.match(formatEndOfTurn(report(log, TEAM)), /G1 T1 your Politoed: 100 to 112, the size of leftovers/);
});

test('a change of another size fits no row', () => {
  const log = [match(), turn(1, ['Politoed', 100], ['Kingambit']), mine('Politoed', 'Protect'), hp('you', 'Politoed', 100, 117, 'unknown', { src: 'inferred' }), turn(2, ['Politoed', 117], ['Kingambit'])];
  assert.deepEqual(report(log, TEAM).unnamed[0].fits, []);
});

test('a hit is no end-of-turn change, nor is a change before the last move', () => {
  const log = [match(), turn(1, ['Politoed', 100], ['Kingambit']), hp('you', 'Politoed', 100, 112, 'unknown'), theirs('Kingambit', 'Sucker Punch'), hp('you', 'Politoed', 112, 100, 'move'), turn(2, ['Politoed', 100], ['Kingambit'])];
  assert.deepEqual(played(log, TEAM).turns[0].close.flatMap((mon) => mon.changes), []);
});

test('a change the log names as something else belongs to the last move, not to the end of the turn', () => {
  // A Rocky Helmet after your last move, then the Leftovers: only the second is the Leftovers row's.
  const log = [match(), turn(1, ['Politoed', 180], ['Kingambit']), mine('Politoed', 'Waterfall'), hp('you', 'Politoed', 180, 147, 'item', { item: 'Rocky Helmet' }), hp('you', 'Politoed', 147, 142, 'recoil'), hp('you', 'Politoed', 142, 154, 'item', { item: 'Leftovers' }), turn(2, ['Politoed', 154], ['Kingambit'])];
  assert.deepEqual(report(log, TEAM).rows, [{ id: 'leftovers', agrees: 1, differs: 0 }]);
  assert.deepEqual(played(log, TEAM).turns[0].close[0].changes.map((c) => c.to), [154]);
});

test('a weather or a status counts as sure only where the choose screens before and after both show it', () => {
  const at = (field1, field2, status1, status2) => [match(), turn(1, ['Politoed'], ['Dragapult', 80, status1 ? { status: status1 } : {}], field1), mine('Politoed', 'Protect'), turn(2, ['Politoed'], ['Dragapult', 80, status2 ? { status: status2 } : {}], field2)];
  assert.deepEqual(report(at({ weather: 'sand' }, {}), TEAM).unread, [], 'the sandstorm ended this turn');
  assert.deepEqual(report(at({}, { terrain: 'grassy' }), TEAM).unread, [], 'the terrain came with a replacement after the turn');
  assert.deepEqual(report(at({}, {}, 'brn', '')), { rows: [], unnamed: [], unread: [] }, 'the burn is gone on the next screen');
  assert.deepEqual(report(at({ weather: 'sand' }, { weather: 'sand' }), TEAM).unread.map((x) => x.side), ['you', 'opp'], 'on both screens');
});

test('a row whose text was read counts as read, whatever was read of the HP', () => {
  // At full HP the Leftovers have nothing to give back, so only the sandstorm is expected.
  const log = (line) => [match(), turn(1, ['Politoed'], ['Kingambit'], { weather: 'sand' }), mine('Politoed', 'Protect'), ...line, turn(2, ['Politoed'], ['Kingambit'], { weather: 'sand' })];
  assert.deepEqual(report(log([]), TEAM).unread.map((x) => x.row), ['sandstorm']);
  assert.deepEqual(report(log([hp('you', 'Politoed', null, null, 'weather', { weather: 'sand' })]), TEAM).unread, []);
});

test('a change read with its text counts for or against the row of that cause', () => {
  const heals = (to) => [match(), turn(1, ['Politoed', 100], ['Kingambit']), mine('Politoed', 'Protect'), hp('you', 'Politoed', 100, to, 'item'), turn(2, ['Politoed', to], ['Kingambit'])];
  assert.deepEqual(report(heals(112), TEAM).rows, [{ id: 'leftovers', agrees: 1, differs: 0 }]);
  assert.deepEqual(report(heals(120), TEAM).rows, [{ id: 'leftovers', agrees: 0, differs: 1 }]);
});

test('their HP is a whole percent: a sixteenth reads as 5, 6 or 7', () => {
  const sand = (to) => [match(), turn(1, ['Politoed'], ['Dragapult', 80], { weather: 'sand' }), mine('Politoed', 'Protect'), hp('opp', 'Dragapult', 80, to, 'unknown', { src: 'inferred' }), turn(2, ['Politoed'], ['Dragapult', to], { weather: 'sand' })];
  for (const to of [75, 74, 73]) assert.ok(report(sand(to)).unnamed[0].fits.includes('sandstorm'), `80 to ${to}`);
  for (const to of [76, 72]) assert.ok(!report(sand(to)).unnamed[0].fits.includes('sandstorm'), `80 to ${to}`);
  // An eighth of a full HP that 8 does not divide is under 12.5%: poison read as 50 to 39 is still an eighth.
  const poison = [match(), turn(1, ['Politoed'], ['Dragapult', 50, { status: 'psn' }]), mine('Politoed', 'Protect'), hp('opp', 'Dragapult', 50, 39, 'status', { status: 'psn' }), turn(2, ['Politoed'], ['Dragapult', 39, { status: 'psn' }])];
  assert.deepEqual(report(poison).rows, [{ id: 'poison', agrees: 1, differs: 0 }]);
});

test('what the state makes sure and no change was read for is listed, where the types allow it', () => {
  const sand = (opp) => [match(), turn(1, ['Politoed'], [opp, 80], { weather: 'sand' }), mine('Politoed', 'Protect'), turn(2, ['Politoed'], [opp, 80], { weather: 'sand' })];
  // Kingambit is Steel: the sandstorm does nothing to it. Politoed (Water, holding Leftovers) loses HP to it.
  assert.deepEqual(report(sand('Kingambit'), TEAM).unread.map((x) => `${x.side} ${x.row}`), ['you sandstorm']);
  // A burn on a Pokémon that may have Magic Guard is not sure.
  const burned = (opp) => [match(), turn(1, ['Politoed'], [opp, 80, { status: 'brn' }]), mine('Politoed', 'Protect'), turn(2, ['Politoed'], [opp, 80, { status: 'brn' }])];
  assert.deepEqual(report(burned('Dragapult')).unread.map((x) => x.row), ['burn']);
  assert.deepEqual(report(burned('Clefable')).unread, []);
});

test('the review concludes nothing from the table: a change the size of Leftovers is no reading', () => {
  const log = [match(), turn(1, ['Politoed'], ['Dragapult', 80]), mine('Politoed', 'Protect'), hp('opp', 'Dragapult', 80, 86, 'unknown', { src: 'inferred' }), turn(2, ['Politoed'], ['Dragapult', 86])];
  assert.deepEqual(reviewLog(ctx, log, { teamPaste: TEAM }).verdicts, []);
});

test('the state the review reads is the loop\'s: an item that was knocked off is gone for the hits after it', () => {
  const log = [match(), turn(1, ['Politoed'], ['Dragapult']), mine('Politoed', 'Knock Off'), hp('opp', 'Dragapult', 100, 80, 'move'), turn(2, ['Politoed'], ['Dragapult', 80])];
  const battle = played(log, TEAM);
  assert.equal(battle.itemOn('opp', 'Dragapult'), '');
  assert.equal(battle.itemOn('you', 'Politoed'), 'Leftovers');
});

test('the loop keeps the same state whether or not rules listen', () => {
  const log = [match(), turn(1, ['Politoed'], ['Dragapult']), mine('Politoed', 'Knock Off'), hp('opp', 'Dragapult', 100, 80, 'move'), theirs('Dragapult', 'Shadow Ball'), hp('you', 'Politoed', 200, 120, 'move'), turn(2, ['Politoed', 120], ['Dragapult', 80])];
  const state = (battle) => ({ consumed: [...battle.consumed], hits: [...battle.hitsReceived], hp: [...battle.hpShare], turns: battle.turns.length });
  const heard = [];
  const listened = battleOf(ctx, log, { teamPaste: TEAM }).play({ hit: (m, e, unchecked) => heard.push(unchecked) });
  assert.deepEqual(state(played(log, TEAM)), state(listened));
  assert.deepEqual(heard, ['', '']);
});

test('Salt Cure takes a sixteenth, as Showdown\'s Champions rules have it, and an eighth from a Water type', () => {
  const salted = (you, to) => [match(), turn(1, [you], ['Garganacl']), theirs('Garganacl', 'Salt Cure'), hp('you', you, 200, 180, 'move'), hp('you', you, 180, to, 'unknown', { src: 'inferred' }), turn(2, [you, to], ['Garganacl'])];
  assert.deepEqual(report(salted('Kingambit', 155)).unnamed[0].fits, ['salt-cure-water-steel'], 'Kingambit is Steel: 25 of 200 is an eighth');
  assert.deepEqual(report(salted('Dragapult', 168)).unnamed[0].fits, ['salt-cure']);
  assert.deepEqual(report(salted('Dragapult', 155)).unnamed[0].fits, [], 'the main games\' eighth is no row for it');
});
