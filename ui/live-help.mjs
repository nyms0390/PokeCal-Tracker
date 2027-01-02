// The numbers the live help draws over the game's picture while you choose moves (ui/public/overlay.js), worked out in
// the review's process (ui/review-worker.mjs) for the newest choose screen of a game still being played.
//   liveHelp(ctx, review, events, { teamPaste, cards }) -> null where there is nothing to help with (a broadcast), or
//   { turn, missing, speed, items, yours, theirs }
// review: reviewLog of `events`, which end with that choose screen. cards: the cards of Their sets, for their items.
//   missing   your Pokémon on the field whose stat points nothing gave: they have no Speed here, no damage and no hits on them
//   speed     [{ side, slot, species, low, high }] who is faster, first to last (in Trick Room the slowest first), by
//             the likeliest Speed; moves with priority still go before
//   items     { left, right }: of each opponent, as its card lists them; [] once its item is gone or may be
//             another one
//   yours     { left, right }: { species, targets: [{ slot, species }], paste, moves: [{ name, status } | { name, off } | { name, hits }] }
//             moves in the team's order, which is the move menu's own when the game's team screen was read; paste: the
//             team was pasted, so the order may be another. off: 'first-turn', it fails after its first turn on the field.
//             hits: one for each target, null where PokéCal cannot work the move out
//   theirs    { targets: [{ slot, species }], hitters: [{ slot, species, hits: [hit with move, seen | null] }] } the
//             strongest hit on each of yours, of the moves it showed and those most of the ladder gives it
// A hit is { low, high, ko, left, unsure }: percent of the target's full HP over every set that still fits, the chance
// (by those sets' chances) that it knocks out, the HP the target has (null: never read, then ko
// is 0), and whether something about either is not known.
import { calculateDamage, survivalChance } from 'pokecal/src/engine/damage.js';
import { survivalEndureSource } from 'pokecal/src/data/strategy-tools.js';
import { finalSpeedInField } from 'pokecal/src/engine/speed.js';
import { normalizeId } from 'pokecal/src/identifiers.js';
import { battleOf } from '../review.mjs';
import { entryOf, isMega, parseTeamPaste, pasteBlocks, usageOf } from '../review-sets.mjs';
import { historyOptions, unknownTypes } from '../review-history.mjs';
import { baseOf } from './replay-model.mjs';

const SLOTS = ['left', 'right'];
const FIRST_TURN_ONLY = new Set(['fakeout', 'firstimpression', 'matblock']);
const MOST_HAVE = 50; // percent of the ladder: a move this common is counted before it was seen
const MOVES = 4;

// The moves most of the ladder gives a Pokémon, over the forms its sets are of, each weighed by how much it is played.
// Of a species that is only played with its Mega Stone the ladder lists the Mega.
function commonMoves(ctx, forms) {
  const listed = (entry) => usageOf(ctx, entry).usage?.moves ?? [], played = (entry) => entry.champions?.usageCount || 1;
  const of = forms.flatMap((f) => (listed(f).length ? [f] : ctx.pokemon.filter((x) => isMega(x) && x.baseSpecies === f.name && listed(x).length)));
  const total = of.reduce((n, f) => n + played(f), 0), use = new Map();
  for (const f of of) for (const u of listed(f)) use.set(u.name, (use.get(u.name) ?? 0) + (u.usagePercent * played(f)) / total);
  return [...use].filter(([, percent]) => percent >= MOST_HAVE).map(([name]) => name);
}

