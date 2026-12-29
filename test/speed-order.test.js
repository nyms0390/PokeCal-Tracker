// What goes in Speed order besides moves: two Mega Evolutions in one turn, and Grassy Terrain's healing at a turn's
// end. Each is a Speed reading like "moved before", with no priority and no Quick Claw in it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatReview, loadContext, reviewLog } from '../review.mjs';
import { reviewView } from '../ui/review-view.mjs';
import { setLocale, told } from '../ui/i18n.mjs';

const ctx = loadContext();
// Politoed has 90 Speed, Gengar 178 (the most a Gengar can have before it Mega Evolves).
const TEAM = [
  'Politoed @ Leftovers\nAbility: Drizzle\nSPs: 32 HP / 12 Def / 22 SpA\nModest Nature\n- Protect\n',
  'Gengar @ Gengarite\nAbility: Cursed Body\nSPs: 2 HP / 32 SpA / 32 Spe\nTimid Nature\n- Shadow Ball\n',
].join('\n');
const event = (e) => ({ conf: 'sure', ...e });
const match = (more = {}) => event({ type: 'match', players: { you: 'me', opp: 'them' }, yourTeam: '', ...more });
const turn = (n, [you, cur = 150], [opp, pct = 80], field = {}) => event({ type: 'turn', n, field, active: { you: { left: { species: you, hp: { cur, max: 200 } } }, opp: { left: { species: opp, hp: { pct } } } } });
const mine = (species, move) => event({ type: 'move', side: 'you', slot: 'left', species, move, targets: ['opp.left'] });
const mega = (side, species) => event({ type: 'mega', side, slot: 'left', species, form: `${species}-Mega` });
const healed = (side, species, from, to, more = {}) => event({ type: 'hp', side, slot: 'left', species, from, to, unit: side === 'you' ? 'hp' : 'pct', cause: 'terrain', src: 'ocr', ...more });
const review = (log) => reviewLog(ctx, log, { teamPaste: TEAM });
const speedReadings = (log) => review(log).verdicts.flatMap((v) => v.checks.filter((c) => c.kind === 'speed'));
const GRASSY = { terrain: 'grassy' };
// A turn in Grassy Terrain whose end heals both, in this order.
const grassyTurn = (first, second, { field = GRASSY, next = field, more = {} } = {}) => {
  const line = { opp: healed('opp', 'Incineroar', 80, 86, more), you: healed('you', 'Politoed', 150, 162) };
  return [match(), turn(1, ['Politoed'], ['Incineroar'], field), mine('Politoed', 'Protect'), line[first], line[second], turn(2, ['Politoed', 162], ['Incineroar', 86], next)];
};

test('Grassy Terrain heals the faster Pokémon first: a Speed reading of the other side', () => {
  const [before] = speedReadings(grassyTurn('opp', 'you')), [after] = speedReadings(grassyTurn('you', 'opp'));
  assert.deepEqual(before.said, { other: 'Politoed', before: true, trickRoom: false, seen: 'terrain' });
  assert.match(before.text, /^Incineroar was healed by Grassy Terrain before your Politoed \(Speed 90\)$/);
  // Each listed set fits one of the two orders, and only a set with exactly 90 Speed fits both.
  assert.ok(before.fits.some((f) => f.ok) && before.fits.some((f) => !f.ok));
  for (const [i, f] of before.fits.entries()) {
    assert.equal(f.ok, f.speed >= 90, `set ${i} with Speed ${f.speed}`);
    assert.equal(after.fits[i].ok, f.speed <= 90);
  }
  assert.equal(after.said.before, false);
});

test('in Trick Room the slower one is healed first', () => {
  const room = { terrain: 'grassy', trickRoom: true };
  const [reading] = speedReadings(grassyTurn('opp', 'you', { field: room }));
  assert.equal(reading.said.trickRoom, true);
  for (const f of reading.fits) assert.equal(f.ok, f.speed <= 90);
});

