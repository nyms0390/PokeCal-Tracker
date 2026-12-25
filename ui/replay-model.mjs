// Rebuilds a battle from a turn log (docs/design.md "Turn log format") so it can be replayed step by step.
// Pure functions with no Node or browser dependencies: the Replay page and the tests import the same file.
//
//   splitGames(events)  -> [{ match, events, first }]    one entry per `match` event; `first` is the line of
//                                                        the game's first event in the whole log
//   buildReplay(events) -> { match, steps, turns: [{ index, n }], result } for ONE game's events
//   gameSummary(replay) -> { result, turns, seen: { you: [{ species, fainted }], opp: […] } }
//
// A step is one turn-log event plus the state of the field after it:
//   { index, turn, turnIndex, event, focus, state }            turnIndex counts `turn` events (0 = before the first), so a
//                                                             turn number that repeats in one game stays two turns
//   state.active[side][slot] = { species, hp, hpUnread, status, fainted, mega, stages, item, ability } or null
//   state.bench[side]        = [{ species, fainted, hp, hpUnread }]   Pokémon seen on that side that are not on the field
//   focus = { actor: 'opp.right' | null, targets: ['you.left', …], move, effect, crit }   what to highlight
// The model holds no wording: ui/replay-text.mjs turns a step into words.
//
// What the log does not hold stays unknown instead of being guessed: an `hp` event whose `to` is null leaves
// the last known value in place and sets hpUnread until the next reading (usually the next choose screen).

const SIDES = ['you', 'opp'];
const SLOTS = ['left', 'right'];
const clone = (x) => JSON.parse(JSON.stringify(x));
const baseOf = (species) => String(species ?? '').replace(/-Mega(-[XYZ])?$/, '');

export function splitGames(events) {
  const games = [];
  events.forEach((e, i) => {
    if (e.type === 'match') games.push({ match: e, events: [], first: i + 1 });
    else if (games.length) games.at(-1).events.push(e);
    else games.push({ match: null, events: [e], first: i }); // a log with no match line: keep its events as one game
  });
  return games;
}

const REF = /^(you|opp)\.(left|right)$/;

// One record per Pokémon per side, keyed by base species, for the whole game. The field is two slots that
// point at records and the bench is every record that has been on the field and is not in a slot now, so a
// Pokémon cannot be shown twice and what is known about it (HP, unread flag, status, item, ability, Mega
// form) stays with it while it is off the field.
const newRecord = (species) => ({ species, hp: null, hpUnread: false, status: null, fainted: false, mega: /-Mega/.test(species), stages: {}, item: null, ability: null, seen: false });

