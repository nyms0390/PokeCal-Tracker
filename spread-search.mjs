// Which stat points an opposing Pokémon can have at all: every legal spread is tested against the readings of a
// match, not only the ones Smogon lists. Trying each spread by itself is out of reach (33 values in six stats), but
// one reading only depends on one or two stats (a hit taken: HP and one defence; a hit dealt: one offence; move
// order: Speed). So each reading is solved over its own stats, and the answers are joined under the point budget.
import { calculateStat } from 'pokecal/src/engine/stats.js';
import { NATURES } from 'pokecal/src/engine/natures.js';

export const STAT_KEYS = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'];
export const SP_BUDGET = 66;
export const SP_MAX = 32;
const ALL = Array.from({ length: SP_MAX + 1 }, (_, sp) => sp);
const EMPTY = Object.fromEntries(STAT_KEYS.map((k) => [k, 0]));
const solvers = new WeakMap(); // reading -> the items it was solved for -> its solver

// readings: { measure(state, { allowCrit }), judge(measured, state), hpMatters(state), as(state) }. `measure` gives a flat object of
// numbers, or null when the engine cannot say; `judge` says whether those explain the reading. hpMatters: the Pokémon's
// own HP changes more than the share a hit takes (a Focus Sash), so it is measured at every HP.
// as(state): the state in the form the Pokémon had at that reading (before a Mega Evolution), whose stats count there.
// listedOnly: the reading goes by its stats in steps, which moving one stat at a time does not show; it is not used here.
// items: [{ name, state }] the candidate items with the Pokémon's state holding each.
// natures: [{ name, weight }] by ladder use. When none of them can fit, every nature is tried,
//   unless `fixed` (a team sheet shows the nature).
// Answers { natures: [{ name, share, stats: { hp: [low, high], ... } }], items: [name], crit, skipped }:
//   share: the nature's ladder use among those that still fit (null when none of those listed fits);
//   crit: only a critical hit nobody read explains the readings; skipped: readings not used, as no single pair of stats decides them
//   (unused: those readings themselves).
export function searchSpreads({ items, natures, readings, fixed = false }) {
  // A reading is asked again when another one is left out (review.mjs): what was worked out for it is kept with it.
  const kept = items.map((i) => `${i.name}|${i.state.pokemon?.id ?? ''}`).join();
  const each = readings.map((r) => {
    const mine = solvers.get(r) ?? new Map();
    solvers.set(r, mine);
    if (!mine.has(kept)) mine.set(kept, solver(r, items));
    return mine.get(kept);
  });
  const solved = each.filter(Boolean);
  const skipped = readings.length - solved.length;
  const unused = readings.filter((r, i) => !each[i]);
  const listed = natures.filter((n) => NATURES[n.name]);
  const every = Object.keys(NATURES).map((name) => ({ name, weight: 0 }));
  for (const allowCrit of [false, true]) {
    for (const pool of fixed ? [listed] : listed.length ? [listed, every] : [every]) {
      const found = [];
      const possible = new Set();
      for (const nature of pool) {
        const stats = new Map(STAT_KEYS.map((k) => [k, new Set()]));
        const answers = new Map(); // items no reading tells apart have the same answer
        for (const item of items) {
          const kind = solved.map((s) => s.itemKind?.(item.state) ?? item.name).join();
          if (!answers.has(kind)) answers.set(kind, join(solved, { ...item.state, nature: nature.name }, item.name, allowCrit, stats));
          if (answers.get(kind)) possible.add(item.name);
        }
        if (stats.get('hp').size) found.push({ ...nature, stats: Object.fromEntries([...stats].map(([k, set]) => [k, [Math.min(...set), Math.max(...set)]])) });
      }
      if (!found.length) continue;
      const total = found.reduce((a, n) => a + n.weight, 0);
      return {
        natures: found.sort((a, b) => b.weight - a.weight).map(({ name, weight, stats }) => ({ name, share: total ? weight / total : null, stats })),
        items: items.map((i) => i.name).filter((n) => possible.has(n)), crit: allowCrit, skipped, unused,
      };
    }
  }
  return { natures: [], items: [], crit: false, skipped, unused };
}

