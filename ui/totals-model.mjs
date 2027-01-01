// Totals: the numbers of one game by side (gameStats), and what the three Totals pages add up from them (allTotals,
// teamTotals). Records go by side, `you` and `opp`, never by a player's name, and a team is its six (games-model.mjs).
// Pure: no page and nothing of Node, so the app, the website and the tests share it.
//
// The rules, all in % of a Pokémon's own HP:
// - Damage is what an `hp` line lost where both its values were read; HP in points is turned into % by the maximum a
//   choose screen showed for that Pokémon, and left out where none did.
// - A hit (cause `move`), and HP lost that no message explained (cause `unknown`), is credited to a move of the same
//   turn: the latest damaging one that names the place among its targets, else the other side's latest damaging one.
//   Anything else (weather, status, recoil, an item) is taken and dealt by nobody.
// - A knock-out goes to the move credited with the fainted Pokémon's last HP loss of the turn; none when that loss
//   was no move's. A side's knock-outs are the other side's faints.
// - Luck is counted against the moves' own figures in PokéCal's catalog and nothing else (no ability, item, weather
//   or changed accuracy): a critical hit 1 in 24 a hit (1 in 8 and 1 in 2 for a raised ratio, always for a move that
//   always does); a miss by the move's accuracy, for each target of a move that hits both foes; a side effect by its
//   chance, where it is below 100% and the log can show it (a stat change, a status), for each Pokémon hit that had
//   not fainted and, for a status, had none.

// A Mega Evolution is the Pokémon it came from.
const plain = (species) => String(species ?? '').replace(/-Mega.*$/, '');
// One Pokémon under two names: a team sheet says Indeedee where the battle says Indeedee-F.
const same = (a, b) => a === b || a.startsWith(`${b}-`) || b.startsWith(`${a}-`);
const SIDES = ['you', 'opp'], SLOTS = ['left', 'right'];
export const BROUGHT = 4; // how many of its six a side brings to a doubles game
const CRIT_RATE = [1 / 24, 1 / 8, 1 / 2, 1]; // by how far a move's ratio is raised
const SPREAD = new Set(['allAdjacentFoes', 'allAdjacent']);
const round = (n) => Math.round(n * 10) / 10;

// A catalog's list of moves as the lookup gameStats takes: name -> the move.
export function moveFacts(list) {
  const byName = new Map(list.map((m) => [m.name, m]));
  return (name) => byName.get(name);
}

// A move's side effects that are a matter of luck and that the log can show: { chance, self, boosts | status }.
// `status` is a list, or 'any' for an effect the catalog does not name (one of several statuses). A flinch and
// confusion leave no line in the log, so they are no chance here.
function chancesOf(data) {
  return (data?.secondaries ?? (data?.secondary ? [data.secondary] : [])).flatMap((s) => {
    if (typeof s.chance !== 'number' || s.chance >= 100) return [];
    if (s.boosts) return [{ chance: s.chance / 100, self: false, boosts: s.boosts }];
    if (s.self?.boosts) return [{ chance: s.chance / 100, self: true, boosts: s.self.boosts }];
    if (s.status) return [{ chance: s.chance / 100, self: false, status: [s.status] }];
    return s.volatileStatus || s.self ? [] : [{ chance: s.chance / 100, self: false, status: 'any' }];
  });
}

const newLuck = () => ({ crits: { n: 0, of: 0, expected: 0 }, missed: { n: 0, of: 0, expected: 0 }, effects: { n: 0, of: 0, expected: 0 } });
function addLuck(to, from) {
  for (const kind of Object.keys(to)) for (const k of ['n', 'of', 'expected']) to[kind][k] += from[kind][k];
  return to;
}

