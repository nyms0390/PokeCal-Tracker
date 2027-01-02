// A reviewed game (review.mjs) as the Battle page's "Their sets" shows it: one card per opposing Pokémon. On a
// broadcast ("Sets") both players' Pokémon have one, see broadcastView.
//   reviewView(ctx, review, events) -> { missing, notes, cards: [{ species, form, forms, picked, state, fits, total, unsure, items, spreads, any, skipped, crit, readings, counted }] }
// missing: your Pokémon whose stat points a reading needed and nothing gave, to ask for (nobody watching a broadcast knows
// them, so there nothing is asked); notes: where your team does not match the game.
// events: the game's events with its match line first when it has one, as given to reviewLog.
//   form      the form to show it as: the one chosen, or the one the readings settled, else the name the log has
//   forms     the forms its name can stand for, to choose from ([] when there is nothing to choose); base: the name they
//             are chosen under; picked: the one chosen, null while the readings decide; formUnsure: nothing but the
//             readings says which form it is
//   state     'narrowed' | 'open' (every listed set fits) | 'none' (no listed set fits) | 'waiting' (every reading depends
//             on stat points of yours that are not known) | 'unread' (nothing was read that says anything)
//   usual     only on an 'unread' card: its items and spreads have their use on the ladder as share, not a chance worked
//             out; total counts its listed sets. Without it the ladder lists none, and the card has at most an item it showed
//   items     [{ name, share, seen }]; share: chance by ladder use among the listed sets that fit, and by what its
//             teammates hold (no two of a team have the same item)
//   spreads   [{ nature, sp, share }], likeliest first, the same way
//   any       [{ nature, share, stats: { hp: [low, high], ... } }] what every legal spread leaves possible, only when it
//             bounds some stat; null when no legal spread fits either; [] when nothing is bounded
//             (unsure readings limit nothing here)
//   skipped   counted readings the search could not use
//   changed   only in a game still being played (markChanged): the turn that just ended narrowed it, or showed its item
//   readings  those that rule out a listed set: { step, shownAs (a disguised Zoroark's: the Pokémon the game showed), turn, kind, text, unsure, aside, fits, total }; aside: an unsure one that
//             left no listed set, so it was not counted, or on a broadcast one no best explanation holds; disputed: on a
//             broadcast, one that disagrees with another reading; step: index in the game's
//             events without its match line, which is the Battle page's step
import { parseUsageSpread } from 'pokecal/src/data/usage-defaults.js';
import { normalizeId } from 'pokecal/src/identifiers.js';
import { SP_MAX } from '../spread-search.mjs';
import { megaStone, sheetSets } from '../review.mjs';
import { usageOf } from '../review-sets.mjs';
import { baseOf, disguisedName } from './replay-model.mjs';

const KIND = { hit: 'Damage', attack: 'Damage', defense: 'Damage', speed: 'Speed', item: 'Item' };

// Every Pokémon of a side (the opponent's, if not said) the game names, in the order it appears, with the item it showed. A Mega form shows its stone.
function opponents(ctx, events, side = 'opp') {
  const seen = new Map();
  const add = (species, item) => {
    if (!species) return;
    const key = baseOf(species);
    const known = seen.get(key) ?? { species: key, item: null };
    if (item) known.item = item;
    if (species !== key) known.stone ??= megaStone(ctx, species);
    seen.set(key, known);
  };
  for (const e of events) {
    if (e.type === 'turn') for (const slot of ['left', 'right']) add(e.active?.[side]?.[slot]?.species);
    if (e.side === side) add(e.type === 'switch' ? e.in : e.form ?? e.species, e.type === 'reveal' ? e.item : null);
  }
  const sheet = sheetSets(ctx, events.map((e) => e.type === 'match' && e[side === 'opp' ? 'oppSheet' : 'yourTeam']).find(Boolean));
  for (const o of seen.values()) o.item = o.stone ?? o.item ?? sheet.get(normalizeId(o.species))?.item ?? null;
  return seen;
}

// Shares of `sets` summed by one of their fields, likeliest first, as parts of 1.
function sharesBy(sets, field) {
  const total = sets.reduce((a, c) => a + c.share, 0);
  const sums = new Map();
  for (const c of sets) sums.set(c[field], (sums.get(c[field]) ?? 0) + c.share);
  return [...sums].map(([name, sum]) => ({ name, share: total ? sum / total : 0 })).sort((a, b) => b.share - a.share);
}