// Adds to `stats` every amount that some spread within the budget can have; false when there is none.
function join(solved, state, item, allowCrit, stats) {
  const lists = Object.fromEntries(STAT_KEYS.map((k) => [k, ALL]));
  const pairs = [];
  for (const s of solved) {
    if (s.stats.length === 2) pairs.push(s);
    else {
      const k = s.stats[0] ?? 'hp'; // depends on no stat: right or wrong for all alike
      const grid = s.grid(state, item, allowCrit);
      lists[k] = lists[k].filter((sp) => grid[sp]);
      if (!lists[k].length) return false;
    }
  }
  const grids = pairs.map((p) => p.grid(state, item, allowCrit));
  let any = false;
  for (const hp of lists.hp) {
    const at = { ...lists };
    for (const [i, p] of pairs.entries()) {
      const k = p.stats[1];
      at[k] = at[k].filter((sp) => grids[i][hp * (SP_MAX + 1) + sp]);
    }
    const rest = STAT_KEYS.slice(1);
    if (rest.some((k) => !at[k].length)) continue;
    const least = hp + rest.reduce((a, k) => a + at[k][0], 0);
    if (least > SP_BUDGET) continue;
    any = true;
    stats.get('hp').add(hp);
    for (const k of rest) for (const sp of at[k]) if (least - at[k][0] + sp <= SP_BUDGET) stats.get(k).add(sp);
  }
  return any;
}

// One reading as a question about the stats it depends on (found by moving each stat from 0 to 32), or null when it
// hangs on more than HP and one other stat. The damage itself is worked out once per final stat value.
function solver(reading, items) {
  if (reading.listedOnly) return null;
  const depends = new Set();
  let hpMovesDamage = false;
  for (const { state } of items) {
    const base = reading.measure({ ...state, sp: EMPTY });
    if (!base) continue;
    for (const k of STAT_KEYS) {
      const top = reading.measure({ ...state, sp: { ...EMPTY, [k]: SP_MAX } });
      const moved = Object.keys(base).filter((x) => base[x] !== top[x]);
      if (moved.length) depends.add(k);
      if (k === 'hp' && moved.some((x) => x !== 'defenderHp')) hpMovesDamage = true;
    }
  }
  const stats = STAT_KEYS.filter((k) => depends.has(k));
  if (stats.length > 2 || (stats.length === 2 && stats[0] !== 'hp')) return null;
  const value = (state, k, sp) => calculateStat({ base: state.pokemon.baseStats[k], stat: k, sp, nature: state.nature });
  const measured = new Map(), judged = new Map(), states = new Map(), grids = new Map();
  return {
    stats, itemKind: reading.itemKind,
    // The answer for every amount of its stat (one stat: [sp]), or of HP and its other stat ([hp * 33 + sp]). Natures
    // that leave these stats alike have the same answers, so the search over all natures asks each only once.
    grid(candidate, item, allowCrit) {
      const id = `${allowCrit}|${item}|${stats.map((k) => `${value(candidate, k, 0)}-${value(candidate, k, SP_MAX)}`).join()}`;
      if (!grids.has(id)) {
        const n = SP_MAX + 1, [first = 'hp', second] = stats;
        const grid = new Uint8Array(second ? n * n : n);
        for (let a = 0; a < n; a++) {
          if (!second) grid[a] = Number(this.fits(candidate, item, { [first]: a }, allowCrit));
          else for (let b = 0; b < n; b++) grid[a * n + b] = Number(this.fits(candidate, item, { [first]: a, [second]: b }, allowCrit));
        }
        grids.set(id, grid);
      }
      return grids.get(id);
    },
    fits(candidate, item, sp, allowCrit) {
      // The set as it stood at the reading is the same for every split of the stat points: built once per item and nature.
      const of = `${item}|${candidate.nature}|${candidate.pokemon?.id ?? ''}`;
      if (!states.has(of)) states.set(of, reading.as ? reading.as(candidate) : candidate);
      const state = states.get(of);
      // A hit's size mostly does not change with the target's HP points, only what share of its HP that is.
      const swapHp = depends.has('hp') && !hpMovesDamage && !reading.hpMatters?.(state);
      const own = stats.filter((k) => !(k === 'hp' && swapHp));
      const id = `${allowCrit}|${item}|${own.map((k) => value(state, k, sp[k])).join('/')}`;
      if (!measured.has(id)) measured.set(id, reading.measure({ ...state, sp: { ...EMPTY, ...Object.fromEntries(own.map((k) => [k, sp[k]])) } }, { allowCrit }));
      const m = measured.get(id);
      if (!m) return true;
      if (!swapHp) return reading.judge(m, state);
      const hp = value(state, 'hp', sp.hp);
      let answers = judged.get(id);
      if (!answers) judged.set(id, answers = new Map());
      if (!answers.has(hp)) answers.set(hp, reading.judge({ ...m, defenderHp: hp }, state));
      return answers.get(hp);
    },
  };
}