// One game's events (without its `match` line, as splitGames gives them) as numbers by side:
// { turns, sides: { you, opp } }, a side being { kos, fainted, left, dealt, taken, luck, pokemon }, its luck
// { crits, missed, effects } each { n, of, expected }, and a Pokémon { species, lead, turns, dealt, taken, kos,
// fainted, crits, missed, effects, moves: [{ move, status, used, missed, crits, hits, read, damage, kos }] }.
// `read` is how many of a move's hits had their damage read. `moveOf` gives a move of PokéCal's catalog by name.
export function gameStats(events, moveOf = () => undefined) {
  const sides = { you: { luck: newLuck(), pokemon: [] }, opp: { luck: newLuck(), pokemon: [] } };
  const mon = (side, species) => {
    const name = plain(species), list = sides[side].pokemon;
    let m = list.find((x) => x.species === name);
    if (!m) list.push(m = { species: name, lead: false, turns: 0, dealt: 0, taken: 0, kos: 0, fainted: false, crits: 0, missed: 0, effects: 0, moves: [] });
    return m;
  };
  const maxHp = new Map(); // side:species -> the maximum a choose screen showed
  for (const e of events) {
    if (e.type !== 'turn') continue;
    for (const side of SIDES) for (const slot of SLOTS) { const a = e.active?.[side]?.[slot]; if (a?.species && a.hp?.max) maxHp.set(`${side}:${plain(a.species)}`, a.hp.max); }
  }
  const lost = (e) => {
    if (typeof e.from !== 'number' || typeof e.to !== 'number' || e.to >= e.from) return null;
    if (e.unit !== 'hp') return e.from - e.to;
    const max = maxHp.get(`${e.side}:${plain(e.species)}`);
    return max ? 100 * (e.from - e.to) / max : null;
  };

  let uses = []; // the moves of the turn so far
  let lastLoss = new Map(); // side:species -> the move credited with its last HP loss of the turn, or null
  const status = new Map(); // side:species -> the status the last choose screen showed
  let seenTurn = false;

  const creditOf = (e) => {
    const place = `${e.side}.${e.slot}`;
    return uses.findLast((u) => u.damaging && u.e.targets?.includes(place) && !u.e.missed?.includes(place))
      ?? uses.findLast((u) => u.damaging && u.side !== e.side) ?? null;
  };
  // The turn's moves are over: what each was expected to do, and did.
  const settle = () => {
    for (const u of uses) {
      const luck = sides[u.side].luck, data = u.data;
      if (typeof data?.accuracy === 'number' || u.e.missed) {
        const targets = SPREAD.has(data?.target) ? Math.max(1, u.e.targets?.length ?? 0) : 1;
        luck.missed.of += 1;
        if (typeof data?.accuracy === 'number') luck.missed.expected += 1 - (data.accuracy / 100) ** targets;
        if (u.e.missed) luck.missed.n += 1;
      }
      luck.crits.of += u.hitLines;
      luck.crits.expected += u.hitLines * (data?.willCrit ? 1 : CRIT_RATE[Math.min(3, Math.max(0, (data?.critRatio ?? 1) - 1))]);
      luck.crits.n += u.critLines;
      u.chances.forEach((c, i) => {
        const came = u.came.get(i) ?? new Set();
        const tries = c.self ? (u.hit.size || came.size ? ['self'] : []) : [...u.hit.keys()].filter((who) => came.has(who) || !(u.hit.get(who).fainted || (c.status && u.hit.get(who).hadStatus)));
        for (const who of tries) {
          luck.effects.of += 1;
          luck.effects.expected += c.chance;
          if (came.has(who)) { luck.effects.n += 1; u.mon.effects += 1; }
        }
      });
    }
    uses = [];
    lastLoss = new Map();
  };
  const cameTo = (u, i, who) => { if (!u.came.has(i)) u.came.set(i, new Set()); u.came.get(i).add(who); };

  for (const e of events) {
    if (e.type === 'lead' && e.species) mon(e.side, e.species).lead = true;
    if (e.type === 'switch' && e.in) mon(e.side, e.in);
    if (e.type === 'turn') {
      for (const side of SIDES) for (const slot of SLOTS) {
        const a = e.active?.[side]?.[slot];
        if (!a?.species) continue;
        const key = `${side}:${plain(a.species)}`, m = mon(side, a.species);
        // A status it did not have at the last choose screen: the side effect of a hit it took this turn.
        if (a.status && a.status !== status.get(key)) {
          for (const u of uses) {
            const i = u.side === side || !u.hit.has(key) ? -1 : u.chances.findIndex((c, n) => !c.self && c.status && (c.status === 'any' || c.status.includes(a.status)) && !u.came.get(n)?.has(key));
            if (i >= 0) { cameTo(u, i, key); break; }
          }
        }
        status.set(key, a.status ?? null);
        m.turns += 1;
        if (!seenTurn) m.lead = true;
      }
      settle();
      seenTurn = true;
    }
    if (e.type === 'move' && e.species) {
      const m = mon(e.side, e.species), data = moveOf(e.move);
      let rec = m.moves.find((x) => x.move === e.move);
      if (!rec) m.moves.push(rec = { move: e.move, status: data?.category === 'Status', used: 0, missed: 0, crits: 0, hits: 0, read: 0, damage: 0, kos: 0 });
      rec.used += 1;
      if (e.missed) { rec.missed += 1; m.missed += 1; }
      uses.push({ e, side: e.side, mon: m, rec, data, damaging: data?.category !== 'Status', chances: chancesOf(data), hit: new Map(), came: new Map(), hitLines: 0, critLines: 0 });
    }
    if (e.type === 'hp' && e.species) {
      const key = `${e.side}:${plain(e.species)}`, amount = lost(e), down = amount != null || e.to === 0;
      if (amount != null) mon(e.side, e.species).taken += amount;
      const hit = e.cause === 'move' && e.effect !== 'immune' && !(typeof e.from === 'number' && typeof e.to === 'number' && e.to >= e.from);
      const u = hit || (e.cause === 'unknown' && down) ? creditOf(e) : null;
      if (u && u.side !== e.side && amount != null) { u.mon.dealt += amount; u.rec.damage += amount; }
      if (u && hit) {
        u.rec.hits += 1; u.hitLines += 1;
        if (amount != null) u.rec.read += 1;
        if (e.crit) { u.rec.crits += 1; u.mon.crits += 1; u.critLines += 1; }
        u.hit.set(key, { fainted: e.to === 0, hadStatus: !!status.get(key) });
      }
      if (down) lastLoss.set(key, u);
    }
    if (e.type === 'faint' && e.species) {
      const key = `${e.side}:${plain(e.species)}`, m = mon(e.side, e.species);
      if (m.fainted) continue;
      m.fainted = true;
      const u = lastLoss.has(key) ? lastLoss.get(key) : creditOf(e);
      if (u && u.side !== e.side) { u.mon.kos += 1; u.rec.kos += 1; }
      if (u?.hit.has(key)) u.hit.get(key).fainted = true;
    }
    if (e.type === 'stat' && e.species && e.stages && uses.length) {
      // A stat change belongs to the move before it: the side effect of that move when it is one it can have.
      const u = uses.at(-1), key = `${e.side}:${plain(e.species)}`, own = e.side === u.side && plain(e.species) === u.mon.species;
      u.chances.forEach((c, i) => {
        if (!c.boosts || c.self !== own || !Object.entries(c.boosts).some(([k, v]) => Math.sign(e.stages[k] ?? 0) === Math.sign(v))) return;
        if (!c.self && !u.hit.has(key)) u.hit.set(key, { fainted: false, hadStatus: !!status.get(key) });
        cameTo(u, i, c.self ? 'self' : key);
      });
    }
  }
  settle();

  for (const side of SIDES) {
    const s = sides[side];
    for (const m of s.pokemon) { m.dealt = round(m.dealt); m.taken = round(m.taken); for (const r of m.moves) r.damage = round(r.damage); }
    s.fainted = s.pokemon.filter((m) => m.fainted).length;
    s.left = Math.max(0, BROUGHT - s.fainted);
    s.dealt = round(s.pokemon.reduce((n, m) => n + m.dealt, 0));
    s.taken = round(s.pokemon.reduce((n, m) => n + m.taken, 0));
  }
  for (const side of SIDES) sides[side].kos = sides[side === 'you' ? 'opp' : 'you'].fainted;
  return { turns: events.filter((e) => e.type === 'turn').length, sides };
}

