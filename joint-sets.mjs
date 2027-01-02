// Works out the sets of both sides together, for a game where neither player's stat points are known (a broadcast).
// One reading (a hit, who moved first) then says something of two Pokémon at once: "A's set and B's set are a pair that
// explains it". Two questions are answered from all of them:
//   jointListed  which listed sets can be part of an explanation of everything, and how likely each is by ladder use;
//   jointSearch  which stat points any legal spread leaves possible, for each Pokémon.
// units: [{ candidates: [{ item, weight, state }], natures: [{ name, weight }], fixed, rules: [{ ok: [per candidate] }] }]
//   rules: what the unit's own play says of its sets (review.mjs, two different moves with a Choice item).
//   taken: a Set of the items its teammates hold (team-items.mjs), which it cannot have whatever else is read.
// links: [{ a, b, unsure, forA(bState), forB(aState) }]: a and b are indexes of units; forA(bState) is the reading as a
//   question about a's set with b's given (hitReading and its like in review.mjs), forB the other way round.
import { NATURES } from 'pokecal/src/engine/natures.js';
import { calculateStat } from 'pokecal/src/engine/stats.js';
import { STAT_KEYS, SP_MAX, searchSpreads } from './spread-search.mjs';

const TAKEN = 1e4; // what a set with a teammate's item costs: more than all readings together
const MISS = 2; // what a reading nobody explains costs; an unsure one costs half
export const CRIT = 1 / 24; // a crit nobody read is as rare as a crit
const MAX_TABLE = 400_000; // entries of one table; beyond it the reading that says least is left out

// ---------- listed sets ----------

// A table over some units' sets: for each combination the least cost of the rest and the summed weight at that cost.
const sizeOf = (vars, sizes) => vars.reduce((n, v) => n * sizes[v], 1);
function stridesOf(vars, sizes) {
  const out = new Map();
  let step = 1;
  for (const v of vars) { out.set(v, step); step *= sizes[v]; }
  return out;
}

// Joins the tables that hold `gone` and sums it out: only its best values count for each combination of the others.
function eliminate(tables, gone, sizes) {
  const vars = [...new Set(tables.flatMap((t) => t.vars))].filter((v) => v !== gone);
  const n = sizeOf(vars, sizes);
  const out = { vars, cost: new Float64Array(n).fill(Infinity), weight: new Float64Array(n) };
  const steps = tables.map((t) => { const s = stridesOf(t.vars, sizes); return { t, own: vars.map((v) => s.get(v) ?? 0), gone: s.get(gone) ?? 0 }; });
  const at = new Array(vars.length).fill(0);
  for (let i = 0; i < n; i++) {
    const bases = steps.map(({ own }) => own.reduce((a, s, k) => a + s * at[k], 0));
    for (let g = 0; g < (gone === null ? 1 : sizes[gone]); g++) {
      let cost = 0, weight = 1;
      for (let k = 0; k < steps.length; k++) {
        const j = bases[k] + steps[k].gone * g;
        cost += steps[k].t.cost[j];
        weight *= steps[k].t.weight[j];
      }
      if (cost < out.cost[i]) { out.cost[i] = cost; out.weight[i] = weight; } else if (cost === out.cost[i]) out.weight[i] += weight;
    }
    for (let k = 0; k < at.length && ++at[k] === sizes[vars[k]]; k++) at[k] = 0;
  }
  return out;
}

// The units summed out one by one, the one that makes the smallest table first, until only `keep` is left.
// Null when a table would grow past the limit.
function reduce(tables, keep, sizes) {
  let left = tables;
  const todo = new Set(tables.flatMap((t) => t.vars).filter((v) => v !== keep));
  while (todo.size) {
    let next = null;
    for (const v of todo) {
      const size = sizeOf([...new Set(left.filter((t) => t.vars.includes(v)).flatMap((t) => t.vars))], sizes);
      if (!next || size < next.size) next = { v, size };
    }
    if (next.size > MAX_TABLE) return null;
    const mine = left.filter((t) => t.vars.includes(next.v));
    left = [...left.filter((t) => !t.vars.includes(next.v)), eliminate(mine, next.v, sizes)];
    todo.delete(next.v);
  }
  return eliminate(left, null, sizes);
}

