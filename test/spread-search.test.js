// The search over every legal spread (spread-search.mjs), checked against the engine by brute force.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { formatReview, loadContext, reviewLog } from '../review.mjs';
import { calculateDamage } from 'pokecal/src/engine/damage.js';
import { createField } from 'pokecal/src/engine/field.js';
import { sideState, survivalEndureSource } from 'pokecal/src/data/strategy-tools.js';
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

test('a reading that no spread explains is set aside and limits nothing, and readings from an assumed set of yours are not searched', () => {
  const log = [lead('Kingambit'), mine('Water Gun'), hurt('Kingambit', 100, 97)];
  const r = review(log);
  const v = r.verdicts.find((x) => x.species === 'Kingambit');
  assert.equal(v.checks[0].state, 'aside');
  assert.equal(v.search, null);
  assert.equal(v.fitting.length, v.total);
  assert.match(formatReview(r), /set aside/);
  assert.equal(searchOf(review(log, ''), 'Kingambit'), null);
});

test('an unsure HP reading limits no stat', () => {
  const unsure = review([lead('Kingambit'), mine('Water Gun'), hurt('Kingambit', 100, 97, { conf: 'unsure' })]);
  assert.equal(searchOf(unsure, 'Kingambit'), null);
  // Next to a sure one, only the sure one counts.
  const log = [lead('Kingambit'), mine('Hydro Pump'), hurt('Kingambit', 100, 48)];
  const more = [lead('Kingambit', 2), mine('Water Gun'), hurt('Kingambit', 48, 45, { conf: 'unsure' })];
  assert.deepEqual(searchOf(review([...log, ...more]), 'Kingambit').natures, searchOf(review(log), 'Kingambit').natures);
});

// One move order reading before the Mega Evolution, with Politoed at `spe` Speed points.
const beforeMega = (name, form, spe, theirsFirst) => {
  const order = [theirs(name, 'Protect'), mine('Water Gun')].map((e, i) => (i ? e : { ...e, move: 'Tackle' }));
  return review([lead(name), ...(theirsFirst ? order : order.reverse()), lead(name, 2), event({ type: 'mega', side: 'opp', slot: 'left', species: name, form })], POLITOED.replace('32 HP / 12 Def / 22 SpA', `32 HP / ${spe} Spe`));
};

test('a reading before the Mega Evolution is solved with the stats it had then', () => {
  for (const [spe, first] of [[8, false], [8, true], [16, true]]) {
    const { natures } = searchOf(beforeMega('Metagross', 'Metagross-Mega', spe, first), 'Metagross');
    const speed = calculateStat({ base: 70, stat: 'spe', sp: spe, nature: 'Modest' });
    assert.ok(natures.length > 0);
    for (const n of natures) {
      const fits = Array.from({ length: 33 }, (_, sp) => sp).filter((sp) => { const s = calculateStat({ base: 70, stat: 'spe', sp, nature: n.name }); return first ? s >= speed : s <= speed; });
      assert.deepEqual(n.stats.spe, [fits[0], fits.at(-1)], `${n.name}, ${spe} Spe, ${first ? 'before' : 'after'}`);
    }
  }
});

test('the natures tried are those of the Mega form, as in its listed sets', () => {
  const r = beforeMega('Charizard', 'Charizard-Mega-X', 0, true);
  const used = ctx.pokemonLookup.get('charizardmegax').champions.usage.natures.map((n) => n.name);
  const { natures } = searchOf(r, 'Charizard');
  assert.ok(natures[0].share !== null && natures.every((n) => used.includes(n.name)));
  assert.equal(natures[0].name, used.find((n) => natures.some((x) => x.name === n)));
});

test("the log's Floette is read as Floette-Eternal, before its Mega Evolution too", () => {
  const fits = (name) => reviewLog(ctx, [event({ type: 'match' }), lead(name), { ...theirs(name, 'Moonblast') }, mine('Water Gun'), lead(name, 2), event({ type: 'mega', side: 'opp', slot: 'left', species: name, form: 'Floette-Mega' })], { teamPaste: POLITOED.replace('32 HP / 12 Def / 22 SpA', '2 HP / 32 SpA / 32 Spe').replace('Modest', 'Timid') }).verdicts[0].fitting.map((c) => c.spread);
  assert.ok(fits('Floette').length > 0);
  assert.deepEqual(fits('Floette'), fits('Floette-Eternal'));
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

test('a hit survived on a Focus Sash is judged at every HP, not only at 0 HP points', () => {
  const GARCHOMP = 'Garchomp @ Life Orb\nAbility: Rough Skin\nSPs: 32 Atk\nHardy Nature\n- Rock Slide\n';
  const r = reviewLog(ctx, [
    event({ type: 'match', oppSheet: 'Alakazam @ Focus Sash\nAbility: Magic Guard\n- Protect' }),
    event({ type: 'turn', n: 1, field: {}, active: { you: { left: { species: 'Garchomp', hp: { cur: 183, max: 183 } } }, opp: { left: { species: 'Alakazam', hp: { pct: 100 } } } } }),
    event({ type: 'move', side: 'you', slot: 'left', species: 'Garchomp', move: 'Rock Slide', targets: ['opp.left'] }),
    hurt('Alakazam', 100, 1),
  ], { teamPaste: GARCHOMP });
  const { natures } = searchOf(r, 'Alakazam');
  // Straight from the engine: the Sash held, or the hit itself did 99%.
  const attacker = sideState(ctx, null, { set: GARCHOMP });
  const target = sideState(ctx, 'Alakazam', { spread: 'Lonely:0/0/0/0/0/0', item: 'Focus Sash', ability: 'Magic Guard' });
  const lonely = natures.find((n) => n.name === 'Lonely');
  const fits = [];
  for (let hp = 0; hp <= 32; hp++) for (let def = 0; def <= 32; def++) {
    const defender = { ...target, sp: { hp, atk: 0, def, spa: 0, spd: 0, spe: 0 }, currentHpFraction: 1 };
    const hit = calculateDamage({ attacker: attacker.pokemon, defender: defender.pokemon, move: ctx.moveLookup.get('rockslide'), attackerState: attacker, defenderState: defender, field: createField({ format: 'doubles' }), moveOptions: { singleTarget: true } });
    if (survivalEndureSource(hit) || (hit.minDamage / hit.defenderHp * 100 <= 100.5 && hit.maxDamage / hit.defenderHp * 100 >= 97.5)) fits.push([hp, def]);
  }
  const ends = (i) => [Math.min(...fits.map((f) => f[i])), Math.max(...fits.map((f) => f[i]))];
  assert.ok(ends(0)[1] < 32);
  assert.deepEqual([lonely.stats.hp, lonely.stats.def], [ends(0), ends(1)]);
});

test('a nature the team sheet shows is not replaced by one that fits better', () => {
  const r = reviewLog(ctx, [event({ type: 'match', oppSheet: 'Garchomp @ Life Orb\nAbility: Rough Skin\nJolly Nature\n- Earthquake' }), lead('Garchomp'), mine('Ice Beam'), theirs('Garchomp', 'Earthquake')], { teamPaste: FAST });
  // No Jolly spread is that slow. Another nature would be, and is not tried: the reading is what is left out.
  const v = r.verdicts.find((x) => x.species === 'Garchomp');
  assert.equal(v.checks.find((c) => c.kind === 'speed').state, 'aside');
  assert.equal(v.search, null);
});
