// What the readings of a battle say of a set: one hit against any set (hitReading), and the verdict over all the
// readings of one Pokémon, or of both sides of a broadcast together. Nothing here follows the battle itself.
import { survivalEndureSource } from 'pokecal/src/data/strategy-tools.js';
import { calculateDamage } from 'pokecal/src/engine/damage.js';
import { CRIT, jointListed, jointSearch } from './joint-sets.mjs';
import { MAX_SPREADS, spreadLabel, usageOf } from './review-sets.mjs';
import { fmtRange } from './review-text.mjs';
import { searchSpreads } from './spread-search.mjs';
import { assignItems, NONE, takenItems, UNLISTED } from './team-items.mjs';

export const isRule = (check) => check.kind === 'item' || check.kind === 'ability';
// An item and an ability together, as one thing a set has that no stat points change.
const variantOf = (c) => (c.ability ? `${c.item}|${c.ability}` : c.item);
export const POWER_BY_SPEED = new Set(['electroball', 'gyroball']); // in steps, or up to a limit
const MAX_PAIRED = 8; // readings of one Pokémon among which two wrong ones are still looked for

// One hit read from the log, to be tested against any set of the opposing Pokémon. sides(state): both sides of the
// hit with that set in it; as(state): the set in the form it had then; sturdy: the ability, for a target that may have it. fit(state): whether it explains the reading; measure and judge: the same in two halves.
export function hitReading({ sashKnown, as, sides, move, f, moveOptions, observed, ko, unit, from, holder, crit: wasCrit, sturdy = null, cache = null, keyOf = null }) {
  const calc = (state, critical, ability = null) => {
    const { attacker, defender: target } = sides(state);
    const defender = ability ? { ...target, ability } : target;
    const id = cache && `${critical}|${keyOf(attacker, defender)}`;
    if (cache?.has(id)) return cache.get(id);
    const r = calculateDamage({ attacker: attacker.pokemon, defender: defender.pokemon, move, attackerState: attacker, defenderState: defender, field: f, critical, moveOptions });
    cache?.set(id, r);
    return r;
  };
  // Focus Sash or Sturdy at full HP: the hit leaves 1 HP (shown as 1%) whatever it would have done, and never KOs.
  const endures = (r) => {
    const source = survivalEndureSource(r);
    return source !== '' && (source !== 'Focus Sash' || sashKnown);
  };
  const left1 = !ko && from - observed <= 1;
  const roll = (r, state, critical) => ({
    min: r.minDamage, max: r.maxDamage, endures: Number(endures(r)),
    // Sturdy would explain this 1%, if it has it. A KO is no reason against a set: it may have another ability.
    may: Number(left1 && sturdy !== null && survivalEndureSource(calc(state, critical, sturdy)) === 'Sturdy'),
  });
  const range = ({ min, max }, hp) => (unit === 'hp' ? [min, max] : [min / hp * 100, max / hp * 100]);
  const inRange = ([lo, hi]) => (ko ? hi >= from - (unit === 'pct' ? 1 : 0) : lo - (unit === 'pct' ? 1.5 : 0) <= observed && observed <= hi + (unit === 'pct' ? 1.5 : 0));
  const explains = (r, hp) => {
    if (r.endures && ko) return false;
    if ((r.endures || r.may) && left1) return true;
    return inRange(range(r, hp));
  };
  // How often a hit that explains the reading comes out as it did: the share of the damage rolls that do. A hit that
  // was endured is as likely as it is to be that large, which is not worked out: 1.
  const chance = (r, m, hp) => {
    if ((m.endures || m.may) && left1) return 1;
    const rolls = Array.isArray(r.rolls) && r.rolls.length ? r.rolls : null;
    return rolls ? rolls.filter((d) => inRange(range({ min: d, max: d }, hp))).length / rolls.length || 1 / rolls.length : 1;
  };
  return {
    listedOnly: POWER_BY_SPEED.has(move.id),
    as,
    fit(state) {
      const first = calc(state, Boolean(wasCrit));
      if (!first.supported) return { ok: null, reason: first.reason ?? 'unsupported' };
      const normal = roll(first, state, Boolean(wasCrit));
      if (explains(normal, first.defenderHp)) return { ok: true, range: range(normal, first.defenderHp), p: chance(first, normal, first.defenderHp) };
      if (!wasCrit) {
        const second = calc(state, true);
        const crit = second.supported ? roll(second, state, true) : null;
        if (crit && explains(crit, second.defenderHp)) return { ok: true, crit: true, range: range(crit, second.defenderHp), p: CRIT * chance(second, crit, second.defenderHp) };
      }
      return { ok: false, range: range(normal, first.defenderHp), low: ko ? !normal.endures : observed > range(normal, first.defenderHp)[1] };
    },
    measure(state, { allowCrit = false } = {}) {
      const first = calc(state, Boolean(wasCrit));
      if (!first.supported) return null;
      const out = { ...roll(first, state, Boolean(wasCrit)), defenderHp: unit === 'pct' ? first.defenderHp : 0 };
      const second = allowCrit && !wasCrit ? calc(state, true) : null;
      if (second?.supported) for (const [k, v] of Object.entries(roll(second, state, true))) out[`crit${k}`] = v;
      return out;
    },
    judge: (m) => explains(m, m.defenderHp) || ('critmin' in m && explains({ min: m.critmin, max: m.critmax, endures: m.critendures, may: m.critmay }, m.defenderHp)),
    // For a target set that is not known (joint-sets.mjs): how large the hit is, and whether one between two sizes explains it.
    size: (m) => m.max / (unit === 'pct' ? m.defenderHp : 1),
    between: (low, high) => ['', 'crit'].some((k) => {
      if (!(`${k}min` in low) || !(`${k}min` in high)) return false;
      const [a, b] = [low, high].map((m) => range({ min: m[`${k}min`], max: m[`${k}max`] }, m.defenderHp));
      if (ko && low[`${k}endures`] && high[`${k}endures`]) return false;
      return inRange([Math.min(a[0], b[0]), Math.max(a[1], b[1])]);
    }),
    // Whether a hit is endured depends on whether it would have knocked the target out.
    hpMatters: (state) => unit === 'pct' && (sturdy !== null || state.item?.id === 'focussash' || state.ability?.id === 'sturdy'),
  };
}