// What went in Speed order: a move, or what the reading names (said.seen).
const WENT = { mega: 'Mega Evolved', terrain: 'Healed by Grassy Terrain', leftovers: 'Healed by Leftovers', sand: 'Hurt by the sandstorm', burn: 'Hurt by its burn', poison: 'Hurt by poison' };
const went = (said) => WENT[said.seen] ?? 'Moved';

// A broadcast's reading, on the card of one of its two Pokémon (v).
function pairText({ kind, said }, v) {
  const other = (t) => t.species;
  if (kind === 'speed') return `${went(said)} ${said.first === v.unit ? `before ${other(said.second)}` : `after ${other(said.first)}`}${said.trickRoom ? ' in Trick Room' : ''}`;
  const crit = said.crit ? ' (critical hit)' : '';
  if (said.by === v.unit) return `${said.move} ${said.ko ? `knocked out ${other(said.to)} from ${said.from}%` : `did ${said.amount}% to ${other(said.to)}`}${crit}`;
  return said.ko ? `Knocked out from ${said.from}% by ${other(said.by)}’s ${said.move}${crit}` : `Took ${said.amount}% from ${other(said.by)}’s ${said.move}${crit}`;
}

function readingText({ kind, rule, said }) {
  if (kind === 'speed') return `${went(said)} ${said.before ? 'before' : 'after'} your ${said.other}${said.trickRoom ? ' in Trick Room' : ''}`;
  if (rule === 'choice') return `Used ${said.moves.join(' and ')} without leaving`;
  if (rule === 'vest') return `Used ${said.moves[0]}, a status move`;
  if (rule === 'lifeorb') return `Dealt damage with ${said.move} and lost no HP`;
  if (rule === 'sitrus') return `Left at ${said.left}% by ${said.move} and gained no HP`;
  if (rule === 'helmet') return `Took ${said.move} from your ${said.other}, a contact move that cost it no HP`;
  if (rule?.startsWith('lasts-')) return `Its ${{ weather: 'weather', terrain: 'terrain', screen: 'screen' }[said.what]} lasted ${said.turns} turns`;
  const from = kind === 'defense' ? ` from your ${said.other}` : '', to = kind === 'attack' ? ` your ${said.other}` : '';
  const crit = said.crit ? ' (critical hit)' : '';
  if (kind === 'attack') return said.ko ? `${said.move} knocked out${to}${crit}` : `${said.move} did ${said.amount} HP to${to}${crit}`;
  return said.ko ? `Knocked out by ${said.move}${from}${crit}` : `Took ${said.amount}% from ${said.move}${from.replace(' from', ' of')}${crit}`;
}

const bounded = ({ stats }) => Object.values(stats).some(([low, high]) => low > 0 || high < SP_MAX);