// 'good' or 'bad' where a count is a whole event or more away from what was expected, else ''. More is the lucky
// way for critical hits and side effects; for missed moves, fewer is. No miss at all is never marked lucky: a log
// written before moves were marked as missed has none either, and cannot be told from a lucky one.
export function luckTone(n, expected, moreIsLucky = true) {
  if (Math.abs(n - expected) < 1 || (!moreIsLucky && n === 0)) return '';
  return (n > expected) === moreIsLucky ? 'good' : 'bad';
}

// The rows of the list of battles (gameRows) that are games, each with its numbers (`stats`, as the server gives
// them: import id -> one gameStats a game). A game the numbers do not cover is left out.
export const withStats = (rows, stats) => rows.flatMap((r) => (r.plain || !stats?.[r.id]?.[r.game] ? [] : [{ ...r, stats: stats[r.id][r.game] }]));
// One game of them, by its import and its place in it; null when there is none.
export const battleOf = (games, id, game) => games.find((g) => g.id === id && g.game === game) ?? null;

const pctOf = (won, lost) => (won + lost ? Math.round(100 * won / (won + lost)) : null);
function record(games) {
  const won = games.filter((g) => g.result === 'won').length, lost = games.filter((g) => g.result === 'lost').length;
  return { games: games.length, won, lost, other: games.length - won - lost, wonPct: pctOf(won, lost) };
}
const sum = (list, f) => list.reduce((n, x) => n + f(x), 0);
const byName = (a, b) => a.species.localeCompare(b.species);

