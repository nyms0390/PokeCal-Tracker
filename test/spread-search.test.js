// The search over every legal spread (spread-search.mjs), checked against the engine by brute force.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { formatReview, loadContext, reviewLog } from '../review.mjs';
import { calculateDamage } from 'pokecal/src/engine/damage.js';
import { createField } from 'pokecal/src/engine/field.js';
import { sideState } from 'pokecal/src/data/strategy-tools.js';
import { calculateStat } from 'pokecal/src/engine/stats.js';

const ctx = loadContext();
const POLITOED = 'Politoed @ Sitrus Berry\nAbility: Drizzle\nSPs: 32 HP / 12 Def / 22 SpA\nModest Nature\n- Protect\n';
const event = (e) => ({ conf: 'sure', ...e });
const lead = (opp, n = 1) => event({ type: 'turn', n, field: {}, active: {
  you: { left: { species: 'Politoed', hp: { cur: 197, max: 197 } } },
  opp: { left: { species: opp, hp: { pct: 100 } } },
} });
const mine = (move) => event({ type: 'move', side: 'you', slot: 'left', species: 'Politoed', move, targets: ['opp.left'] });
const theirs = (species, move) => event({ type: 'move', side: 'opp', slot: 'left', species, move, targets: ['you.left'] });
const hurt = (species, from, to, more = {}) => event({ type: 'hp', side: 'opp', slot: 'left', species, from, to, unit: 'pct', cause: 'move', ...more });
const review = (log, teamPaste = POLITOED) => reviewLog(ctx, [event({ type: 'match', yourTeam: 'Politoed @ Sitrus Berry' }), ...log], { teamPaste });
const searchOf = (r, species) => r.verdicts.find((v) => v.species === species).search;
const FAST = POLITOED.replace('32 HP / 12 Def / 22 SpA', '32 HP / 30 Spe');
const politoedSpeed = calculateStat({ base: 70, stat: 'spe', sp: 30, nature: 'Modest' });

test('move order that no listed spread explains still says how much Speed is possible', () => {
  const r = review([lead('Garchomp'), mine('Ice Beam'), theirs('Garchomp', 'Earthquake')], FAST);
  assert.equal(r.verdicts[0].fitting.length, 0);
  const { natures } = searchOf(r, 'Garchomp');
  // No nature the ladder uses for Garchomp is slow enough, so every other nature was tried: only those that lower Speed fit.
  assert.deepEqual(natures.map((n) => n.name).sort(), ['Brave', 'Quiet', 'Relaxed', 'Sassy']);
  const [low, high] = natures[0].stats.spe;
  const speed = (sp) => calculateStat({ base: 102, stat: 'spe', sp, nature: 'Brave' });
  assert.equal(low, 0);
  assert.ok(speed(high) <= politoedSpeed && speed(high + 1) > politoedSpeed);
  assert.match(formatReview(r), /Any spread: Brave .*Spe/);
});

test('a hit taken bounds HP and Defense together, exactly as testing every pair by itself does', () => {
  // Kingambit takes a Hydro Pump: what is possible is compared with one listed-set test per (HP, SpD) pair.
  const log = [lead('Kingambit'), mine('Hydro Pump'), hurt('Kingambit', 100, 48)];
  const { natures, items } = searchOf(review(log), 'Kingambit');
  const adamant = natures.find((n) => n.name === 'Adamant');
  const damage = (hp, spd, item) => {
    const dmg = hydroPump(hp, spd, item);
    return dmg.lo - 1.5 <= 52 && 52 <= dmg.hi + 1.5;
  };
  const possible = [];
  for (let hp = 0; hp <= 32; hp++) for (let spd = 0; spd <= 32; spd++) if (items.some((i) => damage(hp, spd, i))) possible.push([hp, spd]);
  assert.ok(possible.length > 0 && possible.length < 33 * 33);
  assert.deepEqual(adamant.stats.hp, [Math.min(...possible.map((p) => p[0])), Math.max(...possible.map((p) => p[0]))]);
  assert.deepEqual(adamant.stats.spd, [Math.min(...possible.map((p) => p[1])), Math.max(...possible.map((p) => p[1]))]);
});

test('stat points of one stat are limited by what the others need', () => {
  // Only an Assault Vest with nearly all points in HP and SpD takes this little, so an Adamant one has few left.
  const adamant = searchOf(review([lead('Kingambit'), mine('Hydro Pump'), hurt('Kingambit', 100, 79)]), 'Kingambit').natures.find((n) => n.name === 'Adamant');
  const { hp, spd, atk, spe } = adamant.stats;
  assert.ok(hp[0] > 20 && spd[0] > 20, `HP from ${hp[0]}, SpD from ${spd[0]}`);
  assert.ok(atk[1] <= 66 - hp[0] - spd[0], `Attack up to ${atk[1]}`);
  assert.deepEqual(atk, spe);
});

test('only an unread critical hit explains the damage: the search says so', () => {
  const s = searchOf(review([lead('Kingambit'), mine('Hydro Pump'), hurt('Kingambit', 100, 25)]), 'Kingambit');
  const plain = searchOf(review([lead('Kingambit'), mine('Hydro Pump'), hurt('Kingambit', 100, 48)]), 'Kingambit');
  assert.equal(plain.crit, false);
  assert.equal(s.crit, true);
});

test('a reading that no spread explains leaves nothing, and readings from an assumed set of yours are not searched', () => {
  const log = [lead('Kingambit'), mine('Water Gun'), hurt('Kingambit', 100, 97)];
  const r = review(log);
  assert.deepEqual(searchOf(r, 'Kingambit').natures, []);
  assert.match(formatReview(r), /No legal spread fits/);
  assert.equal(searchOf(review(log, ''), 'Kingambit'), null);
});

test('the live match: Kingambit has at least 25 Speed points whatever its spread', () => {
  const dir = new URL('../fixtures/live-1/', import.meta.url);
  const events = readFileSync(new URL('turn-log.jsonl', dir), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const r = reviewLog(ctx, events, { teamPaste: readFileSync(new URL('team.txt', dir), 'utf8') });
  const { natures, items } = searchOf(r, 'Kingambit');
  assert.equal(natures[0].name, 'Adamant');
  assert.deepEqual(natures[0].stats.spe, [25, 32]);
  assert.deepEqual(natures[0].stats.hp, [0, 32]);
  assert.ok(!items.includes('Choice Band'));
});

// The damage of Politoed's Hydro Pump to an Adamant Kingambit, straight from the engine, in % of its HP.
const attacker = sideState(ctx, null, { set: POLITOED });
const holders = new Map();
function hydroPump(hp, spd, item) {
  if (!holders.has(item)) holders.set(item, sideState(ctx, 'Kingambit', { spread: 'Adamant:0/0/0/0/0/0', item }));
  const defender = { ...holders.get(item), sp: { hp, atk: 0, def: 0, spa: 0, spd, spe: 0 }, currentHpFraction: 1 };
  const r = calculateDamage({ attacker: attacker.pokemon, defender: defender.pokemon, move: ctx.moveLookup.get('hydropump'), attackerState: attacker, defenderState: defender, field: createField({ format: 'doubles' }), moveOptions: { singleTarget: true } });
  return { lo: r.minDamage / r.defenderHp * 100, hi: r.maxDamage / r.defenderHp * 100 };
}
