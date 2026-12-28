// What HP that was read, and how long a weather or a screen lasted, say of an opposing Pokémon's item. Like the rules
// from how it played, these rule an item out for every spread, and only what was read counts: "its HP did not change"
// is two HP readings, not a line that did not come. Each rule is silent where something else could explain the numbers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatReview, loadContext, opponentCandidates, reviewLog } from '../review.mjs';
import { reviewView } from '../ui/review-view.mjs';

const ctx = loadContext();
const SETS = {
  Politoed: 'Politoed @ Mystic Water\nAbility: Drizzle\nSPs: 32 HP / 12 Def / 22 SpA\nModest Nature\n- Protect\n',
  Kingambit: 'Kingambit @ Black Glasses\nAbility: Defiant\nSPs: 32 HP / 32 Atk / 2 SpD\nAdamant Nature\n- Sucker Punch\n',
  Dragapult: 'Dragapult @ Choice Specs\nAbility: Clear Body\nSPs: 2 HP / 32 SpA / 32 Spe\nTimid Nature\n- Shadow Ball\n',
  Decidueye: 'Decidueye @ Scope Lens\nAbility: Long Reach\nSPs: 2 HP / 32 Atk / 32 Spe\nJolly Nature\n- Leaf Blade\n',
};
const TEAM = Object.values(SETS).join('\n');
const event = (e) => ({ conf: 'sure', ...e });
const match = (more = {}) => event({ type: 'match', players: { you: 'me', opp: 'them' }, yourTeam: '', ...more });
// A choose screen: your left Pokémon with its HP, their left one with its percent; partners where given.
const turn = (n, [you, cur = 200], [opp, pct = 100, more = {}], { field = {}, partner = null, oppPartner = null } = {}) => event({
  type: 'turn', n, field,
  active: {
    you: { left: { species: you, hp: { cur, max: 200 } }, ...(partner ? { right: { species: partner[0], hp: { cur: partner[1] ?? 200, max: 200 } } } : {}) },
    opp: { left: { species: opp, hp: { pct }, ...more }, ...(oppPartner ? { right: { species: oppPartner[0], hp: { pct: oppPartner[1] ?? 100 } } } : {}) },
  },
});
const mine = (species, move, more = {}) => event({ type: 'move', side: 'you', slot: 'left', species, move, targets: ['opp.left'], ...more });
const theirs = (species, move, more = {}) => event({ type: 'move', side: 'opp', slot: 'left', species, move, targets: ['you.left'], ...more });
const hurtMine = (species, from, to, more = {}) => event({ type: 'hp', side: 'you', slot: 'left', species, from, to, unit: 'hp', cause: 'move', ...more });
const hurt = (species, from, to, more = {}) => event({ type: 'hp', side: 'opp', slot: 'left', species, from, to, unit: 'pct', cause: 'move', ...more });
const review = (log) => reviewLog(ctx, log, { teamPaste: TEAM });
const verdict = (log, species) => review(log).verdicts.find((v) => v.species === species);
// The items the match leaves no listed set with, of those the Pokémon is listed with.
const gone = (log, species) => {
  const v = verdict(log, species);
  const all = [...new Set(opponentCandidates(ctx, species).map((c) => c.item))];
  return v ? all.filter((item) => !v.fitting.some((c) => c.item === item)).sort() : [];
};
// The items one rule takes away.
const outBy = (log, species, name) => {
  const v = verdict(log, species), check = v?.checks.find((c) => c.rule === name);
  if (!check) return [];
  const item = Object.fromEntries(v.candidates.map((c) => [c.id, c.item]));
  return [...new Set(check.fits.filter((f) => !f.ok).map((f) => item[f.id]))].sort();
};
const rule = (log, species, name) => Boolean(verdict(log, species)?.checks.some((c) => c.rule === name));

// ---------- Life Orb ----------