// What one link says of every pair of listed sets: 1 explained, 2 only by a crit nobody read, 0 not explained.
function pairsOf(link, units) {
  const as = units[link.a].candidates, bs = units[link.b].candidates;
  const out = new Uint8Array(as.length * bs.length);
  // Sets that differ in nothing the hit depends on give the same answer, so each distinct one is worked out once.
  bs.forEach((b, j) => {
    const reading = link.forA(b.state);
    as.forEach((a, i) => { const f = reading.fit(a.state); out[i + as.length * j] = f.ok === false ? 0 : f.crit ? 2 : 1; });
  });
  return out;
}

// pairs: of an earlier answer for the same units and links, which saves working them out again.
// Answers { units: [{ fits: [per candidate: true when it is part of a best explanation], chance: [per candidate, sums to 1],
//   cost: [per candidate, what at least stays unexplained with it], weight: [per candidate, among those of its cost] }],
//   links: ['used' | 'aside' (no best explanation holds it: a misread, or a set nobody lists) | 'disputed' (some best
//   explanations hold it and others another reading instead: nothing says which is wrong) | 'skipped' (too much to work
//   out)], pairs: [per link, what it says of each pair alone] }.
export function jointListed(units, links, { pairs = links.map((l) => pairsOf(l, units)) } = {}) {
  const own = units.map((u) => u.candidates.map((c, i) => ({ weight: c.weight || 1e-9, cost: (u.rules ?? []).reduce((n, r) => n + (r.ok[i] ? 0 : MISS), u.taken?.has(c.item) ? TAKEN : 0) })));
  const state = links.map(() => 'used');
  // Sets that every reading treats alike are one entry of the tables.
  const classes = units.map((u, x) => {
    const byRow = new Map();
    u.candidates.forEach((c, i) => {
      const row = links.map((l, k) => {
        const n = units[l.a].candidates.length;
        if (l.a === x) { let s = ''; for (let j = 0; j < units[l.b].candidates.length; j++) s += pairs[k][i + n * j]; return s; }
        return l.b === x ? pairs[k].subarray(n * i, n * (i + 1)).join('') : '';
      }).join('|');
      const id = `${own[x][i].cost}|${row}`;
      if (!byRow.has(id)) byRow.set(id, { cost: own[x][i].cost, weight: 0, members: [] });
      const g = byRow.get(id);
      g.weight += own[x][i].weight;
      g.members.push(i);
    });
    return [...byRow.values()];
  });
  const sizes = classes.map((c) => c.length);
  const tables = [
    ...classes.map((c, x) => ({ vars: [x], cost: c.map((g) => g.cost), weight: c.map((g) => g.weight) })),
  ];
  const linkTable = (k, missCost = null, holdCost = 0) => {
    const { a, b, unsure } = links[k], n = units[a].candidates.length;
    const cost = [], weight = [];
    for (const gb of classes[b]) for (const ga of classes[a]) {
      const says = pairs[k][ga.members[0] + n * gb.members[0]];
      cost.push(says ? holdCost : missCost ?? (unsure ? MISS / 2 : MISS));
      weight.push(says === 2 ? CRIT : 1);
    }
    return { vars: [a, b], cost, weight };
  };
  // How much of all pairs a link leaves, by ladder use: near 1 it says little.
  const leaves = pairs.map((p, k) => {
    const as = own[links[k].a], bs = own[links[k].b];
    let sum = 0, all = 0;
    bs.forEach((b, j) => as.forEach((a, i) => { const w = a.weight * b.weight; all += w; if (p[i + as.length * j]) sum += w; }));
    return sum / all;
  });
  const active = () => links.map((_, k) => k).filter((k) => state[k] === 'used');
  const solve = (keep, tablesNow) => reduce(tablesNow, keep, sizes);
  let results;
  for (;;) {
    const now = [...tables, ...active().map((k) => linkTable(k))];
    results = units.map((_, x) => solve(x, now));
    if (results.every(Boolean)) break;
    state[active().sort((x, y) => leaves[y] - leaves[x])[0]] = 'skipped';
  }
  const best = results.length ? Math.min(...results[0].cost) : 0;
  // With something left unexplained: which readings does no best explanation hold?
  if (best > 0) {
    const used = active();
    for (const k of used) {
      // The least cost when this one reading has to hold, and when it must not.
      const least = (...costs) => { const t = solve(links[k].a, [...tables, ...used.map((j) => (j === k ? linkTable(j, ...costs) : linkTable(j)))]); return t ? Math.min(...t.cost) : Infinity; };
      if (least(1e6) > best) state[k] = 'aside';
      else if (least(null, 1e6) === best) state[k] = 'disputed';
    }
  }
  return {
    pairs, links: state,
    units: units.map((u, x) => {
      const least = Math.min(...results[x].cost);
      const total = classes[x].reduce((n, g, i) => n + (results[x].cost[i] === least ? results[x].weight[i] : 0), 0);
      const fits = u.candidates.map(() => false), chance = u.candidates.map(() => 0), cost = u.candidates.map(() => 0), weight = u.candidates.map(() => 0);
      classes[x].forEach((g, i) => {
        for (const m of g.members) { cost[m] = results[x].cost[i]; weight[m] = results[x].weight[i] * (own[x][m].weight / g.weight); }
        if (results[x].cost[i] !== least) return;
        for (const m of g.members) { fits[m] = true; chance[m] = (results[x].weight[i] / total) * (own[x][m].weight / g.weight); }
      });
      return { fits, chance, cost, weight };
    }),
  };
}