// Your Pokémon over some games: how often each was picked, and what it did in them.
function yourPokemon(games) {
  const all = [];
  for (const g of games) {
    for (const m of g.stats.sides.you.pokemon) {
      let p = all.find((x) => same(x.species, m.species));
      if (!p) all.push(p = { species: m.species, played: games.map(() => null), picked: 0, led: 0, won: 0, lost: 0, other: 0, dealtSum: 0, takenSum: 0, turnsSum: 0, kos: 0, fainted: 0, crits: 0, missed: 0, effects: 0, moves: [] });
      p.picked += 1;
      p.played[games.indexOf(g)] = g.result;
      p.led += m.lead ? 1 : 0;
      p[g.result === 'won' ? 'won' : g.result === 'lost' ? 'lost' : 'other'] += 1;
      p.dealtSum += m.dealt; p.takenSum += m.taken; p.turnsSum += m.turns;
      p.kos += m.kos; p.fainted += m.fainted ? 1 : 0; p.crits += m.crits; p.missed += m.missed; p.effects += m.effects;
      for (const r of m.moves) {
        let mv = p.moves.find((x) => x.move === r.move);
        if (!mv) p.moves.push(mv = { species: p.species, move: r.move, status: r.status, used: 0, missed: 0, crits: 0, read: 0, damage: 0, kos: 0 });
        for (const k of ['used', 'missed', 'crits', 'read', 'damage', 'kos']) mv[k] += r[k];
      }
    }
  }
  return all;
}