export function buildReplay(events, match = null) {
  const fresh = !match?.partial; // in a game seen from its start, a Pokémon's first appearance is at full HP
  const roster = { you: new Map(), opp: new Map() }; // base species -> record
  const slots = { you: { left: null, right: null }, opp: { left: null, right: null } }; // -> base species
  let turn = 0, field = {};
  const steps = [];
  const turns = [{ index: 0, n: 0 }]; // one entry per `turn` event, plus the stretch before the first one
  let lastMove = null; // the move whose damage the following hp events belong to
  let result = null;

  const record = (side, species) => {
    const key = baseOf(species);
    if (!roster[side].has(key)) roster[side].set(key, newRecord(species));
    return roster[side].get(key);
  };
  const at = (side, slot) => (slots[side][slot] ? roster[side].get(slots[side][slot]) : null);
  const slotHolding = (side, species) => SLOTS.find((x) => slots[side][x] === baseOf(species)) ?? null;
  const vacate = (side, slot) => { const r = at(side, slot); if (r) r.stages = {}; slots[side][slot] = null; };
  // Puts a Pokémon in a slot. One already on the field moves there (keeping its stages); one coming from
  // off the field replaces whoever stood there.
  const place = (side, slot, species) => {
    const r = record(side, species);
    const from = slotHolding(side, species);
    if (from === slot) return r;
    if (slots[side][slot]) vacate(side, slot);
    if (from) slots[side][from] = null; else r.stages = {};
    slots[side][slot] = baseOf(species);
    r.seen = true;
    return r;
  };
  // HP is a percentage for the opponent, and for your side too on sources that show it that way.
  const inPct = (side) => side === 'opp' || SLOTS.some((x) => at(side, x)?.hp?.pct != null);
  // A Pokémon entering from off the field, as a switch (or an event the reader's switch was missed for) says.
  const enter = (side, slot, species, { firstAtFull = false } = {}) => {
    const known = roster[side].get(baseOf(species));
    const first = !known?.seen;
    const pct = inPct(side);
    const r = place(side, slot, species);
    if (first && firstAtFull && fresh && pct && r.hp == null) r.hp = { pct: 100 };
    // The model had it fainted, the log sends it out: the log wins, and its HP is unknown again.
    if (r.fainted) Object.assign(r, { fainted: false, hp: null, hpUnread: false, status: null });
    return r;
  };
  // The slot of the Pokémon an event is about. The log wins over the model: when the event names a slot that
  // holds another Pokémon (a switch the reader missed), the named Pokémon is put there. With no usable slot
  // and the Pokémon not on the field, the event changes nothing.
  const slotOf = (e) => {
    if (!SIDES.includes(e.side)) return null;
    const named = SLOTS.includes(e.slot) ? e.slot : null;
    if (!e.species) return named;
    if (named && slots[e.side][named] === baseOf(e.species)) return named;
    const found = slotHolding(e.side, e.species);
    if (found) return found;
    if (!named) return null;
    enter(e.side, named, e.species);
    return named;
  };
  // What a choose screen shows is read fresh: it replaces HP and status, and names who is on the field.
  const applyTurn = (e) => {
    for (const side of SIDES) {
      const shown = SLOTS.map((slot) => [slot, e.active?.[side]?.[slot]]).filter(([, m]) => m?.species);
      const staying = new Set(shown.map(([, m]) => baseOf(m.species)));
      for (const slot of SLOTS) if (slots[side][slot] && !staying.has(slots[side][slot])) vacate(side, slot);
      // Clear first, then place, so two Pokémon that swapped slots don't push each other off the field.
      const wasActive = new Set(SLOTS.map((x) => slots[side][x]).filter(Boolean));
      for (const slot of SLOTS) slots[side][slot] = null;
      for (const [slot, m] of shown) {
        const r = record(side, m.species);
        if (!wasActive.has(baseOf(m.species))) r.stages = {};
        // A choose screen names the base species with mega: true; keep the form the Mega Evolution gave.
        if (/-Mega/.test(m.species)) r.species = m.species;
        else if (!m.mega) r.species = m.species;
        Object.assign(r, { hp: m.hp ?? null, hpUnread: false, status: m.status ?? null, fainted: false, mega: !!m.mega || /-Mega/.test(r.species), seen: true });
        slots[side][slot] = baseOf(m.species);
      }
    }
  };
  const view = (r) => { const { seen, ...mon } = r; return clone(mon); };
  const snapshot = () => ({
    turn,
    field: clone(field),
    active: Object.fromEntries(SIDES.map((side) => [side, Object.fromEntries(SLOTS.map((slot) => [slot, at(side, slot) ? view(at(side, slot)) : null]))])),
    bench: Object.fromEntries(SIDES.map((side) => [side, [...roster[side].entries()]
      .filter(([key, r]) => r.seen && !SLOTS.some((x) => slots[side][x] === key))
      .map(([, r]) => ({ species: r.species, fainted: r.fainted, hp: clone(r.hp), hpUnread: r.hpUnread }))])),
  });

  // Events before the first choose screen (leads, Intimidate) need someone on the field. In a game seen from
  // its start that is the turn 1 line-up; a game that starts mid-recording shows only what its events name.
  const firstTurn = events.find((e) => e.type === 'turn');
  if (firstTurn && fresh) applyTurn(firstTurn);

  for (const e of events) {
    let focus = { actor: null, targets: [], move: null, effect: null, crit: false };
    const slot = ['move', 'hp', 'faint', 'mega', 'stat'].includes(e.type) ? slotOf(e) : null;
    const mon = slot ? at(e.side, slot) : null;
    const ref = slot ? `${e.side}.${slot}` : null;

    if (e.type === 'turn') {
      turn = e.n;
      field = e.field ?? {};
      turns.push({ index: turns.length, n: e.n });
      applyTurn(e);
      lastMove = null;
    } else if (e.type === 'move') {
      const targets = (Array.isArray(e.targets) ? e.targets : []).filter((t) => typeof t === 'string' && REF.test(t));
      lastMove = { actor: ref, move: e.move, targets };
      focus = { ...focus, actor: ref, targets, move: e.move };
    } else if (e.type === 'hp') {
      if (mon) {
        const set = (v) => (e.unit === 'pct' ? { pct: v } : { cur: v, max: mon.hp?.max ?? null });
        if (e.to != null) { mon.hp = set(e.to); mon.hpUnread = false; }
        else { if (e.from != null) mon.hp = set(e.from); mon.hpUnread = true; }
        if (e.status) mon.status = e.status;
      }
      const byMove = e.cause === 'move' && lastMove;
      focus = { actor: byMove ? lastMove.actor : null, targets: ref ? [ref] : [], move: byMove ? lastMove.move : null, effect: e.effect ?? null, crit: !!e.crit };
    } else if (e.type === 'faint') {
      if (mon) { mon.fainted = true; mon.hpUnread = false; mon.hp = mon.hp?.max != null ? { cur: 0, max: mon.hp.max } : mon.hp?.cur != null ? { cur: 0, max: null } : { pct: 0 }; }
      focus = { ...focus, targets: ref ? [ref] : [] };
    } else if (e.type === 'lead') {
      if (SIDES.includes(e.side) && SLOTS.includes(e.slot) && e.species) {
        if (!slotHolding(e.side, e.species)) enter(e.side, e.slot, e.species, { firstAtFull: true });
        focus = { ...focus, targets: [`${e.side}.${slotHolding(e.side, e.species)}`] };
      }
    } else if (e.type === 'switch') {
      lastMove = null; // what is hurt after a switch was not hit by the move before it
      if (SIDES.includes(e.side) && e.in) {
        const already = slotHolding(e.side, e.in);
        // Where it enters: where the leaving Pokémon stands, else the named slot, else an empty or fainted slot.
        const s = already ?? (e.out ? slotHolding(e.side, e.out) : null) ?? (SLOTS.includes(e.slot) ? e.slot : null)
          ?? SLOTS.find((x) => !slots[e.side][x]) ?? SLOTS.find((x) => at(e.side, x).fainted) ?? null;
        // Already on the field (the reader saw the same send-out twice): nothing to change.
        if (s && !already) enter(e.side, s, e.in, { firstAtFull: true });
        // Still standing in its slot as fainted and sent out again: it is back, with its HP not known.
        else if (already && at(e.side, already).fainted) Object.assign(at(e.side, already), { fainted: false, hp: null, hpUnread: false, status: null });
        if (s) focus = { ...focus, targets: [`${e.side}.${s}`] };
      }
    } else if (e.type === 'mega') {
      if (mon) { mon.species = e.form ?? mon.species; mon.mega = true; }
      focus = { ...focus, targets: ref ? [ref] : [] };
    } else if (e.type === 'reveal') {
      if (SIDES.includes(e.side) && e.species) {
        const r = record(e.side, e.species); // known about it even before it has been on the field
        if (e.item) r.item = e.item;
        if (e.ability) r.ability = e.ability;
        const s = slotHolding(e.side, e.species);
        if (s) focus = { ...focus, targets: [`${e.side}.${s}`] };
      }
    } else if (e.type === 'stat') {
      if (mon) for (const [k, v] of Object.entries(e.stages ?? {})) mon.stages[k] = Math.max(-6, Math.min(6, (mon.stages[k] ?? 0) + v));
      focus = { ...focus, targets: ref ? [ref] : [] };
    } else if (e.type === 'end') {
      result = { winner: e.winner ?? null, forfeit: !!e.forfeit, draw: !!e.draw };
    }
    const state = snapshot();
    steps.push({ index: steps.length, turn, turnIndex: turns.length - 1, event: e, focus, state });
  }
  // The stretch before the first choose screen only counts as a turn when something happened in it.
  const used = new Set(steps.map((s) => s.turnIndex));
  return { match, steps, turns: turns.filter((t) => used.has(t.index)), result };
}

// What a game came to, for the line above the field: its result, how many turns it took, and the Pokémon each side
// showed, in the order they first appeared, each as it stood at the end.
export function gameSummary(replay) {
  const order = { you: [], opp: [] }, last = { you: new Map(), opp: new Map() };
  for (const { state } of replay.steps) {
    for (const side of SIDES) {
      for (const m of [...SLOTS.map((slot) => state.active[side][slot]), ...state.bench[side]]) {
        if (!m) continue;
        const key = baseOf(m.species);
        if (!last[side].has(key)) order[side].push(key);
        last[side].set(key, { species: m.species, fainted: !!m.fainted });
      }
    }
  }
  return { result: replay.result, turns: Math.max(0, ...replay.turns.map((t) => t.n)), seen: Object.fromEntries(SIDES.map((side) => [side, order[side].map((key) => last[side].get(key))])) };
}

export { baseOf };
