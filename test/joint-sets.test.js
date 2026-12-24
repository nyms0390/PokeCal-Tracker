// Broadcast review: both sides' sets are unknown and worked out together.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { calculateDamage } from 'pokecal/src/engine/damage.js';
import { createField } from 'pokecal/src/engine/field.js';
import { finalSpeed } from 'pokecal/src/engine/speed.js';
import { sideState } from 'pokecal/src/data/strategy-tools.js';
import { jointListed } from '../joint-sets.mjs';
import { formatReview, loadContext, reviewLog, sameMatch, splitMatches } from '../review.mjs';

const ctx = loadContext();
const fixture = splitMatches(readFileSync(new URL('../fixtures/floette-window2/turn-log.jsonl', import.meta.url), 'utf8').trim().split('\n').map((l) => JSON.parse(l)));
const event = (e) => ({ conf: 'sure', ...e });
const match = (more = {}) => event({ type: 'match', profile: 'broadcast-en', players: { you: null, opp: null }, yourTeam: '', ...more });
const turn = (n, you, opp, field = {}) => event({ type: 'turn', n, field, active: Object.fromEntries([['you', you], ['opp', opp]].map(([side, xs]) => [side, Object.fromEntries(xs.map(([species, pct = 100], i) => [i ? 'right' : 'left', { species, hp: { pct } }]))])) });
const move = (side, species, name, targets = [], slot = 'left') => event({ type: 'move', side, slot, species, move: name, targets });
const hp = (side, species, from, to, more = {}) => event({ type: 'hp', side, slot: 'left', species, from, to, unit: 'pct', cause: 'move', ...more });
const sheet = (species, item, ability, nature) => `${species} @ ${item}\nAbility: ${ability}\nLevel: 50\n${nature} Nature`;
const of = (review, side, species) => review.verdicts.find((v) => v.side === side && v.species === species);
const spreads = (v) => [...new Set(v.fitting.map((c) => c.spread))];

test('the listed sets are weighed exactly as trying every combination of all sets does', () => {
  // Three Pokémon in a ring, so no reading can be judged by itself. Each pair's answer is a fixed pattern.
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (let run = 0; run < 30; run++) {
    const units = [4, 3, 5].map((n) => ({ candidates: Array.from({ length: n }, (_, i) => ({ weight: 1 + Math.floor(random() * 9), state: i })) }));
    const says = [[0, 1], [1, 2], [2, 0]].map(([a, b]) => ({ a, b, unsure: random() < 0.3, table: units[a].candidates.map(() => units[b].candidates.map(() => (random() < 0.6 ? 0 : random() < 0.3 ? 2 : 1))) }));
    const links = says.map((l) => ({ ...l, forA: (j) => ({ fit: (i) => ({ ok: l.table[i][j] > 0, crit: l.table[i][j] === 2 }) }) }));
    let best = Infinity, sums = null;
    for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 5; k++) {
      const at = [i, j, k];
      const cost = says.reduce((n, l) => n + (l.table[at[l.a]][at[l.b]] ? 0 : l.unsure ? 1 : 2), 0);
      const weight = says.reduce((w, l) => w * (l.table[at[l.a]][at[l.b]] === 2 ? 1 / 24 : 1), at.reduce((w, c, x) => w * units[x].candidates[c].weight, 1));
      if (cost < best) { best = cost; sums = units.map((u) => u.candidates.map(() => 0)); }
      if (cost === best) at.forEach((c, x) => { sums[x][c] += weight; });
    }
    jointListed(units, links).units.forEach((u, x) => {
      const total = sums[x].reduce((a, w) => a + w, 0);
      u.chance.forEach((c, i) => assert.ok(Math.abs(c - sums[x][i] / total) < 1e-9));
      assert.deepEqual(u.fits, sums[x].map((w) => w > 0));
    });
  }
});

