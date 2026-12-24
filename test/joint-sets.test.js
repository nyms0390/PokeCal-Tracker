// Broadcast review: both sides' sets are unknown and worked out together.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { calculateDamage } from 'pokecal/src/engine/damage.js';
import { createField } from 'pokecal/src/engine/field.js';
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
