// No two Pokémon of a team hold the same item. What each one's own readings say of its item is put together here: who
// can hold what when every item is there once, and how likely that is.
//   assignItems(units) -> [Map(item -> chance), one per unit; an item that no best way to share them out gives it is left out]
// units: [Map(item -> { cost, weight })]: cost, what the readings have against it (0: nothing); weight, how likely it is
// among those of the same cost. Only the ways with the least summed cost count, so where one Pokémon can do without an
// item and another cannot, the other has it. An item that is no item, or one only its holder is asked about, is given a
// key of its own (UNLISTED, 'none') and is never shared out.

export const NONE = 'none';
export const UNLISTED = '?'; // an item the ladder does not list for it
const MISS_ALL = 1e9; // what an unlisted item costs: more than any readings a listed one leaves unexplained
const MOST = 10;
const FREE = new Set([NONE, UNLISTED]);

// The better of two: [cost, weight]. Equal costs add up.
const join = (a, b) => (a[0] < b[0] ? a : b[0] < a[0] ? b : [a[0], a[1] + b[1]]);
const then = (a, b) => [a[0] + b[0], a[1] * b[1]];
const NO = [Infinity, 0];

export function assignItems(units) {
  // More than a team has: names were misread, and who is on the team is not known.
  if (units.length > MOST) return units.map((items) => { const top = Math.min(...[...items.values()].map((x) => x.cost)), best = [...items].filter(([, x]) => x.cost === top), sum = best.reduce((n, [, x]) => n + x.weight, 0) || 1; return new Map(best.map(([k, x]) => [k, x.weight / sum])); });
  const own = units.map((items) => {
    const all = new Map(items);
    if (!all.has(UNLISTED)) all.set(UNLISTED, { cost: MISS_ALL, weight: 1 });
    const sum = [...all.values()].reduce((n, x) => n + (Number.isFinite(x.cost) ? x.weight : 0), 0) || 1;
    return new Map([...all].filter(([, x]) => Number.isFinite(x.cost) && x.weight > 0).map(([k, x]) => [k, [x.cost, x.weight / sum]]));
  });
  // One step per item: nobody has it, or one unit does. Then one per unit for what is not shared out.
  const shared = [...new Set(own.flatMap((items) => [...items.keys()]))].filter((k) => !FREE.has(k));
  const steps = [
    ...shared.map((item) => ({ by: own.flatMap((items, u) => (items.has(item) ? [{ u, item, w: items.get(item) }] : [])) })),
    ...own.map((items, u) => ({ by: [...FREE].filter((k) => items.has(k)).map((item) => ({ u, item, w: items.get(item) })) })),
  ];
  // before[k][set]: the units of `set` have been given one of the first k steps; after[k][set]: one of the rest.
  const all = 2 ** units.length;
  const row = () => Array.from({ length: all }, () => NO);
  const walk = (list) => {
    const out = [row()];
    out[0][0] = [0, 1];
    for (const { by } of list) {
      const was = out.at(-1), now = [...was];
      for (const { u, w } of by) for (let set = 0; set < all; set++) if (!(set & (1 << u)) && was[set] !== NO) now[set | (1 << u)] = join(now[set | (1 << u)], then(was[set], w));
      out.push(now);
    }
    return out;
  };
  const before = walk(steps), after = walk([...steps].reverse()).reverse();
  const [best, total] = before.at(-1)[all - 1];
  return units.map((_, unit) => {
    const chance = new Map();
    steps.forEach(({ by }, k) => {
      for (const { u, item, w } of by) {
        if (u !== unit) continue;
        let sum = NO;
        for (let set = 0; set < all; set++) if (!(set & (1 << u))) sum = join(sum, then(then(before[k][set], w), after[k + 1][all - 1 - set - (1 << u)]));
        if (sum[0] === best && sum[1] > 0) chance.set(item, sum[1] / total);
      }
    });
    return chance;
  });
}

// What the others of its team surely hold, by what assignItems gave: for each unit Map(item -> the indexes of who holds
// it). Two of them that share two items between them hold both, though neither is sure alone.
export function takenItems(chances) {
  return chances.map((_, unit) => {
    const taken = new Map();
    for (const item of new Set(chances.flatMap((c) => [...c.keys()]))) {
      if (FREE.has(item)) continue;
      const by = chances.flatMap((c, u) => (u !== unit && c.has(item) ? [u] : []));
      if (by.reduce((n, u) => n + chances[u].get(item), 0) > 1 - 1e-9) taken.set(item, by);
    }
    return taken;
  });
}