// A reading of a disguised Zoroark names the Pokémon the game showed: the newest line about it up to the reading says.
function shownAsAt(events, side, v, index) {
  const names = new Set([v.species, v.form, v.base].filter(Boolean));
  for (let k = Math.min(index, events.length - 1); k >= 0; k--) {
    const e = events[k];
    if (e.type === 'match') return null;
    if (e.type === 'turn') { const a = Object.values(e.active?.[side] ?? {}).find((x) => x && names.has(x.species)); if (a) return a.shownAs ?? null; continue; }
    if (e.side === side && (names.has(e.species) || names.has(e.in))) return e.type === 'reveal' || !names.has(disguisedName(e)) ? null : e.shownAs;
  }
  return null;
}
function card(v, shown, stepOf) {
  const counted = v.checks.filter((c) => !c.assumed);
  // What rules an ability out is in the written review; a card shows spreads and items.
  const readings = counted.filter((c) => c.kind !== 'ability').map((c) => {
    const known = c.fits.filter((f) => f.ok !== null);
    return { ...stepOf(c), shownAs: stepOf.shownAs?.(v, c) ?? null, turn: c.turn, kind: KIND[c.kind], text: v.unit && c.kind !== 'item' ? pairText(c, v) : readingText(c), unsure: Boolean(c.unsure), disputed: c.state === 'disputed', aside: c.state ? c.state !== 'used' : Boolean(v.setAside && c.unsure), fits: known.filter((f) => f.ok).length, total: known.length };
  }).filter((r) => r.fits < r.total || r.disputed);
  const state = v.exact ? 'known' : !counted.length ? 'waiting' : !v.fitting.length ? 'none' : v.fitting.length < v.total ? 'narrowed' : 'open';
  const natures = v.search?.natures ?? [];
  const any = !v.search ? [] : !natures.length ? null : natures.some(bounded) ? natures.map(({ name, share, stats }) => ({ nature: name, share, stats })) : [];
  // v.items: with what its team leaves it, one of each item.
  let items = v.items ? v.items.map((i) => ({ ...i, seen: false })) : itemsOf(v.fitting);
  // No listed set fits: the items some legal spread still allows, by nothing but their own ladder use.
  if (state === 'none') items = v.items ? items.filter((i) => v.search?.items.includes(i.name)) : itemsOf(v.candidates.filter((c) => v.search?.items.includes(c.item)));
  return {
    species: v.species, form: v.form ?? v.species, forms: v.choices ?? [], base: v.base ?? v.species, picked: v.picked ?? null, formUnsure: (v.choices ?? []).length > 1 && !v.picked && !v.named, state, fits: v.fitting.length, total: v.total, unsure: readings.some((r) => (r.unsure && !r.aside) || r.disputed) || Boolean(v.contested),
    items: shown ? [{ name: shown, share: 1, seen: true }] : items,
    spreads: spreadsOf(v.fitting),
    any, skipped: v.search?.skipped ?? 0, crit: Boolean(v.search?.crit), readings, counted: counted.length,
  };
}

// A broadcast (review.joint): { broadcast: true, games, sides: [{ side, name, cards }], notes }, the far side first, as on the field; name
// is the player's, null when it was not read. games: the numbers of the games read together, null for one alone; a
// reading then carries the `game` it was made in and the step there.
function broadcastView(ctx, review, events, numbers, names) {
  const starts = events.flatMap((e, i) => (e.type === 'match' ? [i + 1] : []));
  const stepOf = (c) => ({ game: numbers?.[c.game] ?? null, gameName: names?.[c.game] ?? null, step: c.at - (starts[c.game] ?? 0) });
  const rank = { narrowed: 0, open: 1, unread: 2, known: 3 };
  return {
    broadcast: true, games: numbers?.length > 1 ? numbers : null, gameNames: names, missing: [], notes: [],
    sides: ['opp', 'you'].map((side) => {
      const all = opponents(ctx, events, side);
      const mine = review.verdicts.filter((v) => v.side === side);
      const cards = mine.map((v) => card(v, all.get(v.species)?.item ?? null, stepOf));
      const done = new Set(mine.map((v) => baseOf(v.species)));
      for (const o of all.values()) if (!done.has(o.species)) cards.push(usual(ctx, review, side, o));
      return { side, name: review.match.players?.[side] ?? null, cards: cards.sort((a, b) => rank[a.state] - rank[b.state] || a.fits / a.total - b.fits / b.total) };
    }),
  };
}

const unread = (o) => ({ species: o.species, form: o.species, forms: [], base: o.species, picked: null, formUnsure: false, state: 'unread', fits: 0, total: 0, unsure: false, items: o.item ? [{ name: o.item, share: 1, seen: true }] : [], spreads: [], any: [], skipped: 0, crit: false, readings: [], counted: 0 });

const asSpread = ({ name, share }) => { const p = parseUsageSpread(name); return { nature: p.nature, sp: p.sp, share }; };
const spreadsOf = (sets) => sharesBy(sets, 'spread').map(asSpread);
const itemsOf = (sets) => sharesBy(sets, 'item').filter((i) => i.name !== 'none').map((i) => ({ ...i, seen: false }));

