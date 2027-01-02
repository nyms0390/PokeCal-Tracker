// The live help drawn over the game's picture (ui/live-help.mjs): who is faster, what each of your moves does to who
// stands there, and what theirs do to yours, worked out for the newest choose screen of a game still being played.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createReviewer } from '../ui/reviewer.mjs';
import { splitGames } from '../ui/replay-model.mjs';

const file = (name, f) => readFileSync(new URL(`../fixtures/${name}/${f}`, import.meta.url), 'utf8');
const games = (name) => splitGames(file(name, 'turn-log.jsonl').trim().split('\n').map((l) => JSON.parse(l))).filter((g) => g.events.length).map((g) => [g.match, ...g.events].filter(Boolean));
const [game] = games('live-1'), teamPaste = file('live-1', 'team.txt');
const upTo = (events, n) => events.slice(0, events.findIndex((e) => e.type === 'turn' && e.n === n) + 1);
const reviews = createReviewer();
after(() => reviews.close());
const ask = async (events, more = {}) => (await reviews.review({ games: [events], index: 0, teamPaste, forms: {}, playing: true, ...more })).help;

const PASTE = `Rillaboom @ Assault Vest
Ability: Grassy Surge
SPs: 32 HP / 32 Atk / 2 Def
Adamant Nature
- Grassy Glide
- Wood Hammer
- High Horsepower
- Fake Out

Annihilape @ Choice Scarf
Ability: Defiant
SPs: 2 HP / 32 Atk / 32 Spe
Jolly Nature
- Rage Fist
- Close Combat
- Coaching
- Rock Slide`;
const mon = (species, hp) => ({ species, hp });
const turn = (n, active, field = {}) => ({ type: 'turn', n, t: n * 60, field, active });
const LEADS = { you: { left: mon('Rillaboom', { cur: 207, max: 207 }), right: mon('Annihilape', { cur: 187, max: 187 }) }, opp: { left: mon('Gholdengo', { pct: 100 }), right: mon('Incineroar', { pct: 100 }) } };
const made = (events, more) => ask([{ type: 'match' }, ...events], { teamPaste: PASTE, ...more });
const row = (help, slot, name) => help.yours[slot].moves.find((m) => m.name === name);

test('the help is of the newest choose screen, and only of a game still being played', async () => {
  const help = await ask(upTo(game, 2));
  assert.equal(help.turn, 2);
  assert.deepEqual(help.yours.left.targets.map((x) => x.species), ['Sneasler', 'Kingambit']);
  assert.equal(await ask(game, { playing: false }), undefined);
});

test('everyone on the field stands in Speed order: yours as one number, theirs as what still fits', async () => {
  const help = await ask(upTo(game, 2));
  // Modest Armarouge with no Speed points: 75 + 20. Relaxed Indeedee-F: (85 + 20) × 0.9, rounded down.
  const mine = Object.fromEntries(help.speed.filter((s) => s.side === 'you').map((s) => [s.species, [s.low, s.high]]));
  assert.deepEqual(mine, { Armarouge: [95, 95], 'Indeedee-F': [94, 94] });
  assert.equal(help.speed[0].species, 'Sneasler');
  assert.ok(help.speed[0].low < help.speed[0].high && help.speed[0].low > 95);
  const slow = await made([turn(1, LEADS, { trickRoom: true })]), fast = await made([turn(1, LEADS)]);
  assert.deepEqual(slow.speed.map((s) => s.species), fast.speed.map((s) => s.species).reverse());
  const wind = await made([turn(1, LEADS, { tailwind: { you: true } })]);
  assert.equal(wind.speed.find((s) => s.species === 'Rillaboom').low, 2 * fast.speed.find((s) => s.species === 'Rillaboom').low);
});

test('each of your moves has what it does to each opponent, in the order of the team', async () => {
  const help = await made([turn(1, LEADS)]);
  assert.deepEqual(help.yours.right.moves.map((m) => m.name), ['Rage Fist', 'Close Combat', 'Coaching', 'Rock Slide']);
  const [ghost, cat] = row(help, 'right', 'Close Combat').hits;
  assert.deepEqual([ghost.low, ghost.high, ghost.ko], [0, 0, 0]);
  assert.ok(cat.low > 40 && cat.high > cat.low);
  assert.equal(row(help, 'right', 'Coaching').status, true);
  assert.equal(row(help, 'right', 'Coaching').hits, undefined);
  assert.ok(row(help, 'left', 'Fake Out').hits, 'its first turn on the field');
});

test('the chance of a knock-out goes by the HP that is left', async () => {
  const at = async (pct) => row(await made([turn(1, { ...LEADS, opp: { left: mon('Gholdengo', { pct }), right: mon('Incineroar', { pct: 100 }) } })]), 'left', 'High Horsepower').hits[0];
  const [full, half, low] = [await at(100), await at(65), await at(5)];
  assert.equal(full.ko, 0);
  assert.ok(half.ko > 0 && half.ko < 1);
  assert.equal(low.ko, 1);
  assert.deepEqual([full.left, half.left, low.left], [100, 65, 5]);
});

