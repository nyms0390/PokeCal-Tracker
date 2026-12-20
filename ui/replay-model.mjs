// Rebuilds a battle from a turn log (docs/design.md "Turn log format") so it can be replayed step by step.
// Pure functions with no Node or browser dependencies: the Replay page and the tests import the same file.
//
//   splitGames(events)  -> [{ match, events }]           one entry per `match` event
//   buildReplay(events) -> { match, steps, turns, result } for ONE game's events
//
// A step is one turn-log event plus the state of the field after it:
//   { index, turn, event, text, focus, state }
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

function monFromTurn(side, m, previous, known) {
  if (!m?.species) return null;
  const kept = sameMon(previous?.species, m.species) ? previous : null;
  return {
    species: m.species,
    hp: m.hp ?? null,
    hpUnread: false,
    status: m.status ?? null,
    fainted: false,
    mega: !!m.mega || /-Mega/.test(m.species),
    stages: kept?.stages ?? {},
    ...revealed(known, side, m.species),
  };
}

const revealed = (known, side, species) => ({ item: null, ability: null, ...(known[`${side}|${baseOf(species)}`] ?? {}) });

// The slot an event is about: the named slot when it holds that species (or names no species), else the
// slot on that side holding the species, else the named slot.
function locate(state, e, species = e.species) {
  const side = e.side;
  if (!SIDES.includes(side)) return null;
  const here = state.active[side];
  if (SLOTS.includes(e.slot) && (!species || !here[e.slot] || sameMon(here[e.slot].species, species))) return e.slot;
  const found = SLOTS.find((s) => sameMon(here[s]?.species, species));
  return found ?? (SLOTS.includes(e.slot) ? e.slot : null);
}

function toBench(state, side, mon) {
  if (!mon) return;
  const list = state.bench[side];
  const entry = list.find((b) => sameMon(b.species, mon.species));
  if (entry) Object.assign(entry, { species: mon.species, fainted: mon.fainted, hp: mon.hp });
  else list.push({ species: mon.species, fainted: mon.fainted, hp: mon.hp });
}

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
  const known = {}; // 'side|BaseSpecies' -> { item, ability }
  const fresh = !match?.partial; // in a game seen from its start, a Pokémon's first appearance is at full HP
  const lastHp = {}; // 'side|BaseSpecies' -> hp, to restore it when the Pokémon comes back
  const steps = [];
  let lastMove = null; // the move whose damage the following hp events belong to
  let result = null;

  // Events before the first choose screen (leads, Intimidate) need someone on the field: seed it from turn 1.
  const firstTurn = events.find((e) => e.type === 'turn');
  if (firstTurn) for (const side of SIDES) for (const slot of SLOTS) state.active[side][slot] = monFromTurn(side, firstTurn.active?.[side]?.[slot], null, known);

  const remember = (side, mon) => { if (mon?.hp) lastHp[`${side}|${baseOf(mon.species)}`] = mon.hp; };

  for (const e of events) {
    let focus = { actor: null, targets: [], move: null, effect: null, crit: false };
    const slot = locate(state, e);
    const mon = slot ? state.active[e.side][slot] : null;
    const ref = slot ? `${e.side}.${slot}` : null;

    if (e.type === 'turn') {
      state.turn = e.n;
      state.field = e.field ?? {};
      for (const side of SIDES) for (const s of SLOTS) {
        const before = state.active[side][s];
        const now = monFromTurn(side, e.active?.[side]?.[s], before, known);
        if (before && !sameMon(before.species, now?.species)) toBench(state, side, before);
        if (now) state.bench[side] = state.bench[side].filter((b) => !sameMon(b.species, now.species));
        state.active[side][s] = now;
        remember(side, now);
      }
      lastMove = null;
    } else if (e.type === 'move') {
      lastMove = { actor: ref, move: e.move, targets: e.targets ?? [] };
      focus = { ...focus, actor: ref, targets: e.targets ?? [], move: e.move };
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
      const s = locate(state, e, e.out) ?? locate(state, e, e.in);
      if (s) {
        const out = state.active[e.side][s];
        if (out && !sameMon(out.species, e.in)) toBench(state, e.side, out);
        const key = `${e.side}|${baseOf(e.in)}`;
        const firstSeen = !(key in lastHp) && !state.bench[e.side].some((b) => sameMon(b.species, e.in));
        state.bench[e.side] = state.bench[e.side].filter((b) => !sameMon(b.species, e.in));
        // HP is a percentage for the opponent, and for your side too on sources that show it that way.
        const inPct = e.side === 'opp' || SLOTS.some((x) => state.active[e.side][x]?.hp?.pct != null);
        const hp = lastHp[key] ?? (firstSeen && fresh && inPct ? { pct: 100 } : null);
        state.active[e.side][s] = { species: e.in, hp, hpUnread: false, status: null, fainted: false, mega: false, stages: {}, ...revealed(known, e.side, e.in) };
        focus = { ...focus, targets: [`${e.side}.${s}`] };
      }
    } else if (e.type === 'mega') {
      if (mon) { mon.species = e.form ?? mon.species; mon.mega = true; }
      focus = { ...focus, targets: ref ? [ref] : [] };
    } else if (e.type === 'reveal') {
      const key = `${e.side}|${baseOf(e.species)}`;
      known[key] = { ...(known[key] ?? {}), ...(e.item ? { item: e.item } : {}), ...(e.ability ? { ability: e.ability } : {}) };
      for (const s of SLOTS) { const m = state.active[e.side]?.[s]; if (m && sameMon(m.species, e.species)) Object.assign(m, known[key]); }
      const s = SLOTS.find((x) => sameMon(state.active[e.side]?.[x]?.species, e.species));
      focus = { ...focus, targets: s ? [`${e.side}.${s}`] : [] };
    } else if (e.type === 'stat') {
      if (mon) for (const [k, v] of Object.entries(e.stages ?? {})) mon.stages[k] = Math.max(-6, Math.min(6, (mon.stages[k] ?? 0) + v));
      focus = { ...focus, targets: ref ? [ref] : [] };
    } else if (e.type === 'end') {
      result = { winner: e.winner ?? null, forfeit: !!e.forfeit, draw: !!e.draw };
    }
    steps.push({ index: steps.length, turn: state.turn, event: e, text: describe(e, state), focus, state: clone(state) });
  }
  const turns = [...new Set(steps.map((s) => s.turn))];
  return { match, steps, turns, result };
}

export { hpText, baseOf };