// Kingambit hits your Politoed in turn 1; `between` comes before its move, `after` behind it; then the next choose screen.
const orb = ({ before = [], after = [], pct = [100, 100], move = 'Iron Head', field = {}, next = 2 } = {}) => [
  match(), turn(1, ['Politoed'], ['Kingambit', pct[0]], { field }), ...before, theirs('Kingambit', move), hurtMine('Politoed', 200, 120), ...after,
  turn(next, ['Politoed', 120], ['Kingambit', pct[1]], { field }),
];

test('it dealt damage and its HP is the same on the next choose screen: no Life Orb', () => {
  assert.deepEqual(gone(orb(), 'Kingambit'), ['Life Orb']);
  assert.match(formatReview(review(orb())), /Kingambit dealt damage with Iron Head and its HP stayed at 100%, so it holds no Life Orb/);
  // Below full HP too, and when the HP before its move was read during the turn.
  assert.deepEqual(gone(orb({ pct: [64, 64] }), 'Kingambit'), ['Life Orb']);
  const hitFirst = orb({ before: [mine('Politoed', 'Scald'), hurt('Kingambit', 100, 70)], pct: [100, 70] });
  assert.ok(rule(hitFirst, 'Kingambit', 'lifeorb'));
});

test('Life Orb is not ruled out where the HP says nothing sure', () => {
  const silent = (log) => !rule(log, 'Kingambit', 'lifeorb');
  assert.ok(!silent(orb()), 'the plain case does rule it out');
  assert.ok(silent(orb({ pct: [100, 90] })), 'it lost a tenth');
  assert.ok(silent(orb({ pct: [100, null] })), 'its HP was not read after');
  // It was hit after its move: what it lost to its own item is not told apart.
  assert.ok(silent(orb({ after: [mine('Politoed', 'Scald'), hurt('Kingambit', 100, 70)], pct: [100, 70] })));
  // The HP read before its move is unsure.
  assert.ok(silent(orb({ before: [mine('Politoed', 'Scald'), hurt('Kingambit', 100, 70, { conf: 'unsure' })], pct: [100, 70] })));
  // Grassy Terrain heals at the end of the turn; a move that drains heals too.
  assert.ok(silent(orb({ field: { terrain: 'grassy' } })));
  // The next choose screen in the log is not the next turn's.
  assert.ok(silent(orb({ next: 3 })));
  // Its item may have changed hands.
  assert.ok(silent(orb({ before: [mine('Politoed', 'Trick')] })));
  // Its move did no damage that was read.
  const noHit = [match(), turn(1, ['Politoed'], ['Kingambit']), theirs('Kingambit', 'Iron Head'), turn(2, ['Politoed'], ['Kingambit'])];
  assert.ok(silent(noHit));
  // A status move costs a Life Orb holder nothing.
  const status = [match(), turn(1, ['Politoed'], ['Kingambit']), theirs('Kingambit', 'Swords Dance', { targets: [] }), turn(2, ['Politoed'], ['Kingambit'])];
  assert.ok(silent(status));
  // The damage after a status move is not that move's: the line of the move that did it was not read.
  assert.ok(silent([match(), turn(1, ['Politoed'], ['Kingambit']), theirs('Kingambit', 'Swords Dance', { targets: [] }), hurtMine('Politoed', 200, 120), turn(2, ['Politoed', 120], ['Kingambit'])]));
  // A Wish from the turn before heals it at the end of this one, and so does a Pollen Puff from its partner.
  const wish = [match(), turn(1, ['Politoed'], ['Kingambit']), theirs('Kingambit', 'Wish', { targets: [] }), ...orb().slice(1).map((e) => (e.type === 'turn' ? { ...e, n: e.n + 1 } : e))];
  assert.ok(silent(wish));
  assert.ok(silent(orb({ after: [event({ type: 'move', side: 'opp', slot: 'right', species: 'Amoonguss', move: 'Pollen Puff', targets: ['opp.left'] })] })));
  // Someone came in beside it: Hospitality heals a partner.
  assert.ok(silent(orb({ after: [event({ type: 'switch', side: 'opp', slot: 'right', out: null, in: 'Sinistcha' })] })));
});