test('a hit narrows both the one that dealt it and the one that took it', () => {
  // Sheets give natures and items. The hit is as large as only a trained attacker against an untrained target makes it.
  const attacker = sideState(ctx, 'Sneasler', { spread: 'Adamant:2/32/0/0/0/32', item: 'White Herb', ability: 'Unburden' });
  const target = sideState(ctx, 'Incineroar', { spread: 'Brave:29/32/0/0/5/0', item: 'Sitrus Berry', ability: 'Intimidate' });
  const hit = calculateDamage({ attacker: attacker.pokemon, defender: target.pokemon, move: ctx.moveLookup.get('closecombat'), attackerState: attacker, defenderState: target, field: createField({}), critical: false, moveOptions: { singleTarget: true } });
  const amount = Math.round(hit.maxDamage / hit.defenderHp * 100);
  const log = [match({ yourTeam: sheet('Sneasler', 'White Herb', 'Unburden', 'Adamant'), oppSheet: 'Incineroar @ Sitrus Berry\nAbility: Intimidate' }),
    turn(1, [['Sneasler']], [['Incineroar']]), move('you', 'Sneasler', 'Close Combat', ['opp.left']), hp('opp', 'Incineroar', 100, 100 - amount)];
  const review = reviewLog(ctx, log);
  const [a, b] = [of(review, 'you', 'Sneasler'), of(review, 'opp', 'Incineroar')];
  assert.ok(spreads(a).includes('Adamant:2/32/0/0/0/32') && spreads(b).includes('Brave:29/32/0/0/5/0'));
  assert.ok(b.fitting.length < b.total);
  // Any legal spread: the true points are inside the ranges, and the attacker cannot be untrained.
  assert.ok(a.search.natures[0].stats.atk[0] > 0 && a.search.natures[0].stats.atk[1] === 32);
  assert.ok(b.search.natures.every((n) => n.stats.def[1] < 32));
});

test('ranges never leave out the spreads a game was made with', () => {
  let seed = 11;
  const pick = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const cast = [['Sneasler', 'White Herb', 'Unburden', 'Adamant', 'Close Combat', 'atk'], ['Rillaboom', 'Miracle Seed', 'Grassy Surge', 'Adamant', 'Wood Hammer', 'atk'], ['Whimsicott', 'Occa Berry', 'Prankster', 'Timid', 'Moonblast', 'spa'], ['Glimmora', 'Life Orb', 'Toxic Debris', 'Modest', 'Power Gem', 'spa']];
  for (let run = 0; run < 6; run++) {
    const made = cast.map(([species, item, ability, nature, , offence]) => {
      const sp = { hp: pick(33), atk: 0, def: 0, spa: 0, spd: 0, spe: 0 };
      sp[offence] = pick(33); sp.spe = Math.min(32, 66 - sp.hp - sp[offence]);
      return { ...sideState(ctx, species, { spread: `${nature}:0/0/0/0/0/0`, item, ability }), sp };
    });
    const log = [match({ yourTeam: cast.slice(0, 2).map(([a, b, c, d]) => sheet(a, b, c, d)).join('\n\n'), oppSheet: cast.slice(2).map(([a, b, c, d]) => sheet(a, b, c, d)).join('\n\n') })];
    let n = 0;
    for (const [x, y] of [[0, 2], [2, 0], [1, 3], [3, 1], [2, 1], [0, 3]]) {
      const [me, foe] = [made[x], made[y]], name = (i) => cast[i][0], side = (i) => (i < 2 ? 'you' : 'opp');
      const r = calculateDamage({ attacker: me.pokemon, defender: foe.pokemon, move: ctx.moveLookup.get(cast[x][4].toLowerCase().replace(' ', '')), attackerState: me, defenderState: { ...foe, currentHpFraction: 1 }, field: createField({}), critical: false, moveOptions: { singleTarget: true } });
      const did = Math.min(100, Math.round((pick(2) ? r.minDamage : r.maxDamage) / r.defenderHp * 100));
      const board = [[x, y].find((i) => i < 2), [x, y].find((i) => i > 1)];
      log.push(turn(++n, [[name(board[0])]], [[name(board[1])]]), move(side(x), name(x), cast[x][4], [`${side(y)}.left`]), hp(side(y), name(y), 100, 100 - did));
    }
    const review = reviewLog(ctx, log);
    cast.forEach(([species, , , nature], i) => {
      const found = of(review, i < 2 ? 'you' : 'opp', species).search.natures;
      assert.deepEqual(found.map((f) => f.name), [nature]);
      for (const [k, [low, high]] of Object.entries(found[0].stats)) assert.ok(low <= made[i].sp[k] && made[i].sp[k] <= high, `${species} ${k} ${made[i].sp[k]} in ${low}–${high}`);
    });
  }
});