// Nothing was read that says anything of its set: the sets the review would start from, each item and spread with its
// use on the ladder as it is (the listed ones are not all of it, so the shares add up to less than 1). Not where the
// ladder lists none of its spreads, or where your team gives the one it is. A name that can be several forms has them
// weighed by how much each is played, as in the review.
function usual(ctx, review, side, o) {
  const card = unread(o), unit = review.setsOf(side, o.species);
  if (!unit || unit.exact) return card;
  const listed = unit.candidates.filter((c) => c.source === 'Smogon');
  if (!listed.length) return card;
  const played = unit.forms.reduce((n, f) => n + (f.champions?.usageCount || 1), 0);
  const use = (field, list) => {
    const sums = new Map(), names = new Set(listed.map((c) => `${c.form}|${c[field]}`));
    for (const f of unit.forms) for (const u of usageOf(ctx, f).usage?.[list] ?? []) {
      if (names.has(`${f.name}|${u.name}`)) sums.set(u.name, (sums.get(u.name) ?? 0) + (u.usagePercent / 100) * (f.champions?.usageCount || 1) / played);
    }
    return [...sums].map(([name, share]) => ({ name, share })).sort((x, y) => y.share - x.share);
  };
  const several = unit.choices.length > 1, taken = review.takenFrom(side, o.species);
  return {
    ...card, usual: true, total: new Set(unit.candidates.map((c) => c.set ?? c.id)).size,
    ...(several ? { form: sharesBy(unit.candidates, 'form')[0].name, forms: unit.choices, base: unit.base, picked: unit.picked, formUnsure: !unit.picked && unit.forms.length > 1 } : {}),
    items: o.item ? card.items : use('item', 'items').filter((i) => !taken.has(i.name)).map((i) => ({ ...i, seen: false })), spreads: use('spread', 'spreads').map(asSpread),
  };
}

// For a broadcast's games read together: numbers, each one's place in the log from 1, and names, its number as shown.
export function reviewView(ctx, review, events, { numbers = null, names = numbers } = {}) {
  if (review.joint) return broadcastView(ctx, review, events, numbers, names);
  const offset = events[0]?.type === 'match' ? 1 : 0;
  const all = opponents(ctx, events);
  const stepOf = Object.assign((c) => ({ step: c.at - offset }), { shownAs: (v, c) => shownAsAt(events, 'opp', v, c.at) });
  const cards = review.verdicts.map((v) => card(v, all.get(v.species)?.item ?? null, stepOf));
  const done = new Set(review.verdicts.map((v) => baseOf(v.species)));
  for (const o of all.values()) {
    if (!done.has(o.species)) cards.push(usual(ctx, review, 'opp', o));
  }
  const rank = { narrowed: 0, none: 0, open: 2, unread: 1, waiting: 1 };
  return {
    missing: review.verdicts.some((v) => v.checks.some((c) => c.assumed)) ? [...new Set(review.own.filter((o) => o.source !== 'paste').map((o) => baseOf(o.species)))] : [],
    notes: review.own.filter((o) => o.note).map((o) => `${o.species}: ${o.note}`),
    cards: cards.map((c, i) => [c, i]).sort(([a, i], [b, j]) => rank[a.state] - rank[b.state] || i - j).map(([c]) => c),
  };
}

// A view with the cards marked that say more than in `before`, the view a turn earlier: other sets, items or stat
// points left, or an item shown. A Pokémon that only came in, or whose shares alone moved, is not marked.
export function markChanged(view, before) {
  const cardsIn = (v) => v.sides?.flatMap((s) => s.cards.map((c) => [`${s.side}:${c.species}`, c])) ?? v.cards.map((c) => [`opp:${c.species}`, c]);
  const was = new Map(cardsIn(before));
  // By name: what is likeliest comes first in a card, and that order is chances.
  const limits = (c) => (c.state === 'narrowed' || c.state === 'none' || c.any?.length ? JSON.stringify([c.state, c.fits, c.total, c.items.map((i) => i.name).sort(), c.any?.map((n) => JSON.stringify([n.nature, n.stats])).sort()]) : null);
  const shown = (c) => c?.items.find((i) => i.seen)?.name;
  const mark = (side) => (c) => {
    const old = was.get(`${side}:${c.species}`), now = limits(c);
    return { ...c, changed: (now != null && now !== (old && limits(old))) || (shown(c) != null && shown(c) !== shown(old)) };
  };
  return view.sides ? { ...view, sides: view.sides.map((s) => ({ ...s, cards: s.cards.map(mark(s.side)) })) } : { ...view, cards: view.cards.map(mark('opp')) };
}