test('Life Orb: Sheer Force and Magic Guard take no recoil, and a draining move heals it back', () => {
  const log = (species, move) => [match(), turn(1, ['Politoed'], [species]), theirs(species, move), hurtMine('Politoed', 200, 120), turn(2, ['Politoed', 120], [species])];
  assert.ok(rule(log('Garchomp', 'Dragon Claw'), 'Garchomp', 'lifeorb'));
  assert.ok(!rule(log('Garchomp', 'Drain Punch'), 'Garchomp', 'lifeorb'));
  // Conkeldurr can have Sheer Force.
  const sheer = ctx.pokemonLookup.get('conkeldurr');
  if (sheer?.champions?.legal) assert.ok(!rule(log('Conkeldurr', 'Mach Punch'), 'Conkeldurr', 'lifeorb'));
});

// ---------- Sitrus Berry ----------

const berry = ({ to = 40, next = 40, move = 'Shadow Ball', after = [], more = {}, status = {} } = {}) => [
  match(), turn(1, ['Dragapult'], ['Indeedee-F']), mine('Dragapult', move), hurt('Indeedee-F', 100, to, more), ...after,
  turn(2, ['Dragapult'], ['Indeedee-F', next, status]),
];

test('a hit took it below half and it did not gain a quarter: no Sitrus Berry', () => {
  assert.ok(gone(berry(), 'Indeedee-F').includes('Sitrus Berry'));
  assert.ok(rule(berry(), 'Indeedee-F', 'sitrus'));
  assert.match(formatReview(review(berry())), /Indeedee-F was left at 40% by Shadow Ball and is at 40% on the next choose screen, so it holds no Sitrus Berry/);
});

test('Sitrus Berry is not ruled out where something else could explain the HP', () => {
  const silent = (log) => !rule(log, 'Indeedee-F', 'sitrus');
  assert.ok(silent(berry({ to: 50, next: 50 })), 'shown as 50% it may be just above half');
  assert.ok(silent(berry({ next: 65 })), 'it gained a quarter');
  assert.ok(silent(berry({ next: null })), 'not read after');
  assert.ok(silent(berry({ more: { conf: 'unsure' } })));
  assert.ok(silent(berry({ more: { src: 'inferred' } })));
  // Hit again after the berry would have been eaten.
  assert.ok(silent(berry({ after: [event({ type: 'move', side: 'you', slot: 'right', species: 'Politoed', move: 'Scald', targets: ['opp.left'] }), hurt('Indeedee-F', 40, 15)], next: 15 })));
  // Poison or a burn takes HP at the end of the turn.
  assert.ok(silent(berry({ status: { status: 'psn' } })));
  // Knock Off takes the berry before it is eaten.
  assert.ok(silent(berry({ move: 'Knock Off' })));
  // It paid HP for a move of its own afterwards.
  assert.ok(silent(berry({ after: [theirs('Indeedee-F', 'Substitute', { targets: [] })] })));
  // An attack came after the hit: it may have reached it with the HP line unread. A Protect after it changes nothing.
  assert.ok(silent(berry({ after: [event({ type: 'move', side: 'you', slot: 'right', species: 'Politoed', move: 'Scald', targets: ['opp.left'] })], next: 41 })));
  assert.ok(!silent(berry({ after: [theirs('Indeedee-F', 'Protect', { targets: [] })] })));
  // Your move stops the healing, or eats the berry.
  for (const move of ['Psychic Noise', 'Bug Bite']) assert.ok(silent(berry({ move })), move);
});