// ---------- every legal spread ----------

// The names of what a reading measures, in the measure of a group's low and high end ("0.1.min").
const NAMES = ['min', 'max', 'endures', 'may', 'critmin', 'critmax', 'critendures', 'critmay', 'defenderHp', 'speed'];
const endName = (() => { const cache = new Map(); return (g, e) => { const id = g * 2 + e; if (!cache.has(id)) cache.set(id, NAMES.map((k) => `${g}.${e}.${k}`)); return cache.get(id); }; })();

const anyRange = () => Object.fromEntries(STAT_KEYS.map((k) => [k, [0, SP_MAX]]));

// One reading as a question about one unit, when all that is known of the other is the range each of its stats is in:
// it holds when some set in those ranges explains it. The other's sets that could matter are, for each item, the two that
// make the measure smallest and largest: everything between them is taken as possible, so nothing possible is ruled out.
function readingFor(link, side, self, other, box) {
  if (link.listedOnly) return { listedOnly: true };
  const against = side === 'a' ? link.forA : link.forB;
  const probe = self.items[0].state;
  const groups = [];
  // The stats of the other's that the reading depends on; those of a move order are known.
  const matter = link.kind === 'speed' ? ['spe'] : side === 'a' ? link.takes : link.deals;
  // Items the reading makes no difference between are one.
  const kinds = new Set(), kindOf = side === 'a' ? link.itemB : link.itemA;
  for (const item of other.items.filter((i) => box.items.includes(i.name))) {
    const kind = kindOf(item.state);
    if (kinds.has(kind)) continue;
    kinds.add(kind);
    let low = null, high = null;
    const seen = new Set();
    for (const n of box.natures) {
      const size = (sp) => { const r = against({ ...item.state, nature: n.name, sp }); const m = r.measure(probe, {}); return { r, value: m ? r.size(m) : null }; };
      const least = Object.fromEntries(STAT_KEYS.map((k) => [k, n.stats[k][0]]));
      // Natures that leave these stats' ends alike need no second look.
      const id = matter.map((k) => n.stats[k].map((sp) => calculateStat({ base: item.state.pokemon.baseStats[k], stat: k, sp, nature: n.name })).join('-')).join();
      if (seen.has(id)) continue;
      seen.add(id);
      const base = size(least);
      if (base.value === null) return { listedOnly: true }; // the engine cannot say
      // Each stat's end that makes the measure smaller, and the one that makes it larger.
      const down = { ...least }, up = { ...least };
      for (const k of matter) {
        const [from, to] = n.stats[k];
        if (from === to) continue;
        const moved = size({ ...least, [k]: to }).value;
        if (moved < base.value) down[k] = to;
        if (moved > base.value) up[k] = to;
      }
      const l = size(down), h = size(up);
      if (!low || l.value < low.value) low = l;
      if (!high || h.value > high.value) high = h;
    }
    groups.push([low.r, high.r]);
  }
  // The unit's own HP is one number for all of them (spread-search.mjs swaps it in); an opponent's is not.
  const shared = side === 'b' && link.kind === 'hit';
  const as = groups[0][0].as;
  return {
    as, itemKind: side === 'a' ? link.itemA : link.itemB,
    hpMatters: (state) => groups.some((g) => g.some((r) => r.hpMatters?.(state))),
    measure(state, options) {
      const out = {};
      for (const [g, pair] of groups.entries()) for (const [e, r] of pair.entries()) {
        const m = r.measure(state, options);
        if (!m) return null;
        const names = endName(g, e);
        NAMES.forEach((k, i) => { if (m[k] !== undefined) out[shared && k === 'defenderHp' ? k : names[i]] = m[k]; });
      }
      return out;
    },
    judge(m, state) {
      const end = (g, e) => {
        const own = {}, names = endName(g, e);
        for (let i = 0; i < NAMES.length; i++) if (m[names[i]] !== undefined) own[NAMES[i]] = m[names[i]];
        if (shared) own.defenderHp = m.defenderHp;
        return own;
      };
      return groups.some((pair, g) => {
        const low = end(g, 0);
        if (pair[0].judge(low, state)) return true;
        const high = end(g, 1);
        return pair[1].judge(high, state) || pair[0].between(low, high);
      });
    },
  };
}

