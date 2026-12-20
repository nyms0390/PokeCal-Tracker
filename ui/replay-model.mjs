// Rebuilds a battle from a turn log (docs/design.md "Turn log format") so it can be replayed step by step.
// Pure functions with no Node or browser dependencies: the Replay page and the tests import the same file.
//
//   splitGames(events)  -> [{ match, events }]           one entry per `match` event
//   buildReplay(events) -> { match, steps, turns: [{ index, n }], result } for ONE game's events
//
// A step is one turn-log event plus the state of the field after it:
//   { index, turn, turnIndex, event, text, focus, state }      turnIndex counts `turn` events (0 = before the first), so a
//                                                             turn number that repeats in one game stays two turns
//   state.active[side][slot] = { species, hp, hpUnread, status, fainted, mega, stages, item, ability } or null
//   state.bench[side]        = [{ species, fainted }]   Pokémon seen on that side that are not on the field
//   focus = { actor: 'opp.right' | null, targets: ['you.left', …], move, effect, crit }   what to highlight
//
// What the log does not hold stays unknown instead of being guessed: an `hp` event whose `to` is null leaves
// the last known value in place and sets hpUnread until the next reading (usually the next choose screen).

const SIDES = ['you', 'opp'];
const SLOTS = ['left', 'right'];
const clone = (x) => JSON.parse(JSON.stringify(x));
const baseOf = (species) => String(species ?? '').replace(/-Mega(-[XY])?$/, '');
const sameMon = (a, b) => !!a && !!b && baseOf(a) === baseOf(b);

export function splitGames(events) {
  const games = [];
  for (const e of events) {
    if (e.type === 'match') games.push({ match: e, events: [] });
    else if (games.length) games.at(-1).events.push(e);
    else games.push({ match: null, events: [e] }); // a log with no match line: keep its events as one game
  }
  return games;
}

const emptyState = () => ({
  turn: 0,
  field: {},
  active: { you: { left: null, right: null }, opp: { left: null, right: null } },
  bench: { you: [], opp: [] },
});

const newMon = (species, extra = {}) => ({ species, hp: null, hpUnread: false, status: null, fainted: false, mega: /-Mega/.test(species), stages: {}, item: null, ability: null, ...extra });
const REF = /^(you|opp)\.(left|right)$/;

const hpText = (hp) => (hp == null ? '—' : hp.pct != null ? `${hp.pct}%` : hp.max != null ? `${hp.cur} / ${hp.max}` : `${hp.cur}`);
const owner = (e) => (e.side === 'opp' ? 'Opposing ' : '');
const STAT_LABEL = { atk: 'Atk', def: 'Def', spa: 'Sp. Atk', spd: 'Sp. Def', spe: 'Speed', accuracy: 'accuracy', evasion: 'evasion' };
const STATUS_NAME = { slp: 'sleep', brn: 'burn', par: 'paralysis', frz: 'freeze', psn: 'poison', tox: 'bad poison' };
const CAUSE = { weather: 'weather', terrain: 'terrain', item: 'item', ability: 'ability', status: 'status', hazard: 'hazard', recoil: 'recoil', heal: 'healing', confusion: 'confusion', 'leech-seed': 'Leech Seed', bound: 'binding', curse: 'curse' };

function describe(e, state) {
  const name = (ref) => { const [side, slot] = ref.split('.'); return state.active[side]?.[slot]?.species ?? ref; };
  switch (e.type) {
    case 'turn': return `Turn ${e.n}`;
    case 'move': return `${owner(e)}${e.species} used ${e.move}${e.targets?.length ? ` → ${e.targets.map(name).join(', ')}` : ''}`;
    case 'hp': {
      const unit = e.unit === 'pct' ? '%' : '';
      const val = (v) => (v == null ? 'not read' : `${v}${unit}`);
      const named = e.cause === 'status' ? STATUS_NAME[e.status] : typeof e[e.cause] === 'string' ? e[e.cause] : null;
      const why = e.cause && e.cause !== 'move' ? ` (${named ?? CAUSE[e.cause] ?? e.cause})` : '';
      const fx = e.effect === 'super' ? ', super effective' : e.effect === 'resisted' ? ', resisted' : e.effect === 'immune' ? ', no effect' : '';
      const change = e.from == null && e.to == null ? 'HP changed, not read' : `${val(e.from)} → ${val(e.to)}`;
      return `${owner(e)}${e.species} ${change}${why}${fx}${e.crit ? ', critical hit' : ''}`;
    }
    case 'faint': return `${owner(e)}${e.species} fainted`;
    case 'switch': return `${owner(e)}${e.out ? `${e.out} → ` : 'sent out '}${e.in}`;
    case 'mega': return `${owner(e)}${e.species} Mega Evolved into ${e.form}`;
    case 'reveal': return `${owner(e)}${e.species}: ${e.item ?? e.ability} revealed`;
    case 'stat': return `${owner(e)}${e.species} ${Object.entries(e.stages ?? {}).map(([k, v]) => `${STAT_LABEL[k] ?? k} ${v > 0 ? '+' : ''}${v}`).join(', ')}`;
    case 'end': return e.draw ? 'Draw' : e.winner === 'you' ? 'You won' : e.winner === 'opp' ? 'You lost' : e.forfeit ? 'A side forfeited' : 'Game over';
    default: return e.type;
  }
}

