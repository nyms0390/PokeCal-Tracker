// Weather, terrain, Trick Room, Gravity, screens and Tailwind: the parser logs a `field` line at the message that starts
// or ends one, and the Battle page's model shows it from that step on, with the turns it has left.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildReplay, splitGames } from '../ui/replay-model.mjs';
import { conditionName, eventLine, stepRows, turnsLeft } from '../ui/replay-text.mjs';
import { setLocale } from '../ui/i18n.mjs';

const trackerDir = join(dirname(fileURLToPath(import.meta.url)), '..');
afterEach(() => setLocale('en'));

// What parse.mjs makes of a fixture's saved OCR output.
function parsed(fixture) {
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-tracker-'));
  try {
    const out = join(dir, 'turn-log.jsonl');
    execFileSync(process.execPath, ['parse.mjs', join('fixtures', fixture, 'ocr.jsonl'), out], { cwd: trackerDir, stdio: 'pipe' });
    return readFileSync(out, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const replayOf = (log, n) => { const g = splitGames(log)[n - 1]; return buildReplay(g.events, g.match); };
const shown = (state) => Object.fromEntries(Object.entries(state.conditions).map(([k, list]) => [k, list.map((c) => `${conditionName(c)}${turnsLeft(c) ? `, ${turnsLeft(c)}` : ''}`)]));

test('a broadcast: Tailwind is on from the line that says so until the line that ends it, four turns counted down', () => {
  const log = parsed('floette-window2');
  const lines = log.filter((e) => e.type === 'field' && e.what === 'tailwind');
  assert.deepEqual(lines.slice(0, 2).map((e) => [e.raw, e.side, e.on, e.by ?? null]), [
    ['A tailwind started blowing on the opposing side!', 'opp', true, { side: 'opp', species: 'Whimsicott', move: 'Tailwind' }],
    ["The opposing side's tailwind petered out!", 'opp', false, null],
  ]);
  const replay = replayOf(log, 2);
  const at = (raw) => replay.steps.find((s) => s.event.raw === raw);
  // Before the line nothing is on; at it, during turn 1, their side has Tailwind, marked as just started.
  const move = at('The opposing Whimsicott used Tailwind!'), start = at('A tailwind started blowing on the opposing side!');
  assert.deepEqual(move.state.conditions.opp, []);
  assert.deepEqual(start.state.conditions.opp, [{ what: 'tailwind', value: null, left: 4, more: false, fresh: true }]);
  assert.equal(start.turn, 1);
  // One turn less at every choose screen, and gone at the line that ends it in turn 4.
  const perTurn = replay.steps.filter((s) => s.event.type === 'turn' && s.turn >= 2 && s.turn <= 5).map((s) => [s.turn, shown(s.state).opp]);
  assert.deepEqual(perTurn, [[2, ['Tailwind, 3 turns left']], [3, ['Tailwind, 2 turns left']], [4, ['Tailwind, 1 turn left']], [5, []]]);
  const end = at("The opposing side's tailwind petered out!");
  assert.equal(end.turn, 4);
  assert.deepEqual(end.state.conditions.opp, []);
});

test('the iPad: rain set by an ability names who set it, and the game\'s own counter on the choose screen stands', () => {
  const log = parsed('ipad-ladder-1');
  const rain = log.find((e) => e.type === 'field' && e.what === 'weather');
  assert.deepEqual([rain.value, rain.on, rain.by], ['rain', true, { side: 'you', species: 'Politoed', ability: 'Drizzle' }]);
  const replay = replayOf(log, 1);
  for (const s of replay.steps.filter((x) => x.event.type === 'turn' && x.event.field?.weatherTurns != null)) {
    assert.deepEqual(s.state.conditions.field.find((c) => c.what === 'weather'), { what: 'weather', value: 'rain', left: s.event.field.weatherTurns, more: false, fresh: false });
  }
});

// A game written by hand, to ask the model one thing at a time.
const turn = (n, field = {}) => ({ type: 'turn', n, field, active: { you: { left: { species: 'Sableye', hp: { cur: 157, max: 157 } }, right: { species: 'Armarouge', hp: { cur: 189, max: 189 } } }, opp: { left: { species: 'Pelipper', hp: { pct: 100 } }, right: { species: 'Grimmsnarl', hp: { pct: 100 } } } } });
const fieldLine = (what, on, rest = {}) => ({ type: 'field', what, on, ...rest });
const weatherAt = (events, match = null) => buildReplay(events, match).steps.map((s) => shown(s.state).field.join(' / '));

test('weather that starts during a turn shows at that step, not at the next choose screen', () => {
  const sunny = fieldLine('weather', true, { value: 'sun', by: { side: 'you', species: 'Sableye', move: 'Sunny Day' } });
  const replay = buildReplay([turn(1), fieldLine('weather', true, { value: 'rain' }), turn(2, { weather: 'rain' }), { type: 'move', side: 'you', slot: 'left', species: 'Sableye', move: 'Sunny Day', targets: [] }, sunny,
    { type: 'move', side: 'opp', slot: 'left', species: 'Pelipper', move: 'Weather Ball', targets: ['you.right'] }, turn(3, { weather: 'sun' })]);
  assert.deepEqual(replay.steps.map((s) => s.state.conditions.field.map((c) => [c.value, c.fresh])), [[], [['rain', true]], [['rain', false]], [['rain', false]], [['sun', true]], [['sun', false]], [['sun', false]]]);
  // The step lights who set it.
  assert.equal(replay.steps[4].focus.actor, 'you.left');
});

test('turns left: five counting the turn it starts in, "+" while the setter may hold the item that makes it eight', () => {
  const by = { side: 'opp', species: 'Pelipper', ability: 'Drizzle' };
  const rain = fieldLine('weather', true, { value: 'rain', by });
  const hit = { type: 'move', side: 'you', slot: 'left', species: 'Sableye', move: 'Foul Play', targets: ['opp.left'] }; // the turn goes on after the rain starts
  const turns = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => turn(from + i, { weather: 'rain' }));
  const atTurns = (events, match) => { const r = buildReplay(events, match); return r.steps.filter((s) => s.event.type !== 'move' && s.event.type !== 'reveal').map((s) => shown(s.state).field.join(' / ')); };
  // Nothing known of what Pelipper holds.
  assert.deepEqual(atTurns([turn(1), rain, hit, ...turns(2, 5)]), ['', 'Rain, 5+ turns left', 'Rain, 4+ turns left', 'Rain, 3+ turns left', 'Rain, 2+ turns left', 'Rain, 1+ turn left']);
  // Still raining in turn 6: the log does not say why (Damp Rock, or an end and a new start nobody read), so no count.
  assert.deepEqual(atTurns([turn(1), rain, hit, ...turns(2, 7)]).slice(5), ['Rain, 1+ turn left', 'Rain', 'Rain']);
  // Rain said to start again while the log has it on: its end was missed, and the count starts over.
  assert.deepEqual(atTurns([turn(1), rain, hit, ...turns(2, 4), { ...rain, t: 300 }, hit, turn(5, { weather: 'rain' })]).slice(4), ['Rain, 2+ turns left', 'Rain, 5+ turns left', 'Rain, 4+ turns left']);
  // Another item was shown: five, no more.
  const berry = { type: 'reveal', side: 'opp', species: 'Pelipper', item: 'Sitrus Berry' };
  assert.deepEqual(atTurns([turn(1), berry, rain, hit, turn(2, { weather: 'rain' })]), ['', 'Rain, 5 turns left', 'Rain, 4 turns left']);
  // Damp Rock was shown: eight.
  const rock = { type: 'reveal', side: 'opp', species: 'Pelipper', item: 'Damp Rock' };
  assert.deepEqual(atTurns([turn(1), rock, rain, hit, turn(2, { weather: 'rain' }), ...turns(3, 9)]), ['', 'Rain, 8 turns left', 'Rain, 7 turns left', 'Rain, 6 turns left', 'Rain, 5 turns left', 'Rain, 4 turns left', 'Rain, 3 turns left', 'Rain, 2 turns left', 'Rain, 1 turn left', 'Rain']);
  // Their open team sheet names the item.
  assert.deepEqual(atTurns([turn(1), rain], { type: 'match', oppSheet: 'Pelipper @ Focus Sash\nAbility: Drizzle\n\nGrimmsnarl @ Light Clay' }), ['', 'Rain, 5 turns left']);
  // Your own team's paste does, under a nickname too.
  const mine = fieldLine('weather', true, { value: 'sun', by: { side: 'you', species: 'Sableye', move: 'Sunny Day' } });
  assert.deepEqual(atTurns([turn(1), mine], { type: 'match', yourTeam: 'Gem (Sableye) (F) @ Heat Rock\n- Sunny Day' }), ['', 'Harsh sunlight, 8 turns left']);
  assert.deepEqual(atTurns([turn(1), mine]), ['', 'Harsh sunlight, 5+ turns left']);
});

test('a side\'s screens and Tailwind stand on that side, each with its own count', () => {
  const clay = { side: 'opp', species: 'Grimmsnarl', move: 'Light Screen' };
  const replay = buildReplay([turn(1), fieldLine('screen', true, { value: 'Light Screen', side: 'opp', by: clay }), fieldLine('tailwind', true, { side: 'you', by: { side: 'you', species: 'Sableye', move: 'Tailwind' } }),
    turn(2, { screens: { opp: ['Light Screen'] }, tailwind: { you: true } }), fieldLine('screen', true, { value: 'Reflect', side: 'opp', by: { ...clay, move: 'Reflect' } }),
    fieldLine('screen', false, { value: 'Light Screen', side: 'opp' }), fieldLine('tailwind', false, { side: 'you' })]);
  assert.deepEqual(replay.steps.map((s) => shown(s.state)).map((c) => [c.you.join(' / '), c.opp.join(' / ')]), [
    ['', ''], ['', 'Light Screen, 5+ turns left'], ['Tailwind, 4 turns left', 'Light Screen, 5+ turns left'], ['Tailwind, 3 turns left', 'Light Screen, 4+ turns left'],
    ['Tailwind, 3 turns left', 'Light Screen, 4+ turns left / Reflect, 5+ turns left'], ['Tailwind, 3 turns left', 'Reflect, 5+ turns left'], ['', 'Reflect, 5+ turns left']]);
  assert.deepEqual(replay.steps.at(-1).state.conditions.field, []);
});

test('no count is made up: a condition first seen already on, or named only by a choose screen, has none', () => {
  // Sandstorm known from its damage line only.
  assert.deepEqual(weatherAt([turn(1), fieldLine('weather', true, { value: 'sand', late: true }), turn(2, { weather: 'sand' })]), ['', 'Sandstorm', 'Sandstorm']);
  // A log from before `field` lines: the choose screen names it.
  assert.deepEqual(weatherAt([turn(1, { weather: 'snow', terrain: 'psychic', trickRoom: true, trickRoomTurns: 3, gravity: true })]), ['Snow / Psychic Terrain / Trick Room, 3 turns left / Gravity']);
  // A choose screen that no longer names it ends it, and one that names another weather drops the old start.
  const rain = fieldLine('weather', true, { value: 'rain', by: { side: 'opp', species: 'Pelipper', ability: 'Drizzle' } });
  assert.deepEqual(weatherAt([turn(1), rain, turn(2), turn(3, { weather: 'sun' })]), ['', 'Rain, 5+ turns left', '', 'Harsh sunlight']);
  // A Pokémon that Mega Evolved holds its stone, so what its ability set lasts five turns.
  const drought = fieldLine('weather', true, { value: 'sun', by: { side: 'opp', species: 'Pelipper', ability: 'Drought' } });
  assert.deepEqual(weatherAt([turn(1), { type: 'mega', side: 'opp', slot: 'left', species: 'Pelipper', form: 'Pelipper-Mega' }, drought]).at(-1), 'Harsh sunlight, 5 turns left');
});

test('a condition an ability sets after the turn\'s last move may count from the next turn: its count is a least', () => {
  const move = { type: 'move', side: 'you', slot: 'left', species: 'Sableye', move: 'Foul Play', targets: ['opp.left'] };
  const surge = fieldLine('terrain', true, { value: 'grassy', by: { side: 'you', species: 'Rillaboom', ability: 'Grassy Surge' } });
  const held = { type: 'match', yourTeam: 'Rillaboom @ Assault Vest' };
  // Sent in for a fainted Pokémon at the end of turn 1: four or five turns from turn 2 on.
  assert.deepEqual(weatherAt([turn(1), move, surge, turn(2, { terrain: 'grassy' })], held), ['', '', 'Grassy Terrain, 5 turns left', 'Grassy Terrain, 4+ turns left']);
  // Switched in at the start of turn 1, moves after it: exact.
  assert.deepEqual(weatherAt([turn(1), surge, move, turn(2, { terrain: 'grassy' })], held), ['', 'Grassy Terrain, 5 turns left', 'Grassy Terrain, 5 turns left', 'Grassy Terrain, 4 turns left']);
  // A lead's ability before turn 1 counts from turn 1.
  assert.deepEqual(weatherAt([surge, turn(1, { terrain: 'grassy' }), turn(2, { terrain: 'grassy' })], held), ['Grassy Terrain, 5 turns left', 'Grassy Terrain, 5 turns left', 'Grassy Terrain, 4 turns left']);
});

test('a saved live match: who set the terrain is named as the rest of the log names it, so its item is found', () => {
  const log = parsed('live-1');
  const names = new Set(log.filter((e) => e.side === 'you' && e.species).map((e) => e.species));
  const terrain = log.find((e) => e.type === 'field' && e.what === 'terrain' && e.on);
  assert.equal(terrain.by.species, 'Indeedee-F');
  assert.ok(names.has(terrain.by.species));
  const g = splitGames(log)[0];
  const at = (match) => buildReplay(g.events, match).steps.find((s) => s.event === terrain);
  assert.equal(at(g.match).focus.actor?.startsWith('you.'), true);
  assert.deepEqual(shown(at({ ...g.match, yourTeam: 'Indeedee-F @ Psychic Seed' }).state).field, ['Psychic Terrain, 5 turns left']);
  assert.deepEqual(shown(at({ ...g.match, yourTeam: 'Indeedee-F @ Terrain Extender' }).state).field, ['Psychic Terrain, 8 turns left']);
});

test('Trick Room and Gravity start and end at their lines, and a line the model does not know changes nothing', () => {
  const tr = fieldLine('trickRoom', true, { by: { side: 'opp', species: 'Grimmsnarl', move: 'Trick Room' } });
  assert.deepEqual(weatherAt([turn(1), tr, fieldLine('gravity', true), turn(2, { trickRoom: true, trickRoomTurns: 4, gravity: true }), fieldLine('gravity', false), fieldLine('trickRoom', false), fieldLine('fog', true)]),
    ['', 'Trick Room, 5 turns left', 'Trick Room, 5 turns left / Gravity, 5 turns left', 'Trick Room, 4 turns left / Gravity, 4 turns left', 'Trick Room, 4 turns left', '', '']);
});

test('the step list and the line above the field say what started or ended, in Chinese too', () => {
  const replay = buildReplay([turn(1), { type: 'move', side: 'opp', slot: 'right', species: 'Grimmsnarl', move: 'Light Screen', targets: [] },
    fieldLine('screen', true, { value: 'Light Screen', side: 'opp' }), fieldLine('weather', true, { value: 'sun' }), fieldLine('weather', false, { value: 'sun' })]);
  const rows = stepRows(replay.steps);
  assert.deepEqual(rows.slice(2).map((r) => [r.kind, r.under, r.side, r.who, r.text]), [['result', true, 'opp', null, 'Light Screen started'], ['result', true, null, null, 'Harsh sunlight started'], ['result', true, null, null, 'Harsh sunlight ended']]);
  assert.equal(eventLine(replay.steps[3]).what, 'Harsh sunlight started');
  setLocale('zh-TW');
  assert.equal(eventLine(replay.steps[3]).what, '大晴天開始了');
  assert.equal(turnsLeft({ left: 3, more: true }), '至少剩 3 回合');
  assert.equal(turnsLeft({ left: null, more: false }), '');
});

test('a weather or field line can be corrected by hand, and holds only what its condition has', async () => {
  const { applyEdit, EditError } = await import('../ui/log-edit.mjs');
  const events = [{ type: 'match' }, turn(1), fieldLine('weather', true, { value: 'rain', t: 5, src: 'ocr', conf: 'sure', by: { side: 'opp', species: 'Pelipper', ability: 'Drizzle' } })];
  // The reader took sun for rain: who set it no longer follows from the line.
  const { events: fixed } = applyEdit(events, { op: 'update', index: 2, fields: { value: 'sun' } });
  assert.deepEqual(fixed[2], { type: 'field', what: 'weather', on: true, value: 'sun', t: 5, src: 'manual', conf: 'sure' });
  // A missed Tailwind added: it needs its side, and a weather's name does not stay on it.
  const { events: added } = applyEdit(events, { op: 'insert', index: 2, event: { type: 'field', what: 'tailwind', side: 'you', on: true, value: 'rain' } });
  const line = added.find((e) => e.what === 'tailwind');
  assert.deepEqual([line.side, line.on, 'value' in line], ['you', true, false]);
  assert.deepEqual(buildReplay(added.slice(1)).steps.at(-1).state.conditions.you.map((c) => [c.what, c.left]), [['tailwind', 4]]);
  // The choose screens after it hold what the reader kept, without the Tailwind: the hand-made line stands over them
  // for its four turns, and one that ends a condition stands until the reader says it starts again.
  const later = [...added.slice(1), turn(2), turn(3), turn(4), turn(5)];
  assert.deepEqual(buildReplay(later).steps.slice(-4).map((s) => shown(s.state).you), [['Tailwind, 3 turns left'], ['Tailwind, 2 turns left'], ['Tailwind, 1 turn left'], []]);
  const ended = [turn(1, { weather: 'rain' }), { ...fieldLine('weather', false, { value: 'rain' }), src: 'manual' }, turn(2, { weather: 'rain' }), fieldLine('weather', true, { value: 'rain' }), turn(3, { weather: 'rain' })];
  assert.deepEqual(weatherAt(ended), ['Rain', '', '', 'Rain, 5+ turns left', 'Rain, 4+ turns left']);
  // Its end: the box left unticked.
  assert.equal(applyEdit(events, { op: 'update', index: 2, fields: { on: false } }).events[2].on, false);
  for (const [fields, why] of [[{ what: 'tailwind' }, /Side/], [{ value: 'grassy' }, /Which one/], [{ what: 'screen', side: 'opp' }, /Which one/], [{ what: 'fog' }, /Condition/]]) {
    assert.throws(() => applyEdit(events, { op: 'update', index: 2, fields }), (e) => e instanceof EditError && why.test(e.message), JSON.stringify(fields));
  }
});