// Answers per unit { natures: [{ name, share, stats: { hp: [low, high], ... } }], items: [name], crit, skipped }, as
// searchSpreads does; natures is empty when a unit's readings contradict each other.
// Each unit is solved against the ranges of the others, then once more against what that left. Stopping there keeps a match
// without team sheets to seconds, and is safe: a range that could be narrower still holds everything possible.
export function jointSearch(units, links, { rounds = 2 } = {}) {
  const prepared = units.map((u) => {
    const items = new Map();
    u.candidates.forEach((c, i) => { if ((u.rules ?? []).every((r) => r.ok[i]) && !items.has(c.item)) items.set(c.item, { name: c.item, state: c.state }); });
    if (!items.size) for (const c of u.candidates) if (!items.has(c.item)) items.set(c.item, { name: c.item, state: c.state });
    return { items: [...items.values()], natures: u.exact ? [{ name: u.candidates[0].state.nature, weight: 1 }] : u.natures.length ? u.natures : Object.keys(NATURES).map((name) => ({ name, weight: 1 })), fixed: u.fixed || Boolean(u.exact) };
  });
  const boxes = units.map((u, x) => (u.exact
    ? { natures: [{ name: u.candidates[0].state.nature, share: 1, stats: Object.fromEntries(STAT_KEYS.map((k) => [k, [u.candidates[0].state.sp[k] ?? 0, u.candidates[0].state.sp[k] ?? 0]])) }], items: prepared[x].items.map((i) => i.name), crit: false, skipped: 0 }
    : { natures: prepared[x].natures.map((n) => ({ name: n.name, share: null, stats: anyRange() })), items: prepared[x].items.map((i) => i.name), crit: false, skipped: 0 }));
  const failed = new Set();
  let stale = new Set(units.map((_, x) => x).filter((x) => !units[x].exact && links.some((l) => l.a === x || l.b === x)));
  for (let round = 0; round < rounds && stale.size; round++) {
    const next = new Set();
    for (const x of stale) {
      if (failed.has(x)) continue;
      const mine = links.filter((l) => (l.a === x && !failed.has(l.b)) || (l.b === x && !failed.has(l.a)));
      const readings = mine.map((l) => (l.a === x ? readingFor(l, 'a', prepared[x], prepared[l.b], boxes[l.b]) : readingFor(l, 'b', prepared[x], prepared[l.a], boxes[l.a]))).filter(Boolean);
      const found = searchSpreads({ ...prepared[x], readings });
      const before = JSON.stringify([boxes[x].natures.map((n) => [n.name, n.stats]), boxes[x].items]);
      boxes[x] = found;
      if (!found.natures.length) failed.add(x);
      if (JSON.stringify([found.natures.map((n) => [n.name, n.stats]), found.items]) !== before) for (const l of mine) next.add(l.a === x ? l.b : l.a);
    }
    stale = new Set([...next].filter((x) => !units[x].exact));
  }
  return boxes;
}