test('Sitrus Berry is not ruled out once it may have been eaten with the line unread', () => {
  const silent = (log) => !rule(log, 'Indeedee-F', 'sitrus');
  // Turn 1 left it at 45% and the next choose screen shows 70%: it ate something. A hit to 30% in turn 2 that stays says nothing.
  const eaten = [
    match(), turn(1, ['Dragapult'], ['Indeedee-F']), mine('Dragapult', 'Shadow Ball'), hurt('Indeedee-F', 100, 45),
    turn(2, ['Dragapult'], ['Indeedee-F', 70]), mine('Dragapult', 'Shadow Ball'), hurt('Indeedee-F', 70, 30),
    turn(3, ['Dragapult'], ['Indeedee-F', 30]),
  ];
  assert.ok(silent(eaten));
  // It was at half or less before: the same.
  const low = [
    match(), turn(1, ['Dragapult'], ['Indeedee-F']), mine('Dragapult', 'Shadow Ball'), hurt('Indeedee-F', 100, 45), mine('Dragapult', 'Shadow Ball'), hurt('Indeedee-F', 70, 30),
    turn(2, ['Dragapult'], ['Indeedee-F', 30]),
  ];
  assert.ok(silent(low));
  // Its HP rose between two choose screens with nothing read for it.
  const rose = [
    match(), turn(1, ['Dragapult'], ['Indeedee-F', 60]), mine('Dragapult', 'Protect', { targets: [] }),
    turn(2, ['Dragapult'], ['Indeedee-F', 85]), mine('Dragapult', 'Shadow Ball'), hurt('Indeedee-F', 85, 40),
    turn(3, ['Dragapult'], ['Indeedee-F', 40]),
  ];
  assert.ok(silent(rose));
  // The low point was never read: the hit and the berry both went unread, and the choose screen shows 70%. Half or
  // less with a quarter back is at most three quarters, so from there on the berry may be eaten.
  const unread = [
    match(), turn(1, ['Dragapult'], ['Indeedee-F']), mine('Dragapult', 'Protect', { targets: [] }),
    turn(2, ['Dragapult'], ['Indeedee-F', 70]), mine('Dragapult', 'Shadow Ball'), hurt('Indeedee-F', 70, 40),
    turn(3, ['Dragapult'], ['Indeedee-F', 40]),
  ];
  assert.ok(silent(unread));
  // Your Curse or Salt Cure takes a quarter at the end of each turn, as much as the berry gives.
  const cursed = [match(), turn(1, ['Dragapult'], ['Indeedee-F']), mine('Dragapult', 'Curse'), ...berry().slice(1).map((e) => (e.type === 'turn' ? { ...e, n: e.n + 1 } : e))];
  assert.ok(silent(cursed));
  // Your Unnerve came in before the hit.
  const unnerve = berry(); unnerve.splice(2, 0, event({ type: 'switch', side: 'you', slot: 'right', out: 'Politoed', in: 'Tyranitar' }));
  assert.ok(silent(unnerve));
  // The log does not begin at the game's first turn.
  assert.ok(silent(berry().map((e) => (e.type === 'turn' ? { ...e, n: e.n + 3 } : e))));
});

// ---------- Rocky Helmet ----------

const helmet = ({ me = 'Kingambit', move = 'Iron Head', cur = [200, 200], after = [], field = {} } = {}) => [
  match(), turn(1, [me, cur[0]], ['Indeedee-F'], { field }), mine(me, move), hurt('Indeedee-F', 100, 55), ...after,
  turn(2, [me, cur[1]], ['Indeedee-F', 55], { field }),
];