test('Tailwind of the same turn counts for the moves after it, not for the one before', () => {
  // Incineroar outruns Sneasler only with the Tailwind its partner set earlier in the turn.
  const log = (tail) => [match(), turn(1, [['Sneasler']], [['Whimsicott'], ['Incineroar']]),
    ...tail, move('opp', 'Incineroar', 'Flare Blitz', ['you.left'], 'right'), move('you', 'Sneasler', 'Close Combat', ['opp.right']),
    turn(2, [['Sneasler']], [['Whimsicott'], ['Incineroar']], tail.length ? { tailwind: { opp: true } } : {})];
  const state = (tail) => of(reviewLog(ctx, log(tail)), 'you', 'Sneasler').checks.find((c) => c.said.first.species === 'Incineroar').state;
  assert.equal(state([move('opp', 'Whimsicott', 'Tailwind')]), 'used');
  assert.equal(state([]), 'aside'); // no Incineroar is that fast by itself: the reading is set aside, no set is ruled out
});

test('a highlight shown after the last turn is not taken for its moves', () => {
  const review = reviewLog(ctx, fixture[2]);
  assert.ok(review.verdicts.every((v) => v.checks.every((c) => c.state === 'used')));
  assert.match([...review.turnNotes.values()].flat().join('\n'), /Sneasler's Fake Out on: not checked, it had fainted/);
});

test('games 2 and 3 are one match and are read together; the cut-off game 1 names nobody and stays alone', () => {
  assert.deepEqual([0, 1, 2].map((i) => sameMatch(ctx, fixture, i)), [[0], [1, 2], [1, 2]]);
  const other = fixture[2].map((e) => (e.type === 'match' ? { ...e, players: { you: null, opp: 'Someone' } } : e));
  assert.deepEqual(sameMatch(ctx, [fixture[1], other], 0), [0]);
  // The item game 3 showed holds for game 2, and one listed spread is left of six: from a hit in each game.
  const whimsicott = of(reviewLog(ctx, [...fixture[1], ...fixture[2]]), 'opp', 'Whimsicott');
  assert.deepEqual(whimsicott.fitting.map((c) => c.id), ['Timid:28/0/0/7/12/19 @ Occa Berry']);
  assert.deepEqual(whimsicott.checks.filter((c) => c.fits.filter((f) => f.ok).length === 1).map((c) => c.game), [0, 1]);
});

test("the report names both sides, and a player's own view still asks for the team", () => {
  assert.match(formatReview(reviewLog(ctx, fixture[1])), /## Sets of the near side[\s\S]*## Sets of Liam/);
  const own = fixture[1].map((e) => (e.type === 'match' ? { ...e, profile: 'player-zh' } : e));
  assert.match(formatReview(reviewLog(ctx, own)), /Pass `--team`/);
});

test('move order never leaves out the Speed a game was made with, in Trick Room too', () => {
  let seed = 5;
  const pick = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const cast = [['Garchomp', 'Rocky Helmet', 'Rough Skin', 'Adamant'], ['Rillaboom', 'Miracle Seed', 'Grassy Surge', 'Adamant'], ['Milotic', 'Leftovers', 'Competitive', 'Bold'], ['Dragonite', 'Life Orb', 'Multiscale', 'Adamant']];
  let narrowed = 0;
  for (let run = 0; run < 12; run++) {
    const made = cast.map(([species, item, ability, nature]) => ({ ...sideState(ctx, species, { spread: `${nature}:0/0/0/0/0/0`, item, ability }), sp: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: pick(33) } }));
    const trickRoom = run % 2 === 1;
    const log = [match({ yourTeam: cast.slice(0, 2).map((c) => sheet(...c)).join('\n\n'), oppSheet: cast.slice(2).map((c) => sheet(...c)).join('\n\n') })];
    [[0, 2], [1, 3], [0, 3], [1, 2]].forEach((pair, n) => {
      const speed = (i) => finalSpeed(made[i], createField({}));
      const [first, second] = (speed(pair[0]) >= speed(pair[1])) !== trickRoom ? pair : [pair[1], pair[0]];
      log.push(turn(n + 1, [[cast[pair[0]][0]]], [[cast[pair[1]][0]]], trickRoom ? { trickRoom: true } : {}), ...[first, second].map((i) => move(i < 2 ? 'you' : 'opp', cast[i][0], 'Rock Slide')));
    });
    const review = reviewLog(ctx, log);
    cast.forEach(([species], i) => {
      const [low, high] = of(review, i < 2 ? 'you' : 'opp', species).search.natures[0].stats.spe;
      assert.ok(low <= made[i].sp.spe && made[i].sp.spe <= high, `${species} ${made[i].sp.spe} in ${low}–${high}`);
      if (low > 0 || high < 32) narrowed++;
    });
  }
  assert.ok(narrowed > 0);
});

// What the checks of one hit by Incineroar's Flare Blitz on Milotic say, with `before` earlier in the turn.
const blitz = (amount, { before = [], field = {}, after = {}, status = null, item = 'Charcoal' } = {}) => {
  const lineup = turn(2, [['Sneasler'], ['Incineroar']], [['Milotic'], ['Whimsicott']], after);
  if (status) lineup.active.you.right.status = status;
  return reviewLog(ctx, [match({ yourTeam: `${sheet('Incineroar', item, 'Intimidate', 'Adamant')}\n\n${sheet('Sneasler', 'White Herb', 'Unburden', 'Adamant')}`, oppSheet: `${sheet('Milotic', 'Leftovers', 'Competitive', 'Bold')}\n\n${sheet('Whimsicott', 'Occa Berry', 'Prankster', 'Timid')}` }),
    turn(1, [['Sneasler'], ['Incineroar']], [['Milotic'], ['Whimsicott']], field), ...before,
    move('you', 'Incineroar', 'Flare Blitz', ['opp.left'], 'right'), hp('opp', 'Milotic', 100, 100 - amount), lineup]);
};
const needsCrit = (review) => of(review, 'opp', 'Milotic').search.crit;
const hits = (review) => of(review, 'opp', 'Milotic')?.checks.filter((c) => c.kind === 'hit' && c.said.move === 'Flare Blitz').map((c) => [c.state, c.possible]) ?? [];

test('a screen halves a hit until it is broken', () => {
  const amount = 40; // through Reflect only a critical hit does this much to a Bold Milotic
  const reflect = { screens: { opp: ['Reflect'] } };
  const broken = [move('you', 'Sneasler', 'Brick Break', ['opp.left'])];
  assert.equal(needsCrit(blitz(amount, { field: reflect, after: reflect })), true);
  assert.equal(needsCrit(blitz(amount, { field: reflect, before: broken })), false);
});

test('a hit is not checked when the log does not say whether a burn came before it, or what the attacker holds', () => {
  assert.equal(hits(blitz(20)).length, 1);
  assert.deepEqual(hits(blitz(20, { status: 'brn' })), []);
  assert.deepEqual(hits(blitz(20, { before: [move('opp', 'Whimsicott', 'Switcheroo', ['you.right'], 'right')] })), []);
});

test('Fairy Aura counts only once its Pokémon has Mega Evolved', () => {
  const log = (later) => [match(), turn(1, [['Garchomp'], ['Floette']], [['Whimsicott']]), move('opp', 'Whimsicott', 'Moonblast', ['you.left']), hp('you', 'Garchomp', 100, 50),
    turn(2, [['Garchomp', 50], ['Floette']], [['Whimsicott']]), ...later];
  const fits = (later) => of(reviewLog(ctx, log(later)), 'opp', 'Whimsicott').fitting.map((c) => [c.id, c.share.toFixed(6)]);
  const mega = [event({ type: 'mega', side: 'you', slot: 'right', species: 'Floette', form: 'Floette-Mega' }), event({ type: 'reveal', side: 'you', species: 'Floette', ability: 'Fairy Aura' })];
  assert.deepEqual(fits(mega), fits([]));
});

test('two Pokémon with unread names, or a move repeated by Instruct, are no replay', () => {
  const hit = [move('you', 'Incineroar', 'Flare Blitz', ['opp.left'], 'right'), hp('opp', 'Milotic', 100, 80)];
  const count = (...before) => hits(reviewLog(ctx, [match(), turn(1, [['Sneasler'], ['Incineroar']], [['Milotic']]), ...before, ...hit])).length;
  assert.equal(count(move('opp', 'Bubbles', 'Protect'), move('opp', 'Pudding', 'Fake Out')), 1);
  assert.equal(count(move('you', 'Sneasler', 'Dire Claw'), move('opp', 'Milotic', 'Instruct', ['you.left']), move('you', 'Sneasler', 'Dire Claw')), 1);
  assert.equal(count(move('you', 'Sneasler', 'Dire Claw'), move('you', 'Sneasler', 'Dire Claw')), 0);
});

test('an item a move only aimed at is still held: the hit was blocked, or its target holds a Mega Stone', () => {
  const next = (before, pct = 100) => hits(reviewLog(ctx, [match(), turn(1, [['Sneasler'], ['Incineroar']], [['Milotic']]), ...before,
    turn(2, [['Sneasler'], ['Incineroar']], [['Milotic', pct]]), move('you', 'Incineroar', 'Flare Blitz', ['opp.left'], 'right'), hp('opp', 'Milotic', pct, pct - 20)])).length;
  const knockOff = move('you', 'Incineroar', 'Knock Off', ['opp.left'], 'right');
  assert.equal(next([move('opp', 'Milotic', 'Protect'), knockOff]), 1);
  assert.equal(next([knockOff], 60), 0); // the hit was not read, the lost HP was
  assert.equal(next([move('you', 'Sneasler', 'Trick', ['opp.left'])]), 0);
  const mega = reviewLog(ctx, [match(), turn(1, [['Incineroar']], [['Charizard-Mega-Y']]), move('you', 'Incineroar', 'Knock Off', ['opp.left']), hp('opp', 'Charizard-Mega-Y', 100, 60),
    turn(2, [['Incineroar']], [['Charizard-Mega-Y', 60]]), move('opp', 'Charizard-Mega-Y', 'Heat Wave', ['you.left']), hp('you', 'Incineroar', 100, 80)]);
  assert.equal(of(mega, 'opp', 'Charizard').checks.filter((c) => c.kind === 'hit').length, 2);
});

test('a Focus Sash that held is not taken for an item that does nothing', () => {
  const review = reviewLog(ctx, [match({ yourTeam: sheet('Sneasler', 'White Herb', 'Unburden', 'Adamant') }), turn(1, [['Sneasler']], [['Whimsicott']]), move('you', 'Sneasler', 'Gunk Shot', ['opp.left']), hp('opp', 'Whimsicott', 100, 1)]);
  const { fitting, total } = of(review, 'opp', 'Whimsicott');
  assert.ok(fitting.length > 0 && fitting.length < total);
  assert.deepEqual([...new Set(fitting.map((c) => c.item))], ['Focus Sash']);
});

test('a screen put up later in the turn does not halve a hit made before it', () => {
  const later = [move('opp', 'Whimsicott', 'Reflect', [], 'right')];
  const log = (before) => [match(), turn(1, [['Sneasler'], ['Incineroar']], [['Milotic'], ['Whimsicott']]), ...before,
    move('you', 'Incineroar', 'Flare Blitz', ['opp.left'], 'right'), hp('opp', 'Milotic', 100, 80), ...later, turn(2, [['Sneasler'], ['Incineroar']], [['Milotic', 80], ['Whimsicott']], { screens: { opp: ['Reflect'] } })];
  const fits = (before) => of(reviewLog(ctx, log(before)), 'opp', 'Milotic').fitting.map((c) => [c.id, c.share.toFixed(6)]);
  assert.deepEqual(fits([move('you', 'Sneasler', 'Brick Break', ['opp.right'])]), fits([move('you', 'Sneasler', 'Dire Claw', ['opp.right'])]));
});

test('a status taken some time in the turn leaves out only the hits it would change', () => {
  const hex = (name, target, attacker) => {
    const after = turn(2, [['Gengar']], [['Milotic', 70]]);
    after.active.opp.left.status = target; after.active.you.left.status = attacker;
    return of(reviewLog(ctx, [match(), turn(1, [['Gengar']], [['Milotic']]), move('you', 'Gengar', name, ['opp.left']), hp('opp', 'Milotic', 100, 70), after]), 'opp', 'Milotic')?.checks.filter((c) => c.kind === 'hit').length ?? 0;
  };
  assert.deepEqual([hex('Hex'), hex('Hex', 'brn'), hex('Shadow Ball', 'brn'), hex('Shadow Ball', null, 'brn')], [1, 0, 1, 1]);
});

test('a whole game saved without its profile is still seen as a broadcast', () => {
  const log = [event({ type: 'match', players: {}, yourTeam: '' }), turn(1, [['Incineroar']], [['Milotic']]), move('you', 'Incineroar', 'Flare Blitz', ['opp.left']), hp('opp', 'Milotic', 100, 80)];
  assert.deepEqual(reviewLog(ctx, log).verdicts.map((v) => v.side).sort(), ['opp', 'you']);
});

test("Electro Ball is weighed with both sides' Speed, and narrows no range: its power goes by them in steps", () => {
  const review = reviewLog(ctx, [match(), turn(1, [['Rotom-Wash']], [['Whimsicott']]), move('you', 'Rotom-Wash', 'Electro Ball', ['opp.left']), hp('opp', 'Whimsicott', 100, 70)]);
  // Only the faster ones among the listed Rotom do this much, and those holding a Choice Scarf are.
  const rotom = of(review, 'you', 'Rotom-Wash');
  assert.ok(rotom.fitting.some((c) => c.spread === 'Calm:31/0/0/0/23/12' && c.item === 'Choice Scarf'));
  for (const v of review.verdicts) assert.deepEqual([v.search.skipped, v.search.natures[0].stats.spe], [1, [0, 32]]);
});

test('two readings no sets explain both are named, and narrow no range', () => {
  // Between listed sets with these natures and items, 20% needs an untrained Incineroar and 45% a trained one.
  const review = (...amounts) => reviewLog(ctx, [match({ yourTeam: sheet('Incineroar', 'Charcoal', 'Intimidate', 'Adamant'), oppSheet: sheet('Milotic', 'Leftovers', 'Competitive', 'Bold') }),
    ...amounts.flatMap((n, i) => [turn(i + 1, [['Incineroar']], [['Milotic']]), move('you', 'Incineroar', 'Flare Blitz', ['opp.left']), hp('opp', 'Milotic', 100, 100 - n)])]);
  assert.deepEqual(hits(review(20)), [['used', true]]);
  const both = review(20, 45);
  assert.deepEqual(hits(both), [['disputed', false], ['disputed', false]]);
  for (const v of both.verdicts) {
    assert.equal(v.search.skipped, 2);
    assert.ok(v.search.natures.length && v.search.natures.every((n) => Object.values(n.stats).every(([low, high]) => low === 0 && high === 32)));
  }
  const text = formatReview(both);
  assert.match(text, /No listed sets explain every reading/);
  assert.equal(text.match(/disagrees with another reading/g).length, 4); // each reading on both Pokémon
  // Without team sheets too, where each side alone could still be stretched to fit.
  const open = reviewLog(ctx, [match(), ...[20, 45].flatMap((n, i) => [turn(i + 1, [['Incineroar']], [['Milotic']]), move('you', 'Incineroar', 'Flare Blitz', ['opp.left']), hp('opp', 'Milotic', 100, 100 - n)])]);
  assert.deepEqual(hits(open), [['disputed', false], ['disputed', false]]);
  for (const v of open.verdicts) assert.ok(v.search.skipped === 2 && v.search.natures.every((n) => Object.values(n.stats).every(([low, high]) => low === 0 && high === 32)));
  // A third reading settles it: the odd one out is set aside.
  assert.deepEqual(hits(review(45, 20, 45)).map(([state]) => state), ['used', 'aside', 'used']);
});

test('games are one match for three games at most, until a player has won two, and with the same Pokémon where nobody is named', () => {
  const game = (players, far, winner = null) => [match({ players: { you: null, opp: null, ...players } }), turn(1, [['Sneasler'], ['Incineroar']], far.map((x) => [x])), event({ type: 'end', winner })];
  const far = ['Milotic', 'Whimsicott'], names = { you: 'Alice', opp: 'Bob' };
  const matches = (...games) => games.map((_, i) => sameMatch(ctx, games, i).join(''));
  assert.deepEqual(matches(...Array(4).fill(game(names, far))), ['012', '012', '012', '3']);
  assert.deepEqual(matches(game(names, far, 'opp'), game(names, far, 'opp'), game(names, far)), ['01', '01', '2']);
  assert.deepEqual(matches(game({ you: 'Alice' }, far), game({ you: 'Alice' }, far), game({ you: 'Alice' }, ['Garchomp', 'Dragonite'])), ['01', '01', '2']);
});

test('one that may have moved first by its Quick Claw says nothing of its Speed', () => {
  const order = (item, slow = 'Torkoal') => of(reviewLog(ctx, [match({ yourTeam: sheet(slow, item, 'Drought', 'Quiet'), oppSheet: sheet('Sneasler', 'White Herb', 'Unburden', 'Jolly') }),
    turn(1, [[slow]], [['Sneasler']]), move('you', slow, 'Heat Wave', ['opp.left']), move('opp', 'Sneasler', 'Dire Claw', ['you.left'])]), 'opp', 'Sneasler').checks.filter((c) => c.kind === 'speed').map((c) => c.state);
  assert.deepEqual([order('Charcoal'), order('Quick Claw')], [['aside'], ['used']]);
});

test("an ability read again does not undo the other side's weather", () => {
  const drizzle = event({ type: 'reveal', side: 'opp', slot: 'left', species: 'Pelipper', ability: 'Drizzle' });
  const share = (again) => of(reviewLog(ctx, [match(), turn(1, [['Torkoal'], ['Incineroar']], [['Garchomp'], ['Milotic']]),
    event({ type: 'switch', side: 'opp', slot: 'left', in: 'Pelipper', out: 'Garchomp' }), drizzle, move('you', 'Torkoal', 'Sunny Day'), ...again,
    move('you', 'Incineroar', 'Flare Blitz', ['opp.right'], 'right'), hp('opp', 'Milotic', 100, 60)]), 'opp', 'Milotic').fitting.map((c) => [c.id, c.share.toFixed(6)]);
  assert.deepEqual(share([drizzle]), share([]));
});

test('one player named differently by the team sheet and the battle text is still one match when the teams are the same', () => {
  const game = (opp, oppSheet) => [match({ players: { you: null, opp }, yourTeam: sheet('Sneasler', 'White Herb', 'Unburden', 'Jolly'), oppSheet }), turn(1, [['Sneasler']], [['Milotic']])];
  const team = sheet('Milotic', 'Leftovers', 'Competitive', 'Bold'), other = sheet('Milotic', 'Sitrus Berry', 'Competitive', 'Calm');
  assert.deepEqual(sameMatch(ctx, [game('LIAM SMITH', team), game('Liam', team)], 0), [0, 1]);
  assert.deepEqual(sameMatch(ctx, [game('Liam', team), game('Liam', other)], 0), [0]);
});