test('a move that hits both is weaker than against one alone', async () => {
  const both = row(await made([turn(1, LEADS)]), 'right', 'Rock Slide').hits[1];
  const alone = row(await made([turn(1, { ...LEADS, opp: { right: LEADS.opp.right } })]), 'right', 'Rock Slide').hits[0];
  assert.ok(alone.low > both.low && alone.high > both.high);
});

test('Fake Out fails for a Pokémon that already stood there a turn, and works again once it came back', async () => {
  const stood = await made([turn(1, LEADS), turn(2, LEADS)]);
  assert.equal(row(stood, 'left', 'Fake Out').off, 'first-turn');
  const out = { type: 'switch', side: 'you', slot: 'left', out: 'Rillaboom', in: 'Milotic', t: 70 }, back = { type: 'switch', side: 'you', slot: 'left', out: 'Milotic', in: 'Rillaboom', t: 130 };
  const returned = await made([turn(1, LEADS), out, turn(2, { ...LEADS, you: { ...LEADS.you, left: mon('Milotic', { cur: 170, max: 170 }) } }), back, turn(3, LEADS)]);
  assert.ok(row(returned, 'left', 'Fake Out').hits);
});

test('their hits are the strongest of the moves seen and of those most of the ladder has, and say which', async () => {
  const help = await made([turn(1, LEADS)]);
  assert.deepEqual(help.theirs.targets.map((x) => x.species), ['Rillaboom', 'Annihilape']);
  const [ghold] = help.theirs.hitters;
  assert.deepEqual([ghold.species, ghold.hits[1].move, ghold.hits[1].seen], ['Gholdengo', 'Shadow Ball', false]);
  assert.ok(ghold.hits[1].ko > 0.5);
  const seen = await made([turn(1, LEADS), { type: 'move', side: 'opp', slot: 'left', species: 'Gholdengo', move: 'Shadow Ball', targets: ['you.right'], t: 65 }, turn(2, LEADS)]);
  assert.equal(seen.theirs.hitters[0].hits[1].seen, true);
});

test('their unseen moves are those of the form the sets are of, also where the ladder lists them under another name', async () => {
  const against = async (species, forms = {}) => (await made([turn(1, { ...LEADS, opp: { left: mon(species, { pct: 100 }) } })], { forms })).theirs.hitters[0].hits.map((h) => h?.move ?? null);
  for (const species of ['Floette', 'Salamence', 'Rotom']) assert.ok((await against(species)).every(Boolean), species);
  assert.ok((await against('Ninetales', { '0|opp|Ninetales': 'Ninetales-Alola' })).includes('Blizzard'));
});

test('HP that was not read is not taken for full HP', async () => {
  const opp = (hp) => ({ ...LEADS, opp: { left: mon('Gholdengo', hp), right: LEADS.opp.right } });
  const never = row(await made([turn(1, opp(null))]), 'left', 'High Horsepower').hits;
  assert.deepEqual([never[0].left, never[0].ko, never[0].unsure], [null, 0, true]);
  assert.equal(never[1].unsure, false);
  // The last HP read stands for it, but not for sure.
  const later = row(await made([turn(1, opp({ pct: 60 })), turn(2, opp(null))]), 'left', 'High Horsepower').hits[0];
  assert.deepEqual([later.left, later.unsure], [60, true]);
});

test('without your stat points there is no damage and no Speed of yours, and it says whose are missing', async () => {
  const help = await made([turn(1, LEADS)], { teamPaste: '' });
  assert.deepEqual(help.missing, ['Rillaboom', 'Annihilape']);
  assert.deepEqual(help.yours, {});
  assert.deepEqual(help.theirs.hitters, []);
  assert.deepEqual(help.speed.map((s) => s.side), ['opp', 'opp']);
  assert.ok(help.items.left[0].share > 0);
});

test('likely items are the ones of Their sets, none once the item is gone', async () => {
  const view = await reviews.review({ games: [upTo(game, 5)], index: 0, teamPaste, forms: {}, playing: true });
  const card = view.cards.find((c) => c.species === 'Garchomp');
  assert.deepEqual(view.help.items.right[0], card.items[0]);
  const gone = await made([turn(1, LEADS), { type: 'reveal', side: 'opp', species: 'Incineroar', item: 'Sitrus Berry', t: 65 }, turn(2, LEADS)]);
  assert.deepEqual(gone.items.right, []);
  const tricked = await made([turn(1, LEADS), { type: 'move', side: 'opp', slot: 'left', species: 'Gholdengo', move: 'Trick', targets: ['you.left'], t: 65 }, turn(2, LEADS)]);
  assert.deepEqual(tricked.items.left, [], 'it may hold another one now');
});

test('a broadcast gets no live help', async () => {
  const cast = games('floette-window2').at(-1), n = cast.filter((e) => e.type === 'turn')[1].n;
  assert.equal(await ask(upTo(cast, n), { teamPaste: '' }), undefined);
});