test('the healing order says nothing where it may not be the Speed order', () => {
  assert.deepEqual(speedReadings(grassyTurn('opp', 'you', { field: { terrain: 'grassy', trickRoom: true }, next: GRASSY })), [], 'Trick Room ended at this turn\'s end');
  assert.deepEqual(speedReadings(grassyTurn('opp', 'you', { next: { terrain: 'grassy', tailwind: { opp: true } } })), [], 'a Tailwind is new on the next screen');
  assert.deepEqual(speedReadings(grassyTurn('opp', 'you', { more: { conf: 'likely' } })), [], 'a heal that was not read for sure');
  // A heal read before the turn's last move is not the turn's end.
  const early = [match(), turn(1, ['Politoed'], ['Incineroar'], GRASSY), healed('opp', 'Incineroar', 80, 86), healed('you', 'Politoed', 150, 162), mine('Politoed', 'Protect'), turn(2, ['Politoed', 162], ['Incineroar', 86], GRASSY)];
  assert.deepEqual(speedReadings(early), []);
  // No choose screen after the turn: nothing says what the field was at its end.
  assert.deepEqual(speedReadings(grassyTurn('opp', 'you').slice(0, -1)), []);
});

test('two Mega Evolutions in one turn: the faster goes first, by the Speed it had before', () => {
  const megas = (first, second) => [match(), turn(1, ['Gengar'], ['Froslass']), first, second, mine('Gengar-Mega', 'Shadow Ball'), turn(2, ['Gengar-Mega'], ['Froslass-Mega'])];
  const [before] = speedReadings(megas(mega('opp', 'Froslass'), mega('you', 'Gengar')));
  assert.deepEqual(before.said, { other: 'Gengar', before: true, trickRoom: false, seen: 'mega' });
  assert.match(before.text, /^Froslass Mega Evolved before your Gengar \(Speed 178\)$/);
  // Froslass has 110 base Speed like Gengar: only a set at full Speed can have gone first, and that on a tie.
  assert.ok(before.fits.some((f) => f.ok) && before.fits.some((f) => !f.ok));
  for (const f of before.fits) assert.equal(f.ok, f.speed >= 178);
  const [after] = speedReadings(megas(mega('you', 'Gengar'), mega('opp', 'Froslass')));
  for (const f of after.fits) assert.equal(f.ok, f.speed <= 178);
});

test('a Mega Evolution line read after a move of the turn was read late and says nothing', () => {
  const log = [match(), turn(1, ['Gengar'], ['Froslass']), mega('opp', 'Froslass'), mine('Gengar', 'Shadow Ball'), mega('you', 'Gengar'), turn(2, ['Gengar-Mega'], ['Froslass-Mega'])];
  assert.deepEqual(speedReadings(log), []);
});

test('a Pokémon that may have a Speed ability nobody showed gives no such reading', () => {
  // Venusaur can have Chlorophyll, and a Pokémon that Mega Evolves is not tested with each ability.
  const log = (field) => [match(), turn(1, ['Gengar'], ['Venusaur'], field), mega('opp', 'Venusaur'), mega('you', 'Gengar'), turn(2, ['Gengar-Mega'], ['Venusaur-Mega'], field)];
  assert.deepEqual(speedReadings(log({ weather: 'sun' })), []);
});

test('the report and the page say what was seen, in English and Chinese', () => {
  const log = grassyTurn('opp', 'you');
  assert.match(formatReview(review(log)), /T1: Incineroar was healed by Grassy Terrain before your Politoed \(Speed 90\)/);
  const texts = (events) => reviewView(ctx, review(events), events).cards.flatMap((c) => c.readings.map((r) => r.text));
  assert.deepEqual(texts(log), ['Healed by Grassy Terrain before your Politoed']);
  // A card lists the readings that rule a set out: going before a Gengar at full Speed does.
  const megas = [match(), turn(1, ['Gengar'], ['Froslass']), mega('opp', 'Froslass'), mega('you', 'Gengar'), turn(2, ['Gengar-Mega'], ['Froslass-Mega'])];
  assert.deepEqual(texts(megas), ['Mega Evolved before your Gengar']);
  setLocale('zh-TW');
  try {
    for (const text of [...texts(log), ...texts(megas), 'Healed by Grassy Terrain after your Politoed in Trick Room', 'Mega Evolved before Gengar in Trick Room', 'Healed by Grassy Terrain before Politoed']) {
      // Pokémon names are put into Chinese by the page's name lists, which this test does not load.
      assert.doesNotMatch(told(text), /Healed|Grassy|Mega|Evolved|before|after|your|Trick|Room/, text);
      assert.match(told(text), /先|後/, text);
    }
  } finally { setLocale('en'); }
});