// The verdicts of one review. units: the Pokémon whose sets are worked out; readings: check -> how to test it against
// any stat points; links: a broadcast's readings, each a question about two sets. held(side): the items that side's
// Pokémon were shown to hold, [{ base, species, item }].
export function verdictsOf({ ctx, units, readings, links, held = () => [] }) {
  function summarizeFits(t, fits) {
    // Of the sets no ability rule has taken away so far.
    const rules = t.checks.filter((c) => c.kind === 'ability');
    const stands = new Set(t.candidates.filter((c, i) => rules.every((r) => r.fits[i].ok)).map((c) => c.id));
    const known = fits.filter((f) => f.ok !== null && stands.has(f.id));
    if (!known.length) return 'not calculable';
    const all = t.candidates.reduce((a, c) => a + (stands.has(c.id) ? c.share : 0), 0) || 1;
    const share = known.filter((f) => f.ok).reduce((a, f) => a + (t.candidates.find((c) => c.id === f.id)?.share ?? 0), 0) / all;
    const top = t.candidates.find((c) => stands.has(c.id));
    const topFit = fits.find((f) => f.id === top.id);
    const topText = topFit?.ok === null ? '' : `; the most used set (${spreadLabel(top.spread)} @ ${top.item}) ${topFit.ok ? (topFit.crit ? 'fits only with a crit' : 'fits') : 'does not fit'}${topFit.range ? ` (${topFit.crit ? 'crit ' : ''}${fmtRange(topFit.range, topFit)})` : ''}`;
    return `${Math.round(share * 100)}% of listed sets fit${topText}`;
  }

  // The natures it can have, by ladder use: the sheet's, when there is one.
  function naturesOf(t, form = t.form) {
    return t.nature ? [{ name: t.nature, weight: 100 }] : (usageOf(ctx, form).usage?.natures ?? []).map((n) => ({ name: n.name, weight: n.usagePercent }));
  }

  // Every legal spread, not only the listed ones, against the readings that count: which stat points are possible.
  // A limit is only as good as its reading, so unsure ones set none, and neither do those in `without`.
  // forms: the forms to try, likeliest first; the answer is that of the first one some legal spread fits (`form`).
  // taken: the items its team leaves it without.
  function searchAll(t, without = new Set(), forms = t.forms, taken = new Set()) {
    const counted = t.checks.filter((c) => !c.assumed && !c.unsure && !without.has(c));
    const tests = counted.map((c) => readings.get(c)).filter(Boolean);
    let first = null;
    for (const form of forms) {
      const mine = t.candidates.filter((c) => c.form === form.name);
      // Each item with each ability the sets have (where the ability is open) is one thing to solve the readings for.
      const items = new Map();
      for (const c of mine) if (!items.has(variantOf(c))) items.set(variantOf(c), { name: variantOf(c), state: c.state, item: c.item, ability: c.ability });
      // An item or an ability one rule takes away for every spread (two different moves with a Choice item) is out here too.
      const ruledOut = new Set(counted.filter(isRule).flatMap((c) => t.candidates.filter((x, i) => !c.fits[i].ok).map(variantOf)).concat(t.candidates.filter((c) => taken.has(c.item)).map(variantOf)));
      // Items alone, with one of them left: nothing to solve. With none left it holds an item nobody lists, and what
      // that does to a hit or to its Speed is not known: nothing can be said of its stat points.
      if (![...items.keys()].some((name) => !ruledOut.has(name)) || !tests.length) return null;
      const found = { ...searchSpreads({ items: [...items.values()].filter((i) => !ruledOut.has(i.name)), natures: naturesOf(t, form), fixed: Boolean(t.nature), readings: tests }), form: form.name };
      if (t.open) found.items = [...new Set(found.items.map((name) => items.get(name).item))];
      if (found.natures.length) return found;
      first ??= found;
    }
    return first;
  }

  // No legal spread explains every sure reading: the fewest of them to leave out so that one does. One reading whose
  // absence alone mends it is the odd one out; when leaving out either of several does, nothing says which is wrong.
  // What a Pokémon's own play says of its item is no reading that can be misread this way, and is never left out.
  // Answers { odd: Set of checks, state: 'aside' | 'disputed', search } or null when no one or two of them do it.
  function oddOnesOut(t, taken) {
    const sure = t.checks.filter((c) => !c.assumed && !c.unsure && readings.has(c));
    const mends = (...left) => { const found = searchAll(t, new Set(left), t.forms, taken); return !found || found.natures.length > 0; };
    let sets = sure.filter((c) => mends(c)).map((c) => [c]);
    if (!sets.length && sure.length <= MAX_PAIRED) for (const [i, a] of sure.entries()) for (const b of sure.slice(i + 1)) if (mends(a, b)) sets.push([a, b]);
    if (!sets.length) return null;
    const odd = new Set(sets.flat());
    return { odd, state: sets.length === 1 ? 'aside' : 'disputed', search: searchAll(t, odd, t.forms, taken) };
  }

  // One opposing Pokémon whose readings stand by themselves (your sets are known). In this order:
  // 1. A listed set that explains every sure reading: the listed sets are weighed (below).
  // 2. None does, but a legal spread explains them: its set is not a listed one (`unlisted`), and the readings are
  //    believed. Only readings the search could work with count here: one it cannot use (Gyro Ball) proves nothing.
  // 3. No legal spread does either: a reading is wrong, or something happened that the log does not have. The fewest
  //    readings whose absence mends it are named (oddOnesOut) and left out. When that finds none (three wrong ones, or
  //    two among many), the listed sets are weighed all the same, so that what they miss is named.
  // Weighing: the sets that miss the fewest sure readings fit, and among those the ones that miss the fewest unsure
  // ones, so an unsure reading never rules against a sure one. A reading none of the sets that fit explains is set
  // aside, one only some explain is disputed. chance: ladder use times how often each reading comes out as it did.
  // team: what its team leaves it (soloVerdicts): { chance: Map(item -> chance), taken: Map(item -> who holds it),
  // rest: the chance that it has an item only a spread nobody lists goes with }. The sets' shares then add up to 1 - rest.
  function soloVerdict(t, team = null) {
    const taken = new Set(team?.taken.keys());
    const counted = t.checks.filter((c) => !c.assumed);
    const misses = (c, i) => c.fits[i]?.ok === false;
    const least = (checks) => Math.min(...t.candidates.map((c, i) => (taken.has(c.item) ? Infinity : checks.filter((x) => misses(x, i)).length)));
    const state = new Map(counted.map((c) => [c, 'used']));
    let search = searchAll(t, new Set(), t.forms, taken);
    const contradicts = () => Boolean(search && !search.natures.length);
    if (contradicts()) {
      const found = oddOnesOut(t, taken);
      if (found) { search = found.search; for (const c of found.odd) state.set(c, found.state); }
    }
    // The sure readings that stand, and of those the ones a legal spread was shown to explain (or an item rule, which
    // no spread changes).
    const sureLeft = () => counted.filter((c) => !c.unsure && state.get(c) === 'used');
    const shown = () => sureLeft().filter((c) => !readings.has(c) || (search && !search.unused.includes(readings.get(c))));
    const unlisted = !contradicts() && least(shown()) > 0;
    const left = () => counted.filter((c) => state.get(c) === 'used');
    const missed = (i, checks) => checks.filter((c) => misses(c, i)).length;
    let fits = t.candidates.map(() => false);
    // What its own play says of its item rules a set out whatever else is read: such a rule is never weighed.
    const rules = counted.filter(isRule);
    const allowed = t.candidates.map((c, i) => !taken.has(c.item) && !rules.some((x) => misses(x, i)));
    const options = team ? null : optionsOf(t, { weighed: left(), shown: shown(), allowed, missed, search });
    if (!unlisted && allowed.some(Boolean)) {
      const costs = t.candidates.map((_, i) => allowed[i] ? [missed(i, left().filter((c) => !c.unsure)), missed(i, left().filter((c) => c.unsure))] : [Infinity, Infinity]);
      const fewestOf = (list) => { const fewest = Math.min(...list.map((c) => c[0])); return [fewest, Math.min(...list.filter((c) => c[0] === fewest).map((c) => c[1]))]; };
      const best = fewestOf(costs);
      // Where the team settles nothing between two items, the sets of each that miss the fewest stay, also when one
      // item misses more than the other: a teammate may be the one that holds the better one.
      const bestWith = team && new Map([...team.chance.keys()].map((item) => [item, fewestOf(costs.filter((_, i) => t.candidates[i].item === item))]));
      fits = costs.map((c, i) => { const [a, b] = (bestWith ? bestWith.get(t.candidates[i].item) : best) ?? []; return allowed[i] && c[0] === a && c[1] === b; });
      if (!fits.some(Boolean)) fits = costs.map((c) => c[0] === best[0] && c[1] === best[1]);
      // What the best explanations leave unexplained.
      if (best[0] + best[1] > 0 || fits.some((ok, i) => ok && costs[i][0] + costs[i][1] > 0)) for (const c of left().filter((x) => !isRule(x))) {
        const held = t.candidates.filter((_, i) => fits[i] && !misses(c, i)).length;
        if (!held) state.set(c, 'aside'); else if (held < fits.filter(Boolean).length) state.set(c, 'disputed');
      }
      // A sure reading set aside here limits no stat either.
      const aside = new Set(counted.filter((c) => !c.unsure && state.get(c) !== 'used'));
      if (best[0] > 0 && aside.size) search = searchAll(t, aside, t.forms, taken);
    }
    const used = left();
    const weigh = (c, i) => c.weight * used.reduce((p, check) => p * (misses(check, i) ? 1 : check.fits[i]?.p ?? 1), 1);
    const scored = t.candidates.map((c, i) => ({ ...c, prior: c.share, weight: weigh(c, i), misses: missed(i, counted), crits: used.filter((check) => check.fits[i]?.crit).length }));
    // The likeliest first by its own readings, and each item as likely as the whole team leaves it.
    const byItem = new Map();
    for (const [i, c] of scored.entries()) if (fits[i]) byItem.set(c.item, (byItem.get(c.item) ?? 0) + c.weight);
    const own = [...byItem.values()].reduce((a, b) => a + b, 0) || 1;
    const chanceOf = new Map([...byItem].map(([item, weight]) => [item, team?.chance.get(item) ?? weight / own]));
    const total = [...chanceOf.values()].reduce((a, b) => a + b, team?.rest ?? 0) || 1;
    for (const [i, c] of scored.entries()) c.share = fits[i] ? c.weight / byItem.get(c.item) * chanceOf.get(c.item) / total : 0;
    const fitting = scored.filter((c, i) => fits[i]).sort((a, b) => b.share - a.share);
    // The search goes by the form the listed sets point to.
    const forms = formsBy(t, fitting);
    if (search?.natures.length && forms.length && search.form !== forms[0].name) {
      const again = searchAll(t, new Set(counted.filter((c) => !c.unsure && state.get(c) !== 'used')), [...new Set([t.forms.find((f) => f.name === forms[0].name), ...t.forms])], taken);
      if (again?.natures.length) search = again;
    }
    const checks = t.checks.map((c) => (state.has(c) ? Object.assign(c, { state: state.get(c) }) : c));
    const more = { options };
    if (t.open) return { ...bySet(t, { scored, fits, checks, search, forms, unlisted }), ...more };
    return {
      ...more, abilities: null,
      species: t.species, form: formName(t, forms, search), forms, base: t.base, choices: t.choices, picked: t.picked, named: t.forms.length === 1, unlisted, listedShare: listedShare(t), setAside: checks.some((c) => c.state && c.state !== 'used'), sheet: t.sheet, search, candidates: t.candidates, checks, total: scored.length, fitting,
      share: scored.reduce((n, c, i) => n + (fits[i] ? c.prior : 0), 0),
      best: [...scored].sort((a, b) => a.misses - b.misses || b.weight - a.weight).slice(0, 5), ruledOut: scored.filter((c, i) => !fits[i]).sort((a, b) => b.prior - a.prior).slice(0, 3),
    };
  }

  // What its readings have against each item it can hold, for assignItems: Map(item -> { cost, weight, listed }).
  // A listed set costs the readings it misses, a sure one far more than an unsure one. In between: no listed set with
  // the item explains the sure readings, but a legal spread does (listed: false), in the order soloVerdict goes by.
  const SURE = 1e6, NOT_LISTED = 1e3;
  function optionsOf(t, { weighed, shown, allowed, missed, search }) {
    const out = new Map();
    const sure = weighed.filter((c) => !c.unsure), unsure = weighed.filter((c) => c.unsure);
    for (const [i, c] of t.candidates.entries()) {
      if (!allowed[i]) continue;
      const cost = missed(i, sure) * SURE + missed(i, unsure), weight = c.weight * weighed.reduce((p, x) => p * (x.fits[i]?.ok === false ? 1 : x.fits[i]?.p ?? 1), 1), was = out.get(c.item);
      if (!was || cost < was.cost) out.set(c.item, { cost, weight, listed: true }); else if (cost === was.cost) was.weight += weight;
    }
    if (!search?.natures.length) return out;
    // As likely as the ladder plays the item on a spread nobody lists; how often its hits roll what was read is not
    // worked out, so that counts as it does for its listed sets.
    const top = Math.min(...[...out.values()].map((x) => x.cost));
    const of = (list, f) => list.reduce((n, c) => n + f(c), 0);
    const level = of([...out.values()].filter((x) => x.cost === top), (x) => x.weight) / (of(t.candidates.filter((c) => out.get(c.item)?.cost === top), (c) => c.weight) || 1);
    const rare = Math.max(1 - (listedShare(t) ?? 0), 0.01);
    for (const [item, option] of out) {
      if (!search.items.includes(item) || t.candidates.some((c, i) => c.item === item && allowed[i] && !missed(i, shown))) continue;
      if (option.cost > NOT_LISTED) out.set(item, { cost: NOT_LISTED, weight: of(t.candidates.filter((c) => c.item === item), (c) => c.weight) * rare * level, listed: false });
    }
    return out;
  }

  // The verdicts of a side whose readings each stand by themselves. Each Pokémon is judged alone first. Then their items
  // are shared out, one of each (team-items.mjs), and the ones that changes are judged again with what is left.
  function soloVerdicts(list) {
    const alone = list.map((t) => soloVerdict(t));
    const open = list.flatMap((t, k) => (t.itemKnown ? [] : [k]));
    const known = open.map((k) => heldBy(list[k]));
    const options = open.map((k, n) => new Map([...alone[k].options].filter(([item]) => !known[n].has(item))));
    const chances = assignItems(options), taken = takenItems(chances);
    return list.map((t, k) => {
      const n = open.indexOf(k), { options: own, ...verdict } = alone[k];
      if (n < 0) return verdict;
      const gone = new Map([...taken[n]].map(([item, by]) => [item, by.map((u) => list[open[u]].species)]));
      for (const [item, species] of known[n]) gone.set(item, [species]);
      const top = Math.min(...[...own.values()].map((x) => x.cost)), best = [...own].filter(([, x]) => x.cost === top), sum = best.reduce((a, [, x]) => a + x.weight, 0) || 1;
      const same = best.length === chances[n].size && best.every(([item, x]) => Math.abs((chances[n].get(item) ?? -1) - x.weight / sum) < 1e-9);
      const says = teamSays(chances[n], gone, best.map(([item]) => item));
      if (same && !t.candidates.some((c) => gone.has(c.item)) && best.every(([, x]) => x.listed)) return { ...verdict, ...says };
      const chance = new Map([...chances[n]].filter(([item]) => own.get(item)?.listed)), rest = 1 - [...chance.values()].reduce((a, b) => a + b, 0);
      const { options: _, ...again } = soloVerdict(t, { chance, taken: gone, rest: rest > 1e-9 ? rest : 0 });
      // Beside listed sets: the items only a spread nobody lists goes with.
      return { ...again, ...says, unlistedItems: again.fitting.length ? says.items.filter((i) => !chance.has(i.name)) : [] };
    });
  }

  // The items shown by others of its side: Map(item -> who holds it).
  const heldBy = (t) => new Map(held(t.side).filter((h) => h.base !== t.base).map((h) => [h.item, h.species]));
  // items: each item with its chance, by all its team's readings. team: what it would have been given by itself, but a
  // teammate holds: [{ item, by: [species] }].
  const teamSays = (chance, taken, alone) => ({
    items: [...chance].filter(([item]) => item !== UNLISTED && item !== NONE).map(([name, share]) => ({ name, share })).sort((a, b) => b.share - a.share),
    team: alone.filter((item) => taken.has(item)).map((item) => ({ item, by: taken.get(item) })),
  });

  // The verdict of a Pokémon whose sets were tested with each ability it can have. A listed set stays what it is on
  // the page, a spread with an item: it fits when it does with some ability, and its chance is the sum over them.
  // abilities: [{ name, share }] the chance of each ability it can have, 0 for one that is ruled out; share is null
  // where no listed set fits and the ability is not ruled out.
  function bySet(t, { scored, fits, checks, search, forms, unlisted }) {
    const sets = new Map();
    for (const [i, c] of scored.entries()) { if (!sets.has(c.set)) sets.set(c.set, []); sets.get(c.set).push(i); }
    const sum = (list, k) => list.reduce((n, i) => n + scored[i][k], 0);
    const merged = [...sets].map(([set, all]) => {
      const fit = all.filter((i) => fits[i]), of = fit.length ? fit : all;
      const top = [...of].sort((a, b) => scored[b].weight - scored[a].weight)[0];
      const { ability, set: _, ...rest } = scored[top];
      return {
        ...rest, id: set, fit: fit.length > 0, weight: sum(of, 'weight'), share: sum(fit, 'share'), prior: sum(all, 'prior'), misses: Math.min(...of.map((i) => scored[i].misses)), crits: Math.min(...of.map((i) => scored[i].crits)),
        abilities: fit.map((i) => ({ name: scored[i].ability, share: scored[i].share })).sort((a, b) => b.share - a.share),
      };
    });
    // A reading against a set: one that none of its abilities explains.
    const order = [...sets.values()];
    const pick = (list) => list.find((f) => f.ok && !f.crit) ?? list.find((f) => f.ok) ?? list.find((f) => f.ok === null) ?? list[0];
    // Only with an ability no rule has taken away; such a rule itself is against the sets it leaves without one.
    const rules = checks.filter((c) => c.kind === 'ability' && c.state !== 'aside');
    const stands = scored.map((_, i) => rules.every((r) => r.fits[i].ok));
    const fold = (c, all) => { const left = all.filter((i) => stands[i]); return pick((c.kind === 'ability' || !left.length ? all : left).map((i) => c.fits[i])); };
    const names = [...new Set(t.candidates.map((c) => c.ability))];
    const fitting = merged.filter((c) => c.fit).sort((a, b) => b.share - a.share);
    const gone = new Set(checks.filter((c) => c.kind === 'ability' && c.state !== 'aside').flatMap((c) => t.candidates.filter((x, i) => !c.fits[i].ok).map((x) => x.ability)));
    // out: a rule forbids it, which is proof. An ability whose sets miss a reading has no chance left among the listed
    // sets, but a spread or an item nobody lists may still explain it: that is not out.
    const all = scored.reduce((n, c, i) => n + (fits[i] ? c.share : 0), 0) || 1;
    const abilities = names.map((name) => {
      const out = gone.has(name);
      return { name, out, share: out ? 0 : fitting.length ? scored.reduce((n, c, i) => n + (fits[i] && c.ability === name ? c.share / all : 0), 0) : null };
    }).sort((a, b) => (b.share ?? 0) - (a.share ?? 0));
    return {
      species: t.species, form: formName(t, forms, search), forms, base: t.base, choices: t.choices, picked: t.picked, named: t.forms.length === 1, unlisted, listedShare: listedShare(t), setAside: checks.some((c) => c.state && c.state !== 'used'), sheet: t.sheet, search,
      candidates: merged.map(({ fit, abilities: _, ...c }) => ({ ...c, share: c.prior, weight: c.prior })).sort((a, b) => b.share - a.share),
      checks: checks.map((c) => ({ ...c, fits: order.map((all, k) => ({ ...fold(c, all), id: merged[k].id })) })),
      total: merged.length, fitting, abilities,
      share: scored.reduce((n, c, i) => n + (fits[i] ? c.prior : 0), 0),
      best: [...merged].sort((a, b) => a.misses - b.misses || b.weight - a.weight).slice(0, 5), ruledOut: merged.filter((c) => !c.fit).sort((a, b) => b.prior - a.prior).slice(0, 3),
    };
  }

  // How much of the ladder's use of this Pokémon the listed spreads are (0 to 1): the rest plays a spread nobody lists,
  // which only the search over every legal spread can find. Null where the ladder lists none.
  function listedShare(t) {
    if (t.exact) return null;
    const played = t.forms.reduce((n, f) => n + (f.champions?.usageCount || 1), 0);
    let sum = 0;
    for (const f of t.forms) {
      const spreads = (usageOf(ctx, f).usage?.spreads ?? []).slice(0, MAX_SPREADS);
      if (!spreads.length) return null;
      sum += Math.min(100, spreads.reduce((n, x) => n + x.usagePercent, 0)) / 100 * (f.champions?.usageCount || 1) / played;
    }
    return sum;
  }

  // The forms the fitting sets are of, with the chance of each: [{ name, share }], likeliest first.
  function formsBy(t, fitting) {
    const sums = new Map();
    for (const c of fitting) sums.set(c.form, (sums.get(c.form) ?? 0) + c.share);
    const total = [...sums.values()].reduce((a, b) => a + b, 0) || 1;
    return [...sums].map(([name, share]) => ({ name, share: share / total })).sort((a, b) => b.share - a.share);
  }
  // The name of its form, where what was seen settles it; otherwise the name the log has.
  function formName(t, forms, search) {
    if (t.forms.length === 1) return t.form.name;
    if (forms.length === 1) return forms[0].name;
    return !forms.length && search?.natures.length ? search.form : t.species;
  }

  // A broadcast's Pokémon, both sides worked out together. chance: of each set, by ladder use among the ways to
  // explain everything; a set fits when it is part of one.
  function jointVerdicts() {
    const all = [...units.values()].filter((t) => t.checks.length);
    const asUnit = (t) => ({
      candidates: t.candidates, exact: t.exact, fixed: Boolean(t.nature), natures: naturesOf(t),
      rules: t.checks.filter((c) => c.kind === 'item').map((c) => ({ ok: c.fits.map((f) => f.ok) })),
    });
    const given = all.map(asUnit);
    const asked = links.map((l) => ({ ...l, a: all.indexOf(l.a), b: all.indexOf(l.b) }));
    // One of each item on a side. What a teammate surely holds is taken from the others' sets and everything is worked
    // out again, until nothing more is. Where nothing says which of two has an item, both keep it, as likely as it is.
    const open = all.flatMap((t, x) => (t.itemKnown ? [] : [x]));
    const taken = all.map((t) => new Map(t.itemKnown ? [] : [...heldBy(t)].map(([item, species]) => [item, [species]])));
    let listedSets, chances;
    for (let pairs; ;) {
      for (const [x, u] of given.entries()) u.taken = new Set(taken[x].keys());
      listedSets = jointListed(given, asked, { pairs });
      pairs = listedSets.pairs;
      chances = new Map();
      let more = false;
      for (const side of ['you', 'opp']) {
        const mine = open.filter((x) => all[x].side === side);
        const shared = assignItems(mine.map((x) => itemOptions(all[x].candidates, listedSets.units[x], taken[x])));
        takenItems(shared).forEach((gone, n) => {
          const x = mine[n];
          chances.set(x, shared[n]);
          for (const [item, by] of gone) {
            if (taken[x].has(item) || !all[x].candidates.some((c) => c.item === item)) continue;
            taken[x].set(item, by.map((u) => all[mine[u]].species));
            more = true;
          }
        });
      }
      if (!more) break;
    }
    for (const [x, chance] of chances) shareOut(all[x].candidates, listedSets.units[x], chance);
    for (const [x, u] of given.entries()) if (taken[x].size) u.rules.push({ ok: u.candidates.map((c) => !taken[x].has(c.item)) });
    // An unsure reading limits no stat, and neither does one the listed sets set aside or dispute. The ranges can't tell
    // by themselves that two readings go against each other: solved one side at a time, some range is mostly left.
    const sure = asked.filter((l) => !l.unsure);
    const holds = (boxesNow) => boxesNow.every((box) => box.natures.length);
    let possible = asked.filter((l, k) => !l.unsure && !['aside', 'disputed'].includes(listedSets.links[k]));
    // A Pokémon whose form the log does not tell is searched in the form its listed sets point to.
    const pointed = all.map((t, x) => (t.forms.length < 2 ? null : formsBy(t, t.candidates.map((c, i) => ({ ...c, share: listedSets.units[x].chance[i] })).filter((c, i) => listedSets.units[x].fits[i]))[0]?.name ?? t.form.name));
    const searched = given.map((u, x) => {
      if (!pointed[x]) return u;
      const keep = u.candidates.map((c) => c.form === pointed[x]);
      return { ...u, candidates: u.candidates.filter((c, i) => keep[i]), natures: naturesOf(all[x], all[x].forms.find((f) => f.name === pointed[x])), rules: u.rules.map((r) => ({ ok: r.ok.filter((ok, i) => keep[i]) })) };
    });
    let boxes = jointSearch(searched, possible);
    // What is left goes with a listed set, but maybe not with the item rules, which the ranges take as certain.
    while (!holds(boxes)) {
      const [was, none] = [possible.length, boxes.map((box) => !box.natures.length)];
      possible = possible.filter((l) => !none[l.a] && !none[l.b]);
      if (possible.length === was) break;
      boxes = jointSearch(searched, possible);
    }
    boxes = boxes.map((box, x) => ({ ...box, skipped: box.skipped + sure.filter((l) => (l.a === x || l.b === x) && !possible.includes(l)).length }));
    links.forEach((l, k) => {
      l.check.state = listedSets.links[k];
      l.check.possible = l.unsure || possible.includes(asked[k]);
    });
    return all.map((t, x) => {
      const { fits, chance, contested = false } = listedSets.units[x];
      const scored = t.candidates.map((c, i) => ({ ...c, share: chance[i], misses: fits[i] ? 0 : 1, crits: 0 }));
      const fitting = scored.filter((c, i) => fits[i]).sort((a, b) => b.share - a.share);
      const checks = t.checks.map((c) => {
        if (c.kind === 'item') return c;
        const k = links.findIndex((l) => l.check === c), l = asked[k], n = given[l.a].candidates.length;
        // This Pokémon's sets that go with some set of the other one that is still possible.
        const goes = (i) => listedSets.units[l.a === x ? l.b : l.a].fits.some((ok, j) => ok && listedSets.pairs[k][l.a === x ? i + n * j : j + n * i]);
        return { ...c, assumed: false, fits: t.candidates.map((cand, i) => ({ id: cand.id, ok: goes(i) })) };
      });
      const forms = formsBy(t, fitting);
      const says = chances.has(x) ? teamSays(chances.get(x), taken[x], [...taken[x].keys()].filter((item) => t.candidates.some((c) => c.item === item))) : {};
      return { ...says, contested, unit: t, side: t.side, species: t.species, form: formName(t, forms, { ...boxes[x], form: pointed[x] }), forms, base: t.base, choices: t.choices, picked: t.picked, named: t.forms.length === 1, listedShare: listedShare(t), exact: t.exact, sheet: t.sheet, search: checks.length ? boxes[x] : null, candidates: t.candidates, checks, total: scored.length, fitting, share: fitting.length / scored.length, setAside: checks.some((c) => c.state === 'aside'), best: scored.slice(0, 5), ruledOut: scored.filter((c) => c.misses).slice(0, 3) };
    });
  }
  // What a broadcast's readings have against each item of one Pokémon, for assignItems: of its sets with the item, the
  // least that has to stay unexplained if it has one of them, beyond the best explanation of everything.
  function itemOptions(candidates, { cost, weight }, taken) {
    const out = new Map(), top = Math.min(...cost);
    for (const [i, c] of candidates.entries()) {
      if (taken.has(c.item)) continue;
      const was = out.get(c.item), x = { cost: cost[i] - top, weight: weight[i] };
      if (!was || x.cost < was.cost) out.set(c.item, x); else if (x.cost === was.cost) was.weight += x.weight;
    }
    return out;
  }
  // One Pokémon's listed sets with each item as likely as the team leaves it. contested: one of its items leaves more
  // unexplained than another, and a teammate has as good a claim to that other one.
  function shareOut(candidates, unit, chance) {
    const { cost, weight } = unit, left = new Map();
    for (const item of chance.keys()) {
      const mine = candidates.flatMap((c, i) => (c.item === item ? [i] : [])), least = Math.min(...mine.map((i) => cost[i]));
      const best = mine.filter((i) => cost[i] === least);
      if (best.length) left.set(item, { best, least, sum: best.reduce((n, i) => n + weight[i], 0) || 1 });
    }
    const total = [...left.keys()].reduce((n, item) => n + chance.get(item), 0) || 1;
    unit.fits = candidates.map(() => false);
    unit.chance = candidates.map(() => 0);
    for (const [item, { best, sum }] of left) for (const i of best) { unit.fits[i] = true; unit.chance[i] = chance.get(item) / total * weight[i] / sum; }
    unit.contested = new Set([...left.values()].map((x) => x.least)).size > 1;
  }
  return { summarizeFits, soloVerdicts, jointVerdicts };
}