export function liveHelp(ctx, review, events, { teamPaste = '', cards = [] } = {}) {
  const now = events.at(-1);
  if (review.joint || now?.type !== 'turn') return null;
  const battle = battleOf(ctx, events, { teamPaste }).play(), board = battle.snapshot();
  const moveOf = (name) => ctx.moveLookup.get(normalizeId(name));
  const on = (side) => SLOTS.flatMap((slot) => {
    const species = battle.active.get(`${side}.${slot}`);
    return species && entryOf(ctx, species) ? [monOf(side, slot, species)] : [];
  });

  const mayHoldAnother = (id) => board.itemMoved.has(id) && !board.consumed.has(id);
  // One Pokémon on the field with each set it can have, as it stands there now.
  function monOf(side, slot, species) {
    const id = battle.ref(side, species), unit = review.setsOf(side, species);
    const verdict = side === 'opp' ? review.verdicts.find((v) => baseOf(v.species) === baseOf(unit.species)) : null;
    const fitting = side === 'opp' ? verdict?.fitting : unit.exact ? unit.candidates : [];
    // No listed set fits what was read: the listed ones are still the best there is to go by, but not sure.
    // Without the items its teammates hold.
    const gone = side === 'opp' && !fitting?.length ? review.takenFrom(side, species) : null, free = gone && unit.candidates.filter((c) => !gone.has(c.item));
    // An item it may only have on a spread nobody lists: its listed sets stand in, as likely as the item is.
    const others = (verdict?.unlistedItems ?? []).flatMap(({ name, share }) => {
      const mine = unit.candidates.filter((c) => c.item === name), sum = mine.reduce((n, c) => n + c.share, 0) || 1;
      return mine.map((c) => ({ ...c, share: share * c.share / sum }));
    });
    const from = fitting?.length || side === 'you' ? [...fitting, ...others] : free.length ? free : unit.candidates;
    const total = from.reduce((n, c) => n + c.share, 0) || 1, share = battle.hpShare.get(id);
    const read = now.active?.[side]?.[slot]?.hp;
    const hp = share == null ? {} : { currentHpFraction: Math.min(1, Math.max(share, 1) / 100) };
    return {
      side, slot, species, id, forms: unit.forms, left: share ?? null,
      unsure: (read?.pct == null && read?.cur == null) || (fitting != null && !fitting.length) || others.length > 0 || mayHoldAnother(id) || unknownTypes(board.past, id),
      sets: from.map((c) => ({ share: c.share / total, state: { ...battle.stateFor(board, side, species, c.state), ...hp } })),
    };
  }
  const you = on('you'), opp = on('opp'), mine = you.filter((m) => m.sets.length);

  // It stood there on the choose screen before and did not leave since.
  const stood = (m) => {
    const before = events.findLastIndex((e, i) => i < events.length - 1 && e.type === 'turn');
    return before >= 0 && events[before].n === now.n - 1
      && SLOTS.some((slot) => { const was = events[before].active?.[m.side]?.[slot]; return was && battle.ref(m.side, was.species) === m.id; })
      && !events.slice(before).some((e) => e.type === 'switch' && e.side === m.side && e.in && battle.ref(m.side, e.in) === m.id);
  };
  const fails = (m, move) => FIRST_TURN_ONLY.has(move.id) && stood(m);

  function hit(from, to, move) {
    // A move that hits more than one is weaker, as long as there is more than one to hit.
    const reach = [...you, ...opp].filter((m) => m.id !== from.id && (m.side !== from.side || move.target === 'allAdjacent')).length;
    const moveOptions = { ...(reach <= 1 ? { singleTarget: true } : {}), hitsReceived: battle.hitsReceived.get(from.id) ?? 0, ...historyOptions(board.past, move, from.id, to.id, battle.fallen(from.side)) };
    const field = battle.fieldFor(board, { ...from, moveEntry: move }, to);
    let low = Infinity, high = 0, ko = 0, mean = 0;
    for (const a of from.sets) for (const d of to.sets) {
      const r = calculateDamage({ attacker: a.state.pokemon, defender: d.state.pokemon, move, attackerState: a.state, defenderState: d.state, field, moveOptions });
      if (!r.supported) return null;
      const p = a.share * d.share, [least, most] = [r.minDamage, r.maxDamage].map((n) => (n / r.defenderHp) * 100);
      low = Math.min(low, least); high = Math.max(high, most); mean += (p * (least + most)) / 2;
      if (to.left != null && !survivalEndureSource(r)) ko += p * (1 - survivalChance(r));
    }
    return { low, high, ko: ko > 1 - 1e-9 ? 1 : ko, left: to.left, unsure: from.unsure || to.unsure, mean };
  }
  const shown = ({ mean, ...h }) => h;

  const speeds = [...mine, ...opp].map((m) => {
    const each = m.sets.map((s) => [finalSpeedInField(s.state, battle.fieldFor(board)), s.share]);
    return { side: m.side, slot: m.slot, species: m.species, low: Math.min(...each.map(([v]) => v)), high: Math.max(...each.map(([v]) => v)), likely: each.reduce((n, [v, p]) => n + v * p, 0) };
  });
  const order = now.field?.trickRoom ? -1 : 1;
  speeds.sort((a, b) => order * (b.likely - a.likely));

  // The paste wins over what the game's team screen showed, as in the review.
  const pasted = parseTeamPaste(ctx, teamPaste), read = parseTeamPaste(ctx, pasteBlocks(events.find((e) => e.type === 'match')?.yourTeam).filter((b) => /^SPs:/m.test(b)).join('\n\n'));
  const teamSet = (species) => {
    const entry = entryOf(ctx, species), of = (sets) => sets.get(entry.id) ?? sets.get(entryOf(ctx, entry.baseSpecies)?.id);
    const text = of(pasted) ?? of(read) ?? '';
    return { paste: Boolean(of(pasted)), moves: [...text.matchAll(/^\s*-\s*(.+?)\s*$/gm)].map((m) => m[1]).slice(0, MOVES) };
  };
  const yours = Object.fromEntries(mine.map((m) => {
    const { paste, moves } = teamSet(m.species);
    return [m.slot, { species: m.species, paste, targets: opp.map(({ slot, species }) => ({ slot, species })), moves: moves.map((name) => {
      const move = moveOf(name);
      if (!move) return { name, hits: opp.map(() => null) };
      if (move.category === 'Status') return { name: move.name, status: true };
      if (fails(m, move)) return { name: move.name, off: 'first-turn' };
      return { name: move.name, hits: opp.map((to) => { const h = hit(m, to, move); return h && shown(h); }) };
    }) }];
  }));

  const hitters = !mine.length ? [] : opp.map((m) => {
    const seen = new Set(events.flatMap((e) => (e.type === 'move' && e.side === 'opp' && battle.ref('opp', e.species) === m.id ? [moveOf(e.move)?.name] : [])).filter(Boolean));
    const common = seen.size >= MOVES ? [] : commonMoves(ctx, m.forms);
    const moves = [...new Set([...seen, ...common])].map(moveOf).filter((move) => move && move.category !== 'Status' && !fails(m, move));
    return { slot: m.slot, species: m.species, hits: mine.map((to) => {
      const best = moves.map((move) => ({ move: move.name, seen: seen.has(move.name), h: hit(m, to, move) })).filter((x) => x.h).sort((a, b) => b.h.ko - a.h.ko || b.h.mean - a.h.mean)[0];
      return best ? { move: best.move, seen: best.seen, ...shown(best.h) } : null;
    }) };
  });

  return {
    turn: now.n,
    missing: you.filter((m) => !m.sets.length).map((m) => m.species),
    speed: speeds.map(({ likely, ...s }) => s),
    items: Object.fromEntries(opp.map((m) => [m.slot, board.consumed.has(m.id) || mayHoldAnother(m.id) ? [] : cards.find((c) => c.species === baseOf(m.species))?.items ?? []])),
    yours,
    theirs: { targets: mine.map(({ slot, species }) => ({ slot, species })), hitters },
  };
}