// Page 1, every game: { games, won, lost, other, wonPct, kos: { you, opp }, dealtPerGame, turnsPerGame,
// luck: { you, opp }, teams, leaders }. A team is { key, name, six, games, won, lost, other, wonPct, kos, last };
// the games whose team was not read are one more, last, with key '' and no name. The leaders are your Pokémon, three
// each: { kos, damage (a game it was picked in), picked }, each { species, n }.
export function allTotals(games) {
  const teams = new Map();
  for (const g of games) {
    const key = g.you.teamKey ?? '';
    if (!teams.has(key)) teams.set(key, { key, name: key ? g.you.team.slice(0, 2).map(plain).join(' ') : null, six: key ? g.you.team.map(plain) : [], of: [] });
    teams.get(key).of.push(g);
  }
  const kos = (list) => ({ you: sum(list, (g) => g.stats.sides.you.kos), opp: sum(list, (g) => g.stats.sides.opp.kos) });
  const mons = yourPokemon(games), top = (list) => list.slice(0, 3);
  return {
    ...record(games), kos: kos(games),
    dealtPerGame: games.length ? Math.round(sum(games, (g) => g.stats.sides.you.dealt) / games.length) : null,
    turnsPerGame: games.length ? round(sum(games, (g) => g.stats.turns) / games.length) : null,
    luck: { you: games.reduce((l, g) => addLuck(l, g.stats.sides.you.luck), newLuck()), opp: games.reduce((l, g) => addLuck(l, g.stats.sides.opp.luck), newLuck()) },
    teams: [...teams.values()].map(({ of, ...team }) => ({ ...team, ...record(of), kos: kos(of), last: of.map((g) => String(g.at ?? '')).sort().at(-1) }))
      .sort((a, b) => (a.key ? 0 : 1) - (b.key ? 0 : 1) || b.games - a.games || String(b.last).localeCompare(String(a.last))),
    leaders: {
      kos: top(mons.filter((m) => m.kos).sort((a, b) => b.kos - a.kos || byName(a, b)).map((m) => ({ species: m.species, n: m.kos }))),
      damage: top(mons.map((m) => ({ species: m.species, n: Math.round(m.dealtSum / m.picked), games: m.picked })).filter((m) => m.n).sort((a, b) => b.n - a.n || byName(a, b))),
      picked: top(mons.sort((a, b) => b.picked - a.picked || byName(a, b)).map((m) => ({ species: m.species, n: m.picked }))),
    },
  };
}

// Page 2, the games of one team (or those with no team read): { games, won, lost, other, wonPct, pokemon, moves, rows }.
// A Pokémon: { species, played (a result for each game as given, null where it was not picked), picked, led, won,
// lost, other, dealt, taken, turns (each a game it was picked in; null when it never was), kos, fainted (games it
// fainted in), crits, missed, effects }, most picked first, then the rest of the six. A move: { species, move, status, used, missed, crits, perHit (null with no hit read), kos }. A row is
// a game, newest first: { id, game, result, opp, at, turns, picked, dealt, kos, fainted }.
export function teamTotals(games) {
  const mons = yourPokemon(games);
  for (const name of games[0]?.you.team ?? []) if (!mons.some((m) => same(m.species, plain(name)))) mons.push({ species: plain(name), played: games.map(() => null), picked: 0, led: 0, won: 0, lost: 0, other: 0, kos: 0, fainted: 0, crits: 0, missed: 0, effects: 0, moves: [] });
  mons.sort((a, b) => b.picked - a.picked || byName(a, b));
  const per = (m, total) => (m.picked ? round(total / m.picked) : null);
  return {
    ...record(games),
    pokemon: mons.map(({ moves, dealtSum, takenSum, turnsSum, ...m }) => ({ ...m, dealt: per(m, dealtSum), taken: per(m, takenSum), turns: per(m, turnsSum) })),
    moves: mons.flatMap((m) => [...m.moves].sort((a, b) => b.used - a.used || a.move.localeCompare(b.move))
      .map(({ read, damage, ...mv }) => ({ ...mv, perHit: read ? Math.round(damage / read) : null }))),
    rows: games.map((g) => ({ id: g.id, game: g.game, result: g.result, opp: g.opp.player, at: g.at, turns: g.stats.turns,
      picked: g.you.six.filter((m) => m.picked).map((m) => m.species), dealt: Math.round(g.stats.sides.you.dealt), kos: g.stats.sides.you.kos, fainted: g.stats.sides.you.fainted })),
  };
}