test('your contact move hit it and your Pokémon lost no HP: no Rocky Helmet', () => {
  assert.ok(gone(helmet(), 'Indeedee-F').includes('Rocky Helmet'));
  assert.match(formatReview(review(helmet())), /your Kingambit's Iron Head made contact with Indeedee-F and Kingambit lost no HP, so it holds no Rocky Helmet/);
  assert.ok(rule(helmet({ cur: [150, 150] }), 'Indeedee-F', 'helmet'));
});

test('Rocky Helmet is not ruled out where the HP says nothing sure', () => {
  const silent = (log) => !rule(log, 'Indeedee-F', 'helmet');
  assert.ok(silent(helmet({ cur: [200, 167] })), 'it lost a sixth');
  assert.ok(silent(helmet({ me: 'Dragapult', move: 'Shadow Ball' })), 'no contact');
  assert.ok(silent(helmet({ me: 'Decidueye', move: 'Leaf Blade' })), 'Long Reach makes no contact');
  assert.ok(silent(helmet({ move: 'Knock Off' })), 'its item may be gone');
  // Your Pokémon was hit in the same turn: what it lost to the helmet is not told apart.
  assert.ok(silent(helmet({ after: [theirs('Indeedee-F', 'Psychic'), hurtMine('Kingambit', 200, 200, { effect: 'immune' })] })));
  assert.ok(silent(helmet({ field: { terrain: 'grassy' }, cur: [150, 150] })));
  // Your Wish from the turn before heals what the helmet took.
  const wish = [match(), turn(1, ['Kingambit'], ['Indeedee-F']), mine('Kingambit', 'Wish', { targets: [] }), ...helmet().slice(1).map((e) => (e.type === 'turn' ? { ...e, n: e.n + 1 } : e))];
  assert.ok(silent(wish));
  assert.ok(silent(helmet({ after: [event({ type: 'switch', side: 'you', slot: 'right', out: null, in: 'Sinistcha' })] })), 'Hospitality');
});

// ---------- how long it lasted ----------

const set = (what, value, by, more = {}) => event({ type: 'field', what, value, on: true, by: { side: 'opp', ...by }, ...more });
const ends = (what, value, more = {}) => event({ type: 'field', what, value, on: false, ...more });
// Your lead is one that sets no weather. Turns 1 to `last`, each with a Protect from both sides, with `at[n]` put into turn n (0: before the first choose screen).
const turns = (opp, last, at) => [match(), ...(at[0] ?? []), ...Array.from({ length: last }, (_, i) => [turn(i + 1, ['Kingambit'], [opp]), mine('Kingambit', 'Protect', { targets: [] }), theirs(opp, 'Protect', { targets: [] }), ...(at[i + 1] ?? [])]).flat()];

test('rain its Drizzle set ended after five turns: no Damp Rock; after eight: Damp Rock', () => {
  const drizzle = set('weather', 'rain', { species: 'Pelipper', ability: 'Drizzle' });
  const five = turns('Pelipper', 6, { 0: [drizzle], 5: [ends('weather', 'rain')] });
  assert.deepEqual(outBy(five, 'Pelipper', 'lasts-weather'), ['Damp Rock']);
  assert.match(formatReview(review(five)), /The rain Pelipper set lasted 5 turns, so it holds no Damp Rock/);
  const eight = turns('Pelipper', 9, { 0: [drizzle], 8: [ends('weather', 'rain')] });
  assert.deepEqual(outBy(eight, 'Pelipper', 'lasts-weather'), opponentCandidates(ctx, 'Pelipper').map((c) => c.item).filter((v, i, a) => a.indexOf(v) === i && v !== 'Damp Rock').sort());
  assert.match(formatReview(review(eight)), /The rain Pelipper set lasted 8 turns, so it holds a Damp Rock/);
  // The turn a move sets it in is the first of its five: set during turn 1, it is over at the end of turn 5.
  const dance = (end) => turns('Pelipper', end + 1, { 1: [set('weather', 'rain', { species: 'Pelipper', move: 'Rain Dance' })], [end]: [ends('weather', 'rain')] });
  assert.deepEqual(outBy(dance(5), 'Pelipper', 'lasts-weather'), ['Damp Rock']);
  assert.ok(!rule(dance(6), 'Pelipper', 'lasts-weather'), 'six turns is neither');
  assert.ok(verdict(dance(8), 'Pelipper').fitting.every((c) => c.item === 'Damp Rock'));
});

test('how long it lasted says nothing where the count is not sure', () => {
  const drizzle = set('weather', 'rain', { species: 'Pelipper', ability: 'Drizzle' });
  const silent = (log) => !rule(log, 'Pelipper', 'lasts-weather');
  assert.ok(silent(turns('Pelipper', 7, { 0: [drizzle], 6: [ends('weather', 'rain')] })), 'six turns is neither');
  assert.ok(silent(turns('Pelipper', 6, { 0: [drizzle] })), 'no end was read');
  // Another weather came in between, or it was already on when first seen.
  assert.ok(silent(turns('Pelipper', 6, { 0: [drizzle], 2: [event({ type: 'field', what: 'weather', value: 'sun', on: true })], 5: [ends('weather', 'sun')] })));
  assert.ok(silent(turns('Pelipper', 6, { 0: [set('weather', 'rain', { species: 'Pelipper', ability: 'Drizzle' }, { late: true })], 5: [ends('weather', 'rain')] })));
  // An ability that came in after the leads: at the start of a turn or at its end, which the count cannot tell.
  assert.ok(silent(turns('Pelipper', 8, { 2: [drizzle], 7: [ends('weather', 'rain')] })));
  assert.ok(silent(turns('Pelipper', 8, { 2: [drizzle], 6: [ends('weather', 'rain')] })));
  // Your lead could have set it too: the log names the one it saw, and the other may have been the one.
  const both = turns('Pelipper', 6, { 0: [drizzle], 5: [ends('weather', 'rain')] }).map((e) => (e.type === 'turn' ? { ...e, active: { ...e.active, you: { ...e.active.you, right: { species: 'Pelipper', hp: { cur: 150, max: 150 } } } } } : e));
  assert.ok(silent(both));
  // The end was only noticed late, or a move came after it in its turn (it runs out at the end of a turn).
  assert.ok(silent(turns('Pelipper', 6, { 0: [drizzle], 5: [ends('weather', 'rain', { late: true })] })));
  assert.ok(silent(turns('Pelipper', 6, { 0: [drizzle], 5: [ends('weather', 'rain'), mine('Kingambit', 'Protect', { targets: [] })] })));
  // A choose screen is missing from the log, so the turns are not counted.
  const gap = turns('Pelipper', 6, { 0: [drizzle], 5: [ends('weather', 'rain')] }).filter((e) => !(e.type === 'turn' && e.n === 3));
  assert.ok(silent(gap));
});

test('the turns left that two choose screens agree on prove the rock without waiting for the end', () => {
  const drizzle = set('weather', 'rain', { species: 'Pelipper', ability: 'Drizzle' });
  const idle = [mine('Kingambit', 'Protect', { targets: [] }), theirs('Pelipper', 'Protect', { targets: [] })];
  const screen = (n, left) => turn(n, ['Kingambit'], ['Pelipper'], { field: { weather: 'rain', weatherTurns: left } });
  const shows = (left, then = left - 1) => [match(), drizzle, screen(1, left), ...idle, screen(2, then), ...idle];
  assert.deepEqual(outBy(shows(5), 'Pelipper', 'lasts-weather'), ['Damp Rock']);
  assert.ok(!outBy(shows(8), 'Pelipper', 'lasts-weather').includes('Damp Rock'));
  assert.ok(outBy(shows(8), 'Pelipper', 'lasts-weather').length > 0);
  assert.ok(verdict(shows(8), 'Pelipper').fitting.every((c) => c.item === 'Damp Rock'));
  assert.ok(!rule(shows(6), 'Pelipper', 'lasts-weather'));
  // The digit is one small read: a single screen proves nothing, and neither do two that count differently.
  assert.ok(!rule([match(), drizzle, screen(1, 5), ...idle], 'Pelipper', 'lasts-weather'));
  assert.ok(!rule(shows(5, 7), 'Pelipper', 'lasts-weather'));
  assert.ok(!rule(shows(8, 4), 'Pelipper', 'lasts-weather'));
  // After a Rain Dance in turn 1 the choose screen of turn 2 shows 4 turns, or 7 with the rock.
  const danced = (left) => [...turns('Pelipper', 1, { 1: [set('weather', 'rain', { species: 'Pelipper', move: 'Rain Dance' })] }), screen(2, left), ...idle, screen(3, left - 1)];
  assert.deepEqual(outBy(danced(4), 'Pelipper', 'lasts-weather'), ['Damp Rock']);
  assert.ok(verdict(danced(7), 'Pelipper').fitting.every((c) => c.item === 'Damp Rock'));
  assert.ok(!rule(danced(5), 'Pelipper', 'lasts-weather'));
});

test('items that may be switched off, abilities that were moved and a possible Zoroark keep these rules silent', () => {
  // Embargo and Magic Room, whoever used them: the item may be doing nothing.
  assert.ok(rule(orb(), 'Kingambit', 'lifeorb'));
  for (const move of ['Embargo', 'Magic Room']) {
    assert.ok(!rule(orb({ before: [mine('Politoed', move)] }), 'Kingambit', 'lifeorb'), `Life Orb, your ${move}`);
    assert.ok(!rule(orb({ before: [theirs('Kingambit', move, { slot: 'right' })] }), 'Kingambit', 'lifeorb'), `Life Orb, their ${move}`);
    assert.ok(!rule(helmet({ after: [theirs('Indeedee-F', move)] }), 'Indeedee-F', 'helmet'), `Rocky Helmet, ${move}`);
    assert.ok(!rule(berry({ after: [theirs('Indeedee-F', move)] }), 'Indeedee-F', 'sitrus'), `Sitrus Berry, ${move}`);
    const rain = turns('Pelipper', 6, { 0: [set('weather', 'rain', { species: 'Pelipper', ability: 'Drizzle' })], 2: [theirs('Pelipper', move)], 5: [ends('weather', 'rain')] });
    assert.ok(!rule(rain, 'Pelipper', 'lasts-weather'), `Damp Rock, ${move}`);
  }
  // A Heal Block or a Psychic Noise from its own side stops the berry as well.
  for (const move of ['Heal Block', 'Psychic Noise']) {
    const blocked = [match(), turn(1, ['Dragapult'], ['Indeedee-F'], { oppPartner: ['Pelipper'] }), theirs('Pelipper', move, { slot: 'right', targets: ['opp.left'] }), ...berry().slice(1).map((e) => (e.type === 'turn' ? { ...e, n: e.n + 1 } : e))];
    assert.ok(!rule(blocked, 'Indeedee-F', 'sitrus'), move);
  }
  // A swapped or copied ability: Magic Guard, Long Reach or Unnerve may stand where the catalog does not put it.
  for (const move of ['Skill Swap', 'Entrainment']) {
    assert.ok(!rule(orb({ before: [theirs('Kingambit', move)] }), 'Kingambit', 'lifeorb'), move);
    assert.ok(!rule(helmet({ after: [theirs('Indeedee-F', move)] }), 'Indeedee-F', 'helmet'), move);
    assert.ok(!rule(berry({ after: [mine('Dragapult', move)] }), 'Indeedee-F', 'sitrus'), move);
  }
  // A Zoroark in their preview: the rain the log calls Pelipper's may be another's.
  const five = (more) => [match(more), ...turns('Pelipper', 6, { 0: [set('weather', 'rain', { species: 'Pelipper', ability: 'Drizzle' })], 5: [ends('weather', 'rain')] }).slice(1)];
  assert.ok(rule(five({ oppPreview: ['Pelipper', 'Kingambit'] }), 'Pelipper', 'lasts-weather'));
  assert.ok(!rule(five({ oppPreview: ['Pelipper', 'Zoroark'] }), 'Pelipper', 'lasts-weather'));
});

test('Rocky Helmet is ruled out only where your own item is known to let the damage through', () => {
  const by = (teamPaste) => Boolean(reviewLog(ctx, helmet(), teamPaste == null ? {} : { teamPaste }).verdicts.find((v) => v.species === 'Indeedee-F')?.checks.some((c) => c.rule === 'helmet'));
  assert.ok(by(TEAM));
  assert.ok(!by(null), 'no team: yours may hold Protective Pads');
  assert.ok(!by(TEAM.replace('Kingambit @ Black Glasses', 'Kingambit @ Shell Bell')), 'a Shell Bell gives HP back');
  // Your Pokémon's item was knocked off earlier in this game: what it holds now is not known.
  const knocked = [match(), turn(1, ['Kingambit'], ['Indeedee-F'], { oppPartner: ['Pelipper'] }), theirs('Pelipper', 'Knock Off', { slot: 'right' }), hurtMine('Kingambit', 200, 180),
    turn(2, ['Kingambit', 180], ['Indeedee-F'], { oppPartner: ['Pelipper'] }), mine('Kingambit', 'Iron Head'), hurt('Indeedee-F', 100, 55), turn(3, ['Kingambit', 180], ['Indeedee-F', 55], { oppPartner: ['Pelipper'] })];
  assert.ok(!rule(knocked, 'Indeedee-F', 'helmet'));
});

test('a screen that lasted five turns was not set with Light Clay; one that was broken says nothing', () => {
  const reflect = set('screen', 'Reflect', { species: 'Grimmsnarl', move: 'Reflect' }, { side: 'opp' });
  const five = turns('Grimmsnarl', 6, { 1: [reflect], 5: [ends('screen', 'Reflect', { side: 'opp' })] });
  assert.ok(rule(five, 'Grimmsnarl', 'lasts-screen'));
  assert.deepEqual(gone(five, 'Grimmsnarl'), ['Light Clay']);
  const eight = turns('Grimmsnarl', 9, { 1: [reflect], 8: [ends('screen', 'Reflect', { side: 'opp' })] });
  assert.ok(!rule(eight, 'Grimmsnarl', 'lasts-screen'), 'every listed Grimmsnarl holds it: nothing to rule out');
  // Eight turns are told from five on a Pokémon listed with other items.
  const byPelipper = set('screen', 'Reflect', { species: 'Pelipper', move: 'Reflect' }, { side: 'opp' });
  const long = turns('Pelipper', 9, { 1: [byPelipper], 8: [ends('screen', 'Reflect', { side: 'opp' })] });
  assert.equal(verdict(long, 'Pelipper').checks.find((c) => c.rule === 'lasts-screen')?.said.holds, true);
  // Screen Cleaner coming in ends it too.
  const cleaned = turns('Grimmsnarl', 6, { 1: [reflect], 5: [event({ type: 'switch', side: 'you', slot: 'right', out: null, in: 'Mr. Rime' }), ends('screen', 'Reflect', { side: 'opp' })] });
  assert.ok(!rule(cleaned, 'Grimmsnarl', 'lasts-screen'));
  for (const move of ['Brick Break', 'Court Change']) {
    const broken = turns('Grimmsnarl', 6, { 1: [reflect], 5: [mine('Kingambit', move), ends('screen', 'Reflect', { side: 'opp' })] });
    assert.ok(!rule(broken, 'Grimmsnarl', 'lasts-screen'), move);
  }
});

test('an item that was shown stands: a count against it is taken as misread', () => {
  const drizzle = set('weather', 'rain', { species: 'Pelipper', ability: 'Drizzle' });
  const log = [...turns('Pelipper', 9, { 0: [drizzle], 8: [ends('weather', 'rain')] }), event({ type: 'reveal', side: 'opp', species: 'Pelipper', item: 'Sitrus Berry' })];
  assert.ok(!rule(log, 'Pelipper', 'lasts-weather'));
  assert.match(formatReview(review(log)), /lasted 8 turns, so it holds a Damp Rock, but it was shown to hold a Sitrus Berry.*not counted/);
});

test('on a card each of these is an Item reading in a sentence of its own, at the step of the move', () => {
  const reading = (log, species) => reviewView(ctx, review(log), log).cards.find((c) => c.species === species).readings.filter((r) => r.kind === 'Item');
  const [life] = reading(orb(), 'Kingambit');
  assert.equal(life.text, 'Dealt damage with Iron Head and lost no HP');
  assert.equal(orb()[life.step + 1].move, 'Iron Head');
  assert.deepEqual(reading(berry(), 'Indeedee-F').map((r) => r.text), ['Left at 40% by Shadow Ball and gained no HP']);
  assert.deepEqual(reading(helmet(), 'Indeedee-F').map((r) => r.text), ['Took Iron Head from your Kingambit, a contact move that cost it no HP']);
  const five = turns('Pelipper', 6, { 0: [set('weather', 'rain', { species: 'Pelipper', ability: 'Drizzle' })], 5: [ends('weather', 'rain')] });
  assert.deepEqual(reading(five, 'Pelipper').map((r) => r.text), ['Its weather lasted 5 turns']);
});