export function buildReplay(events, match = null) {
  const state = emptyState();
  const fresh = !match?.partial; // in a game seen from its start, a Pokémon's first appearance is at full HP
  // What is known about each Pokémon while it is off the field, 'side|BaseSpecies' -> { hp, status, item, ability, form }.
  const memory = {};
  const steps = [];
  const turns = [{ index: 0, n: 0 }]; // one entry per `turn` event, plus the stretch before the first one
  let lastMove = null; // the move whose damage the following hp events belong to
  let result = null;

  const keyOf = (side, species) => `${side}|${baseOf(species)}`;
  const recall = (side, species) => memory[keyOf(side, species)] ?? {};
  const remember = (side, mon) => {
    if (!mon) return;
    const m = (memory[keyOf(side, mon.species)] ??= {});
    Object.assign(m, { hp: mon.hp, status: mon.status, fainted: mon.fainted, seen: true }, mon.mega ? { form: mon.species } : {});
  };
  const leave = (side, mon) => {
    if (!mon) return;
    remember(side, mon);
    const list = state.bench[side];
    const entry = list.find((b) => sameMon(b.species, mon.species));
    if (entry) Object.assign(entry, { species: mon.species, fainted: mon.fainted, hp: mon.hp });
    else list.push({ species: mon.species, fainted: mon.fainted, hp: mon.hp });
  };
  // Puts `species` in a slot, benching whoever the model had there.
  const enter = (side, slot, species, { firstAtFull = false } = {}) => {
    const before = state.active[side][slot];
    if (before && !sameMon(before.species, species)) leave(side, before);
    const known = recall(side, species);
    state.bench[side] = state.bench[side].filter((b) => !sameMon(b.species, species));
    // HP is a percentage for the opponent, and for your side too on sources that show it that way.
    const inPct = side === 'opp' || SLOTS.some((x) => state.active[side][x]?.hp?.pct != null);
    const hp = known.hp ?? (!known.seen && firstAtFull && fresh && inPct ? { pct: 100 } : null);
    const mon = newMon(species, { hp, status: known.status ?? null, item: known.item ?? null, ability: known.ability ?? null });
    state.active[side][slot] = mon;
    remember(side, mon);
    return mon;
  };
  // The slot of the Pokémon an event is about. The log wins over the model: when the event names a slot that
  // holds another Pokémon (a switch the reader missed), that Pokémon is put there. With no usable slot and
  // the Pokémon not on the field, the event changes nothing.
  const slotOf = (e, species = e.species) => {
    if (!SIDES.includes(e.side)) return null;
    const here = state.active[e.side];
    if (!species) return SLOTS.includes(e.slot) ? e.slot : null;
    const named = SLOTS.includes(e.slot) ? e.slot : null;
    if (named && sameMon(here[named]?.species, species)) return named;
    const found = SLOTS.find((x) => sameMon(here[x]?.species, species));
    if (found) return found;
    if (!named) return null;
    enter(e.side, named, species);
    return named;
  };

  // Events before the first choose screen (leads, Intimidate) need someone on the field. In a game seen from
  // its start that is the turn 1 line-up; a game that starts mid-recording shows only what its events name.
  const firstTurn = events.find((e) => e.type === 'turn');
  const fromTurn = (side, slot, m, before) => {
    if (!m?.species) return null;
    const same = sameMon(before?.species, m.species) ? before : null;
    const known = recall(side, m.species);
    // A choose screen names the base species with mega: true; keep the form the Mega Evolution gave.
    const species = m.mega && !/-Mega/.test(m.species) ? (same?.mega ? same.species : known.form ?? m.species) : m.species;
    return newMon(species, { hp: m.hp ?? null, status: m.status ?? null, mega: !!m.mega || /-Mega/.test(species), stages: same?.stages ?? {}, item: known.item ?? null, ability: known.ability ?? null });
  };
  if (firstTurn && fresh) for (const side of SIDES) for (const slot of SLOTS) state.active[side][slot] = fromTurn(side, slot, firstTurn.active?.[side]?.[slot], null);

  for (const e of events) {
    let focus = { actor: null, targets: [], move: null, effect: null, crit: false };
    const slot = ['move', 'hp', 'faint', 'mega', 'stat'].includes(e.type) ? slotOf(e) : null;
    const mon = slot ? state.active[e.side][slot] : null;
    const ref = slot ? `${e.side}.${slot}` : null;

    if (e.type === 'turn') {
      state.turn = e.n;
      state.field = e.field ?? {};
      turns.push({ index: turns.length, n: e.n });
      for (const side of SIDES) for (const s of SLOTS) {
        const before = state.active[side][s];
        const now = fromTurn(side, s, e.active?.[side]?.[s], before);
        if (before && !sameMon(before.species, now?.species)) leave(side, before);
        if (now) state.bench[side] = state.bench[side].filter((b) => !sameMon(b.species, now.species));
        state.active[side][s] = now;
        remember(side, now);
      }
      lastMove = null;
    } else if (e.type === 'move') {
      const targets = (e.targets ?? []).filter((t) => REF.test(t));
      lastMove = { actor: ref, move: e.move, targets };
      focus = { ...focus, actor: ref, targets, move: e.move };
    } else if (e.type === 'hp') {
      if (mon) {
        const set = (v) => (e.unit === 'pct' ? { pct: v } : { cur: v, max: mon.hp?.max ?? null });
        if (e.to != null) { mon.hp = set(e.to); mon.hpUnread = false; }
        else { if (e.from != null) mon.hp = set(e.from); mon.hpUnread = true; }
        if (e.status) mon.status = e.status;
        remember(e.side, mon);
      }
      const byMove = e.cause === 'move' && lastMove;
      focus = { actor: byMove ? lastMove.actor : null, targets: ref ? [ref] : [], move: byMove ? lastMove.move : null, effect: e.effect ?? null, crit: !!e.crit };
    } else if (e.type === 'faint') {
      if (mon) { mon.fainted = true; mon.hpUnread = false; mon.hp = mon.hp?.max != null ? { cur: 0, max: mon.hp.max } : mon.hp?.cur != null ? { cur: 0, max: null } : { pct: 0 }; remember(e.side, mon); }
      focus = { ...focus, targets: ref ? [ref] : [] };
    } else if (e.type === 'switch') {
      if (SIDES.includes(e.side) && e.in) {
        const here = state.active[e.side];
        // Where it enters: where the leaving Pokémon stands, else the named slot, else an empty or fainted slot.
        const s = SLOTS.find((x) => e.out && sameMon(here[x]?.species, e.out)) ?? (SLOTS.includes(e.slot) ? e.slot : null)
          ?? SLOTS.find((x) => !here[x]) ?? SLOTS.find((x) => here[x].fainted) ?? null;
        if (s) { enter(e.side, s, e.in, { firstAtFull: true }); focus = { ...focus, targets: [`${e.side}.${s}`] }; }
      }
    } else if (e.type === 'mega') {
      if (mon) { mon.species = e.form ?? mon.species; mon.mega = true; remember(e.side, mon); }
      focus = { ...focus, targets: ref ? [ref] : [] };
    } else if (e.type === 'reveal') {
      if (SIDES.includes(e.side) && e.species) {
        const m = (memory[keyOf(e.side, e.species)] ??= {});
        if (e.item) m.item = e.item;
        if (e.ability) m.ability = e.ability;
        const s = SLOTS.find((x) => sameMon(state.active[e.side][x]?.species, e.species));
        if (s) { Object.assign(state.active[e.side][s], { item: m.item ?? null, ability: m.ability ?? null }); focus = { ...focus, targets: [`${e.side}.${s}`] }; }
      }
    } else if (e.type === 'stat') {
      if (mon) for (const [k, v] of Object.entries(e.stages ?? {})) mon.stages[k] = Math.max(-6, Math.min(6, (mon.stages[k] ?? 0) + v));
      focus = { ...focus, targets: ref ? [ref] : [] };
    } else if (e.type === 'end') {
      result = { winner: e.winner ?? null, forfeit: !!e.forfeit, draw: !!e.draw };
    }
    steps.push({ index: steps.length, turn: state.turn, turnIndex: turns.length - 1, event: e, text: describe(e, state), focus, state: clone(state) });
  }
  // The stretch before the first choose screen only counts as a turn when something happened in it.
  const used = new Set(steps.map((s) => s.turnIndex));
  return { match, steps, turns: turns.filter((t) => used.has(t.index)), result };
}

export { hpText, baseOf };
