// The turn solver: of everything that can have happened in one turn, the one account the game allows that explains
// what was seen best. A turn is the stretch between two choose screens. Its evidence is collected first and judged
// together, so that no line is decided by the line before it alone.
//
// What is decided here is which move each result belongs to. A result is a line that follows a move (how well it
// worked, a critical hit, a miss, a Pokémon that protected itself, a knock-out with no line of its own) or an HP
// drop read off a plate that no line explains. Each is given to
//   - a move whose line was read, or
//   - a move nobody read: one by a Pokémon of the other side that has not moved this turn. It is not written to the
//     turn log. It is only there so that what it explains is not pinned on a move that cannot have done it, or
//   - nothing.
// The game model (game-state.mjs) says what an account may hold; COST says what each thing it leaves unexplained or
// has to assume is worth. The cheapest account wins. Where two cheapest accounts give a result to different moves,
// it is given to none: nothing is claimed that the evidence does not settle.
//
// Nothing here knows a language, a template or a reader. Nothing here names a situation: every rule is one of the
// game's (what a move can be aimed at, one target for a one-target move, one drop for each hit, a result after its
// move's line) and every preference is a number in COST.
import { canTarget, SINGLE_TARGET } from './game-state.mjs';

// What an account pays for, all of it. The numbers only matter against each other.
export const COST = {
  // A move nobody read, by a Pokémon that had yet to move. The reader misses a line now and then, so this is the
  // cheapest thing to assume.
  UNSEEN_MOVE: 4,
  // Each result given to a move nobody read: where a move that was read explains a result as well, it does.
  UNSEEN_RESULT: 1,
  // A result given to a move across an earlier result that nothing explains, for each such result: a move's
  // results stand together after its line, so of two that cannot both be its own, the first is.
  ACROSS: 1,
  // An HP drop on a plate that no move and no line explains. Dearer than a move nobody read with that one result:
  // a number does not run down by itself.
  UNEXPLAINED_DROP: 6,
  // A result given to a move although the line of a later move stood between them, for each such line. The game
  // prints a move's results before the next move's line, so this is a result that was read late: rarer than a
  // line not read at all, and still likelier than a result that belongs to no move.
  LATE: 7,
  // A move for one target aimed at its user's own partner. The game allows it and players rarely do it, so a
  // move nobody read and a drop nothing explains are both likelier.
  OWN_SIDE: 7,
  // A result line that no move explains. The dearest: the game printed it about some move.
  UNEXPLAINED_LINE: 8,
  // A drop that goes on from the drop before it on the same Pokémon, given to the same move: one hit whose
  // number stood for a moment on its way. Cheaper than a second move nobody read.
  SAME_HIT: 2,
  // Not a cost but a count: a message is read at most this many times as what is left of it while it leaves the
  // box (the reader looks four or five times a second, and a message is gone in under half a second). A text that
  // is the end of the message before it and was read more often stood there, and is a message of its own.
  LEAVING_READS: 2,

  // ----- who stands where (places) -----
  // A call-back whose line nobody read, before the turn's first move. With the send-out that follows it, the
  // cheapest way for a Pokémon to be gone: both lines stand for a moment as the turn begins.
  UNSEEN_OUT: 3,
  // A send-out whose line nobody read.
  UNSEEN_IN: 3,
  // A faint whose line nobody read. Dearer than a call-back: a faint is told by a drop to nothing and a line
  // that stands longer. With its send-out still cheaper than a Pokémon that left alive in the middle of a turn.
  UNSEEN_FAINT: 4,
  // A Pokémon that left alive after the turn's first move, by a line nobody read: a move that takes its user
  // back, an item. Such a turn prints a move line, a way back and a send-out, and all of them were missed.
  UNSEEN_BACK: 6,
  // Partners that changed places with no line read: it is a move of one of them, whose line was missed too.
  UNSEEN_SWAP: 6,
  // A choose screen that was not read, so that two turns look like one. Together with a faint nobody read it is
  // still likelier than a Pokémon that left alive mid-turn and a partner made to move twice.
  MISSED_SCREEN: 5,
  // A Pokémon's second move in one turn: only another Pokémon's move makes it do that.
  SECOND_MOVE: 6,
  // A plate of the next choose screen that is not believed: a name read there that nobody stands under, or a
  // place read as empty where somebody stands. A plate is only doubted on what the screen after it shows, and
  // then a name read wrong once is likelier than a call-back and a send-out both missed in two turns running,
  // and less likely than their being missed once.
  PLATE_MISREAD: 5,
  PLATE_EMPTY: 6,
  // A line about something else that names a Pokémon which is not on the field then: its name was read wrong, or
  // the line was read late. (A call-back, send-out, faint or move that cannot happen is a line nothing explains.)
  OFF_FIELD: 5,

  // ----- HP over a turn -----
  // A number the HP is said to have run through, for each read of it after the first: a number on its way is
  // seen on one sample, now and then on two. Three reads cost what a change nothing explains does: then the
  // account with more stops is taken.
  HP_STOOD: 4,
  // The same where a line of a known size says that the number had further to go, however often it was read:
  // under a change nothing explains (UNEXPLAINED_DROP), so a count that paused on its way (it slows as it
  // arrives) is taken before a change is made up for the rest of it.
  HP_RAN_ON: 5,
  // A number the HP is said to have stood at, read once: it may have been one passing by.
  HP_GLIMPSE: 1,
  // A number that is the HP before or after it with a digit lost or added, however often it was read: the reader
  // reads one picture the same way each time.
  HP_SLIP: 3,
  // A number nothing explains, for each read of it.
  HP_STRAY: 3,
  // A Pokémon in range of a move that hits everyone around, left out of it with no line that says why (it
  // protected itself, the move missed it, it is immune): that line was not read.
  SPARED: 2,
  // A line taken for a change of another cause than the one it was read as, where its words name none (a heal
  // while Grassy Terrain is on that is not the terrain's).
  OTHER_CAUSE: 5,
};
// A plate's number starts to run down within this many seconds of the line of the move that does it.
export const DROP_WINDOW_S = 8;
// The accounts kept while the evidence is gone through in order. A turn has a handful of moves and results, so this
// is every account in practice.
const WIDTH = 400;

const sideOf = (place) => place.split('.')[0];
const at = (place) => { const [side, slot] = place.split('.'); return { side, slot }; };

// turn: {
//   moves: [{ t, side, slot, kind, damaging, hits?: [place] }]   the move lines read, in order. `kind`: the catalog's
//           target kind as it is now (undefined: a move the catalog does not know). `hits`: the places where a hit
//           of it is already written and its HP drop accounted for.
//   free: { you, opp }   how many Pokémon of each side could still have moved without their line being read
//   evidence: [{ t, kind, place, immune?, paired?, from?, until?, on? }]   in order. kind: 'hit' (a line that says how a
//           hit went, or a knock-out), 'crit', 'miss', 'protected', 'flinch', 'drop' (an HP drop with no line).
//           place: "side.slot" of the Pokémon it names (null: a critical hit that names nobody). paired: its HP
//           drop is one the plates showed. A drop between two choose screens with no time has t: null and the
//           stretch `from`..`until` it happened in. A flinch is told when its Pokémon would have moved, so it
//           follows its move at any distance. on: the index of the drop or hit on the same Pokémon that this
//           drop goes on from, with no other change of its HP between the two; onHit: the index of the move whose
//           counted hit (`hits`) it goes on from. }
// -> one entry for each piece of evidence: { move: index into moves } | { unseen: the side that moved } | {} (nothing
//    explains it, or the cheapest accounts do not agree).
export function explain({ moves, free, evidence }) {
  const damage = (e) => e.kind === 'crit' || e.kind === 'drop' || e.kind === 'flinch' || (e.kind === 'hit' && !e.immune);
  const anytime = (e) => e.t == null || e.kind === 'flinch';
  // The moves read before a result: how many lines stood between each and the result.
  const gap = (e) => (anytime(e) ? 'any' : moves.filter((m) => m.t <= e.t).length);
  const choices = evidence.map((e) => {
    const out = [{ cost: e.kind === 'drop' ? COST.UNEXPLAINED_DROP : COST.UNEXPLAINED_LINE }];
    moves.forEach((m, i) => {
      if (e.t == null ? m.t < e.from || m.t >= e.until : m.t > e.t) return;
      if (e.kind === 'drop' && e.t != null && e.t - m.t > DROP_WINDOW_S) return;
      if (damage(e) && !m.damaging) return;
      const own = e.place === `${m.side}.${m.slot}`;
      // A miss line can name the Pokémon whose move missed: it says nothing of a target then.
      if (own ? e.kind !== 'miss' : e.place != null && !canTarget(m.kind, m, at(e.place))) return;
      const late = anytime(e) ? 0 : moves.filter((o) => o.t > m.t && o.t <= e.t).length;
      const partner = !own && e.place != null && SINGLE_TARGET.has(m.kind) && sideOf(e.place) === m.side;
      out.push({ move: i, own, cost: late * COST.LATE + (partner ? COST.OWN_SIDE : 0) });
    });
    // A move nobody read: by the other side than the Pokémon named, after the move lines read so far.
    if (e.place != null) out.push({ unseen: sideOf(e.place) === 'you' ? 'opp' : 'you', gap: gap(e) });
    else out.push({ unseen: null, gap: gap(e) });
    return out;
  });

  // An account so far: what each piece of evidence was given to, and its cost.
  let accounts = [{ given: [], cost: 0 }];
  const targetsOf = (given, i) => given.flatMap((c, j) => (c.move === i && !c.own && evidence[j].place != null ? [evidence[j].place] : []));
  const unseenOf = (given) => new Set(given.filter((c) => c.unseen).map((c) => `${c.unseen}|${c.gap}`));
  for (const [j, e] of evidence.entries()) {
    const next = [];
    for (const a of accounts) {
      for (const c of choices[j]) {
        let cost = a.cost + (c.cost ?? 0);
        if (c.move != null && !c.own && e.place != null) {
          const m = moves[c.move], had = targetsOf(a.given, c.move);
          // A move for one target has one.
          if (SINGLE_TARGET.has(m.kind) && had.some((p) => p !== e.place)) continue;
          // One hit of a move on one Pokémon is one HP drop.
          const dropped = (m.hits ?? []).includes(e.place) || a.given.some((o, k) => o.move === c.move && evidence[k].place === e.place && (evidence[k].kind === 'drop' || evidence[k].paired));
          if (dropped && (e.kind === 'drop' || e.paired)) {
            // But for a drop that goes on from the one before it (`on`: that one's index): one hit, seen in two parts.
            if ((e.on == null || a.given[e.on]?.move !== c.move) && e.onHit !== c.move) continue;
            cost += COST.SAME_HIT;
          }
        }
        // A move's results come before the line of the next move, read or not: once a move nobody read has a
        // result, the move read before it has had all of its own.
        if (c.move != null && !anytime(e) && a.given.some((o, k) => 'unseen' in o && !anytime(evidence[k]) && o.gap === gap(e) && moves.filter((x) => x.t <= e.t).at(-1) === moves[c.move])) continue;
        if (c.move != null && !anytime(e)) cost += COST.ACROSS * a.given.filter((o, k) => o.move == null && !('unseen' in o) && !anytime(evidence[k]) && evidence[k].t > moves[c.move].t).length;
        if ('unseen' in c) {
          // One hit on one Pokémon is one HP drop, of a move nobody read as well.
          if ((e.kind === 'drop' || e.paired) && a.given.some((o, k) => 'unseen' in o && o.unseen === c.unseen && o.gap === c.gap && evidence[k].place === e.place && (evidence[k].kind === 'drop' || evidence[k].paired))) {
            const before = a.given[e.on];
            if (!before || !('unseen' in before) || before.unseen !== c.unseen || before.gap !== c.gap) continue;
            cost += COST.SAME_HIT;
          }
          cost += COST.UNSEEN_RESULT;
          const seen = unseenOf(a.given);
          if (c.unseen == null) {
            // A critical hit that names nobody can only join a move nobody read that something else speaks for.
            for (const k of [...seen].filter((x) => x.endsWith(`|${c.gap}`))) next.push({ given: [...a.given, { unseen: k.split('|')[0], gap: c.gap }], cost });
            continue;
          } else if (!seen.has(`${c.unseen}|${c.gap}`)) {
            // What has no time of its own joins a move nobody read that is there already.
            if (c.gap === 'any' && [...seen].some((k) => k.startsWith(`${c.unseen}|`))) { next.push({ given: [...a.given, { ...c, gap: [...seen].find((k) => k.startsWith(`${c.unseen}|`)).split('|')[1] }], cost }); continue; }
            if ([...seen].filter((k) => k.startsWith(`${c.unseen}|`)).length >= (free[c.unseen] ?? 0)) continue;
            cost += COST.UNSEEN_MOVE;
          }
        }
        next.push({ given: [...a.given, c], cost });
      }
    }
    accounts = next.sort((x, y) => x.cost - y.cost).slice(0, WIDTH);
  }
  const best = accounts.filter((a) => a.cost === accounts[0].cost);
  const key = (c) => (c.move != null ? `m${c.move}${c.own ? 'o' : ''}` : 'unseen' in c ? `u${c.unseen}|${c.gap}` : '');
  // The answer carries what the cheapest account costs (`cost`), for whoever weighs it with more.
  return Object.assign(evidence.map((_, j) => {
    const c = best[0].given[j];
    if (!best.every((a) => key(a.given[j]) === key(c))) return {};
    return c.move != null ? { move: c.move, own: c.own } : 'unseen' in c ? { unseen: `${c.unseen}|${c.gap}` } : {};
  }), { cost: best[0].cost });
}
// What an HP drop that no line tells of costs taken by itself, before the turn's other results are weighed with
// it: nothing where a move that was read can have done it, else a move nobody read, else a drop nothing explains.
// drop: { place, t } or, for one that was not seen on a plate, { place, t: null, from, until }.
export function dropPrice({ moves, free, place, t, from, until, line = false }) {
  const can = moves.some((m) => m.damaging && canTarget(m.kind, m, at(place)) && (t != null ? m.t <= t && (line || t - m.t <= DROP_WINDOW_S) : m.t >= from && m.t < until));
  if (can) return 0;
  return (free[sideOf(place) === 'you' ? 'opp' : 'you'] ?? 0) > 0 ? COST.UNSEEN_MOVE + COST.UNSEEN_RESULT : COST.UNEXPLAINED_DROP;
}


// ---------- who stands where ----------
// The other thing a turn's account settles: how a side's two places got from the choose screen before the turn to
// the one after it. The lines that were read say part of it (a call-back, a send-out, a faint, a move made from a
// place, partners changing places); the rest is assumed, each assumption at its cost: a faint, a call-back or a
// send-out whose line nobody read, a choose screen that was missed, a plate that was read wrong. What can follow
// what is the game model's (game-state.mjs, Places); the cheapest chain the game allows wins.
//
// turn: {
//   places: Places            the side as the turn begins (game-state.mjs)
//   lines: [{ t, kind, name, takesBack?, dragged? }]   the side's lines, in order, each naming one Pokémon.
//           kind: 'out' (called back, or went back by a move or an item), 'in' (sent out; `dragged`: dragged out),
//           'faint', 'move' (`takesBack`: the move takes its user back), 'swap' (partners change places; no name),
//           'unmask' (it is shown to be the Pokémon that stood there under another's name),
//           'on' (any other line that names it: it is on the field then)
//   moves: [t]                when a move line of either side was read
//   faints: [t]               when a faint line of either side was read
//   end: { left, right } | null   the next choose screen: a name, null (read as empty), undefined (not read);
//           null: no screen follows, and the chain may end anywhere
//   zero: [name]              who was read at 0 HP during the turn
// }
// -> { cost, steps, places, open } | null (no chain found). steps, in order:
//      { kind: 'in' | 'out' | 'faint' | 'swap' | 'screen' | 'skip', name, slot, line: index | null (assumed),
//        at: the index of the line it stands before (lines.length: after the last), called?, left? }
//    `left` on an 'in': what emptied its place { how: 'exit' | 'faint' | 'drag' | 'unknown', name, by: the step }.
//    `open`: a step the cheapest chains do not agree on has `open: true` and no place (slot null).
const MOST_ASSUMED = 6, MOST_CHAINS = 6000;
function chain({ places, lines, moves = [], faints = [], end = null, zero = [] }) {
  // When something was done that is only done once a turn's moves have begun: a move, a faint.
  const acted = [...moves, ...faints];
  const n = lines.length;
  // Who can have come in unread: whom the next screen shows, and whoever acts.
  const comers = [...new Set([...Object.values(end ?? {}), ...lines.filter((l) => l.kind !== 'in').map((l) => l.name)].filter((x) => typeof x === 'string'))];
  let queue = [{ i: 0, p: places, cost: 0, tie: 0, steps: [], since: -Infinity, assumed: 0, overAt: null }];
  const seen = new Set(), found = [];
  let tried = 0;
  while (queue.length && tried++ < MOST_CHAINS) {
    let b = 0;
    for (let k = 1; k < queue.length; k++) if (queue[k].cost < queue[b].cost || (queue[k].cost === queue[b].cost && queue[k].tie < queue[b].tie)) b = k;
    const st = queue.splice(b, 1)[0];
    if (found.length && st.cost > found[0].cost) break;
    const key = `${st.i}|${st.since}|${st.p.key()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const line = lines[st.i], now = line?.t ?? Infinity, before = lines[st.i - 1]?.t ?? -Infinity;
    // Moves were made since the turn began, as far as the line before this moment says (what nobody read can have
    // happened right after it); moves follow a place filled after a faint.
    const moving = acted.some((t) => t > st.since && t <= before);
    const late = st.p.over && moves.some((t) => t > st.overAt);
    if (st.i === n && !late && st.p.fits(end, zero)) { found.push(st); continue; }
    const go = (out, cost, step, more = {}) => queue.push({ ...st, p: out.to, cost: st.cost + cost, steps: step ? [...st.steps, step] : st.steps, ...more });
    // A step that empties a place is kept with the place, for the send-out that fills it.
    const emptied = (out, step) => { out.to.at[out.slot] = { ...out.to.at[out.slot], by: step }; return out; };
    const assume = (out, cost, step, tie, more = {}) => go(out, cost, step, { assumed: st.assumed + 1, tie: st.tie + tie * (st.i + 1), ...more });
    const unread = { line: null, at: st.i };
    // ----- what nobody read -----
    if (st.assumed < MOST_ASSUMED) {
      for (const slot of ['left', 'right']) {
        const who = st.p.who(slot);
        if (typeof who === 'string') {
          const faint = { kind: 'faint', name: who, slot, ...unread };
          for (const out of st.p.faint(who)) assume(emptied(out, faint), COST.UNSEEN_FAINT, faint, -1);
          // Called back (before the turn's first move), or gone back alive after it.
          for (const called of [true, false]) {
            if (called ? moving : !acted.some((t) => t > st.since && t < now)) continue;
            const gone = { kind: 'out', name: who, slot, called, ...unread };
            for (const out of st.p.leave(who, null, { called })) assume(emptied(out, gone), called ? COST.UNSEEN_OUT : COST.UNSEEN_BACK, gone, called ? 1 : -1);
          }
        } else if (who === null) {
          // A place is filled at once: after a call-back nobody read, before any move.
          if (st.p.at[slot].by?.called && moving) continue;
          for (const name of comers) for (const out of st.p.enter(name)) if (out.slot === slot) assume(out, COST.UNSEEN_IN, { kind: 'in', name, slot, left: out.left, ...unread }, out.left.how === 'exit' ? 1 : -1, out.to.over && !st.p.over ? { overAt: now - 1e-6 } : {});
        }
      }
      for (const mover of ['left', 'right'].map((slot) => st.p.who(slot)).filter((x) => typeof x === 'string')) for (const out of st.p.swap(mover)) assume(out, COST.UNSEEN_SWAP, { kind: 'swap', name: mover, slot: null, ...unread }, -1);
      if (st.p.over || st.p.moved.size || st.p.came.size) for (const out of st.p.newTurn()) assume(out, COST.MISSED_SCREEN, { kind: 'screen', name: null, slot: null, ...unread }, -1, { since: before, overAt: null });
    }
    if (!line) continue;
    // ----- the line -----
    const next = { i: st.i + 1 }, read = { line: st.i, at: st.i };
    go({ to: st.p }, line.kind === 'on' ? COST.OFF_FIELD : COST.UNEXPLAINED_LINE, { kind: 'skip', name: line.name, slot: null, ...read }, next);
    if (line.kind === 'on') for (const out of st.p.here(line.name)) go(out, 0, null, next);
    else if (line.kind === 'unmask') for (const out of [...st.p.here(line.name), ...st.p.unmask(line.name)]) go(out, 0, null, next);
    else if (line.kind === 'swap') for (const out of st.p.swap()) go(out, 0, { kind: 'swap', name: null, slot: null, ...read }, next);
    else if (line.kind === 'move') {
      for (const out of st.p.move(line.name)) {
        const cost = out.again ? COST.SECOND_MOVE : 0;
        go(out, cost, null, next);
        const step = { kind: 'out', name: line.name, slot: out.slot, ...read };
        if (line.takesBack) for (const back of out.to.leave(line.name)) go(emptied(back, step), cost, step, next);
      }
    } else if (line.kind === 'out') {
      // The way back of a move that took its user back is told twice: by the move and by this line.
      if (['left', 'right'].some((slot) => st.p.who(slot) === null && st.p.at[slot].how === 'exit' && st.p.at[slot].name === line.name)) go({ to: st.p }, 0, null, next);
      else for (const out of st.p.leave(line.name)) { const step = { kind: 'out', name: line.name, slot: out.slot, ...read }; go(emptied(out, step), 0, step, next); }
    } else if (line.kind === 'faint') {
      for (const out of st.p.faint(line.name)) { const step = { kind: 'faint', name: line.name, slot: out.slot, ...read }; go(emptied(out, step), 0, step, next); }
    } else if (line.kind === 'in') {
      const begun = acted.some((t) => t > st.since && t < line.t);
      for (const out of line.dragged ? st.p.drag(line.name) : st.p.enter(line.name)) if (!(out.left.by?.called && out.left.by.line == null && begun)) go(out, 0, { kind: 'in', name: line.name, slot: out.slot, left: out.left, ...read }, { ...next, ...(out.to.over && !st.p.over ? { overAt: line.t } : {}) });
    }
  }
  if (!found.length) return null;
  // What the cheapest chains agree on. A step they do not agree on is left open.
  const [best, ...rest] = found;
  const same = (a, b) => a.kind === b.kind && a.name === b.name && a.slot === b.slot && a.line === b.line && a.left?.how === b.left?.how && a.left?.name === b.left?.name;
  const steps = best.steps.map((x) => (rest.every((o) => o.steps.some((y) => same(x, y))) ? x : { ...x, slot: null, left: null, open: true }));
  const board = best.p.board();
  for (const slot of ['left', 'right']) if (rest.some((o) => o.p.who(slot) !== board[slot])) board[slot] = undefined;
  return { cost: best.cost, steps, places: best.p, board, open: steps.some((x) => x.open) };
}

// The chain of one turn, with the next choose screen's plates weighed too: a plate can be read wrong, so each is
// either believed or not, at its cost. What a plate is worth shows in the turn after it, so where that turn is
// known (`after`: its lines, moves, end and zero) its own cheapest chain is counted in.
// -> chain()'s answer, with `doubted`: the places of the next screen that are not believed.
export function settle(turn, after = null) {
  const SLOTS = ['left', 'right'];
  const ways = (end) => {
    if (!end) return [{ end: null, cost: 0, doubted: [] }];
    const read = SLOTS.filter((slot) => end[slot] !== undefined), out = [];
    for (let mask = 0; mask < 1 << read.length; mask++) {
      const doubted = read.filter((_, k) => mask >> k & 1);
      out.push({ end: Object.fromEntries(SLOTS.map((slot) => [slot, doubted.includes(slot) ? undefined : end[slot]])), doubted, cost: doubted.reduce((c, slot) => c + (end[slot] === null ? COST.PLATE_EMPTY : COST.PLATE_MISREAD), 0) });
    }
    return out;
  };
  let best = null;
  for (const way of ways(turn.end)) {
    // With no screen after the next one nothing speaks against a plate: it is doubted only if no chain ends at it.
    if (way.doubted.length && !after?.end && best) continue;
    const found = chain({ ...turn, end: way.end });
    if (!found) continue;
    let cost = found.cost + way.cost;
    if (after) {
      // The next turn begins with what this chain leaves, under the names the believed plates give.
      const p = found.places.newTurn()[0].to;
      for (const slot of SLOTS) {
        const shown = way.end?.[slot], who = shown !== undefined ? shown : found.board[slot];
        if (who !== p.who(slot)) p.at[slot] = { who, how: who === null ? 'faint' : null, name: null, by: null };
      }
      p.seenLater = new Set(after.seenLater ?? []);
      const then = ways(after.end).map((w) => { const c = chain({ ...after, places: p, end: w.end }); return c ? c.cost + w.cost : Infinity; });
      const least = Math.min(...then);
      if (Number.isFinite(least)) cost += least;
    }
    if (!best || cost < best.total || (cost === best.total && way.doubted.length < best.doubted.length)) best = { ...found, total: cost, doubted: way.doubted };
  }
  // No chain at all with a Pokémon read at 0 HP: that reading is the thing not to believe.
  return best ?? (turn.zero?.length ? settle({ ...turn, zero: [] }, after) : null);
}


// ---------- HP over a turn ----------
// The third thing a turn's account settles: how one Pokémon's HP got from what the choose screen before the turn
// showed to what the one after it shows. The evidence is the lines that tell of an HP change, in order, and the
// numbers its plate showed during the turn (a value sighting, sightings.mjs). An account picks the numbers at
// which the HP stood (stops) and gives the lines to the stretches between two stops; a stretch the lines do not
// make up holds a change nobody told of, which is assumed at its cost. Every other number is explained as well, or
// paid for: one the number ran through on its way (passing), the number before or after read again, one of those
// read with a digit lost or added, or a number nothing explains.
//
// The game's rules here: a change goes one way (a hit and recoil down, a heal up, a hit on an immune Pokémon
// nowhere); a change of a fixed size has that size (game-state.mjs: the rows' shares), but for one that ends at
// full HP or at none; HP stays where it is between two changes and never goes under none or over all of it; a
// line's change shows on the plate within DROP_WINDOW_S of the line, and not before what the line is the result
// of; a Pokémon faints as its HP runs out, so what took the last of it is not older than `endSince`.
//
// stay: {
//   start, end    the HP before and after (null: not known). later: the HP read after `end` (undefined: none): a
//                 closing number that differs from the account's last by a digit, with the old number back after
//                 it, was read wrong. endSince: when the move before the faint's line was made (null: no faint).
//                 The change that ends the stay is not told by a line older than that.
//   max, unit     the full HP (100 in percent) and 'hp' | 'pct'
//   t0, t1        the stretch
//   runs          the plate's numbers in order: [{ v, t0, t1, reads, on }] (a value sighting's runs)
//   lines         [{ t, sign: -1 | 0 | 1, row?: a row of the game model's table (a fixed size),
//                    since?: when what the line is the result of was done (its move's line),
//                    other?: what it costs to take the line for a change of another cause than its row's, of no
//                    fixed size,
//                    take?, skip?: what it costs to count the line as a change and to leave it out (a change that
//                    is not told but follows from something else: a hit a move must have made) }]
//   assume(change) what a change nobody told of can be: change { up, t, from, until } ->
//                 [{ key, cost, once?, ... }]. `once`: an account holds one change of this key, which may be
//                 seen in two parts, one right after the other. A drop is weighed again with the turn's moves and
//                 results (explain), so the cost given here is a first guess.
// }
// -> the cheapest accounts, at most `keep`, each different in what it assumes:
//    { cost, steps: [{ line: index | null, assumed: what assume() gave | null, from, to, t: when the number was
//      first seen to have moved (null: not seen), seen: its end was read off the plate, worked: its size is what
//      the numbers around it leave, other: the line was taken for another cause, since, until }],
//      left: the lines left out, last: the HP it ends with, endSlip: the closing number was read wrong }
const inside = (x, a, b) => x > Math.min(a, b) && x < Math.max(a, b);
// One number read with a digit lost or added is the other.
const digitSlip = (a, b) => {
  if (a == null || b == null || a === b) return false;
  const [short, long] = [String(a), String(b)].sort((x, y) => x.length - y.length);
  return long.length === short.length + 1 && [...long].some((_, i) => long.slice(0, i) + long.slice(i + 1) === short);
};
export function hpAccounts({ start = null, end = null, endSince = null, later, max, unit, t0, t1, runs = [], lines = [], assume }, { keep = 4, window = DROP_WINDOW_S } = {}) {
  const m = runs.length, n = lines.length;
  const val = (a) => (a < 0 ? start : a === m ? end : runs[a].v);
  // The size of a fixed change: exactly in HP; in percent within the rounding (sizeFits), and the one number to
  // write where its end was not read, which a share has when it is within a quarter point of a whole percent.
  const sizeOf = (l) => {
    if (l.sign === 0) return { lo: 0, hi: 0, by: 0 };
    if (!l.row || !max) return null;
    const share = Math.abs(l.row.share), exact = Math.max(1, Math.floor(share * max));
    if (unit === 'hp') return { lo: exact, hi: exact, by: exact };
    const pct = share * 100;
    return { lo: pct - 2, hi: pct + 1, by: Math.abs(pct - Math.round(pct)) <= 0.25 ? Math.round(pct) : null };
  };
  const clamp = (v) => Math.max(0, Math.min(max ?? Infinity, v));
  // The changes `items` ([{ sign, size }], in order) as what happened between `va` and `vb`: each one's from and
  // to where that follows, or null where they cannot be what happened between the two numbers.
  const fill = (va, vb, items) => {
    const out = items.map(() => ({ from: null, to: null }));
    if (!items.length) return va == null || vb == null || va === vb ? out : null;
    const free = items.filter((x) => !x.size), ways = new Set(free.map((x) => x.sign));
    if (va == null && vb === 0 && !ways.has(-1)) return null;
    if (va != null && vb != null) {
      const change = vb - va;
      // What the fixed changes come to, at the least and at the most; one that ends at full HP or at none can be
      // smaller than its size.
      let lo = 0, hi = 0;
      for (const { sign: s, size: z } of items) {
        if (!z) continue;
        const capped = (s > 0 && vb >= max) || (s < 0 && vb <= 0);
        lo += s > 0 ? (capped ? 0 : z.lo) : -z.hi;
        hi += s > 0 ? z.hi : -(capped ? 0 : z.lo);
      }
      if (!free.length && (change < lo || change > hi)) return null;
      // In percent, where the changes of a fixed size make up all of it within their rounding, the others did
      // not show: a change of under half a point.
      if (unit === 'pct' && free.length && items.length > free.length && change >= lo && change <= hi) return fill(va, vb, items.map((x) => (x.size ? x : { ...x, size: { lo: 0, hi: 0, by: 0 } })));
      // The changes of no fixed size make up the rest, each its own way. Where the others have their one number,
      // the rest is a number too, and no change is none.
      const exact = items.every((x) => !x.size || x.size.by != null) ? change - items.reduce((v, x) => v + (x.size ? x.sign * x.size.by : 0), 0) : null;
      // In percent a change of under half a point shows none.
      const none = unit === 'pct' ? 1 : 0;
      if (free.length && ways.size === 1 && (ways.has(1) ? change < lo + 1 - none || (exact != null && exact < 1 - none) : change > hi - 1 + none || (exact != null && exact > none - 1))) return null;
    }
    // The changes whose end cannot be worked out from where they began.
    const open = items.map((x, k) => (x.size?.by == null ? k : -1)).filter((k) => k >= 0);
    const first = open.length ? open[0] : items.length, last = open.length ? open.at(-1) : -1;
    // In percent a size is a point or two loose: with no change of another size to take up the difference, only
    // the two ends are what was read.
    const loose = unit === 'pct' && !open.length && items.length > 1;
    if (va != null) {
      let v = va;
      for (let k = 0; k < first; k++) { out[k].from = loose && k ? null : v; v = clamp(v + items[k].sign * items[k].size.by); out[k].to = loose ? null : v; }
      if (first < items.length) out[first].from = v;
    }
    if (vb != null) {
      // Backwards from the end. A change that ended at full HP or at none may have been smaller: where it began
      // is not known then.
      let w = vb, known = true;
      for (let k = items.length - 1; k > last; k--) {
        if (k < first) { if (k === items.length - 1) out[k].to = vb; break; }
        const { sign: s, size: z } = items[k];
        out[k].to = known ? w : null;
        if ((s > 0 && w >= max) || (s < 0 && w <= 0)) known = false;
        w -= s * z.by;
        out[k].from = known ? w : null;
      }
      if (last >= 0) out[last].to = known ? w : null;
    }
    // What changes nothing begins where it ends, and each change begins where the one before it ended.
    for (let pass = 0; pass < 2; pass++) for (const k of pass ? out.keys() : [...out.keys()].reverse()) {
      if (items[k].size?.hi === 0 && items[k].size.lo === 0) { out[k].from ??= out[k].to; out[k].to ??= out[k].from; }
      if (k + 1 < out.length) { out[k].to ??= out[k + 1].from; out[k + 1].from ??= out[k].to; }
    }
    // No account takes the HP below none or above all of it.
    if (out.some((o) => [o.from, o.to].some((v) => v != null && (v < 0 || (max != null && v > max))))) return null;
    return out;
  };
  // The numbers between two stops: the number before or after read again costs nothing; one the number ran
  // through costs what it stood for; one of the two read with a digit wrong, or a number nothing explains.
  const between = (a, b) => {
    const va = val(a), vb = val(b);
    let cost = 0, off = 0, at = null, ran = null, way = va != null && vb != null ? Math.sign(vb - va) : null, turn = 0, far = null;
    for (let j = a + 1; j < b; j++) {
      const r = runs[j];
      if (r.v === va || r.v === vb) continue;
      at ??= r.t0;
      // The first number seen may be past where the stretch ends: the HP went further with nobody looking and
      // was on its way back (`turn`: which way it went first, `far`: the furthest it was seen).
      if (ran == null && way && Math.sign(r.v - vb) === way && (r.v - va) * way > 0) { turn = way; far = r.v; way = -way; ran = r.v; cost += COST.HP_STOOD * (r.reads - 1); continue; }
      const onward = way == null || Math.sign(r.v - (ran ?? va)) === way;
      const passing = onward && (va == null || (vb == null ? b === m : inside(r.v, ran != null && turn ? ran : va, vb)));
      // A number on its way is read once or twice, and each read of it more makes that less likely.
      const stood = passing ? COST.HP_STOOD * (r.reads - 1) : Infinity;
      const slip = digitSlip(r.v, va) || digitSlip(r.v, vb) ? COST.HP_SLIP : Infinity;
      const least = Math.min(stood, slip, COST.HP_STRAY * r.reads);
      cost += least;
      if (least === stood) {
        if (way == null && (ran ?? va) != null) way = Math.sign(r.v - (ran ?? va));
        ran = r.v;
        // `off`: what comes off where a line of a known size says that the number had further to go.
        off += Math.max(0, stood - COST.HP_RAN_ON);
      }
    }
    return { cost, off, at, ran: ran != null, turn, far };
  };
  // The ways the lines `from`..`to` explain the stretch between stop `a` and stop `b`.
  const stretch = (a, b, from, to, gap, vb = val(b)) => {
    const va = val(a), seen = b < m, at = gap.at ?? (seen && vb !== va ? runs[b].t0 : null);
    const ta = a < 0 ? t0 : runs[a].t1, tb = seen ? runs[b].t0 : t1;
    const idx = Array.from({ length: to - from }, (_, k) => from + k);
    // What can be decided about a line: whether it is a change at all, and whether it has its row's size.
    const choice = idx.flatMap((i) => [...(lines[i].take != null || lines[i].skip != null ? [{ i, what: 'left' }] : []), ...(lines[i].other != null && lines[i].row ? [{ i, what: 'other' }] : [])]);
    const out = [];
    for (let mask = 0; mask < 1 << choice.length; mask++) {
      const on = (i, what) => choice.some((c, k) => c.i === i && c.what === what && mask >> k & 1);
      const taken = idx.filter((i) => !on(i, 'left'));
      if (choice.some((c, k) => c.what === 'other' && mask >> k & 1 && on(c.i, 'left'))) continue;
      // A line's change shows on the plate within the window of the line.
      if (taken.some((i) => (at != null ? Math.abs(lines[i].t - at) > window : lines[i].t < ta - window || lines[i].t > tb + window))) continue;
      // And not before what the line tells the result of (`since`).
      if (at != null && taken.some((i) => lines[i].sign && lines[i].since > at)) continue;
      const going = taken.some((i) => lines[i].sign && lines[i].row && !on(i, 'other'));
      const cost = idx.reduce((c, i) => c + (on(i, 'left') ? lines[i].skip ?? 0 : (lines[i].take ?? 0) + (on(i, 'other') ? lines[i].other : 0)), 0) - (going ? gap.off : 0);
      // Of two accounts that cost the same, the one whose lines stand nearer the changes they tell of; a change
      // that was not seen is as far as one can be.
      const tie = taken.reduce((x, i) => x + (at != null ? Math.abs(lines[i].t - at) : DROP_WINDOW_S), 0);
      const items = taken.map((i) => ({ i, sign: lines[i].sign, size: on(i, 'other') ? null : sizeOf(lines[i]) }));
      const both = va != null && vb != null;
      // `worked`: the one change of no fixed size between two numbers that were read is what the others leave.
      const steps = (its, f, how) => {
        const worked = both && its.filter((x) => x.size?.by == null).length === 1;
        return its.map((x, k) => ({ line: x.i ?? null, assumed: x.i == null ? how : null, from: f[k].from, to: f[k].to, t: at, seen: false, worked, ...(x.i != null && on(x.i, 'other') ? { other: true } : {}), ...(x.i == null ? { since: ta, until: tb } : {}) }));
      };
      const left = idx.filter((i) => on(i, 'left'));
      // What took the HP to where it ended is not older than `endSince`.
      const inTime = (its) => b < m || endSince == null || va === vb || its.at(-1)?.i == null || lines[its.at(-1).i].t >= endSince;
      // Where the number was seen on its way back, the changes went there and back, as far as it was seen at least.
      const back = (its, f) => {
        if (!gap.turn) return f;
        const p = its.findIndex((x) => x.sign === gap.turn);
        if (p < 0 || !its.some((x, q) => q > p && x.sign === -gap.turn)) return null;
        return f && f.every((o) => [o.from, o.to].every((v) => v == null || v === va || v === vb || (v - gap.far) * gap.turn >= 0)) ? f : null;
      };
      const told = inTime(items) ? back(items, fill(va, vb, items)) : null;
      if (told) { out.push({ cost, tie, steps: steps(items, told), left }); continue; }
      // The lines do not make up the change: one more, that nobody told of, is part of it. Which way it went is
      // what the lines leave over.
      const sized = both && items.every((x) => x.size?.by != null);
      const rest = sized ? vb - va - items.reduce((x, it) => x + it.sign * it.size.by, 0) : null;
      if (rest === 0) continue;
      // Less than the lines can come to at the least is a drop more, and more than they can at the most a rise.
      const least = items.reduce((x, it) => x + (it.size ? it.sign * (it.sign > 0 ? it.size.lo : it.size.hi) : it.sign > 0 ? 0 : -Infinity), 0);
      const most = items.reduce((x, it) => x + (it.size ? it.sign * (it.sign > 0 ? it.size.hi : it.size.lo) : it.sign > 0 ? Infinity : 0), 0);
      const up = rest != null ? rest > 0 : both && vb - va < least ? false : both && vb - va > most ? true : items.length ? vb !== 0 && items.every((x) => x.size || x.sign < 0) : vb > va;
      // Where it stands among them: before the lines read after the number was seen to move. One that was not
      // seen can stand anywhere: first before them when it is a drop and after them when it is a rise.
      const first = at != null ? items.filter((x) => lines[x.i].t < at).length : up ? items.length : 0;
      const places = at != null ? [first] : [first, ...items.map((_, k) => (up ? k : k + 1))];
      places.forEach((where, nth) => {
        const more = [...items.slice(0, where), { sign: up ? 1 : -1, size: null }, ...items.slice(where)];
        const f = inTime(more) ? back(more, fill(va, vb, more)) : null;
        if (!f) return;
        for (const how of assume({ up, t: at, from: ta, until: tb })) out.push({ cost: cost + how.cost, tie: tie + nth / 100, steps: steps(more, f, how), left });
      });
    }
    for (const w of out) if (seen && w.steps.length) w.steps.at(-1).seen = true;
    return out;
  };
  // The accounts that end at stop `a` with the first `i` lines told, the cheapest first. Two that assume the same
  // are one: the cheaper, then the one that takes the closing number as read, then the one with more stops, then
  // the one that assumes less, then the one whose lines stand nearer their changes.
  const at = Array.from({ length: m + 2 }, () => Array.from({ length: n + 1 }, () => []));
  at[0][0] = [{ cost: 0, tie: 0, steps: [], left: [], stops: 0 }];
  const sign = (x) => JSON.stringify([x.steps.map((s, k) => (s.assumed ? [k, s.assumed.key ?? null, s.t, s.from, s.to] : 0)).filter(Boolean), x.left, x.endSlip]);
  const made = (x) => x.steps.filter((s) => s.assumed).length;
  const better = (p, q) => p.cost - q.cost || Boolean(p.endSlip) - Boolean(q.endSlip) || q.stops - p.stops || made(p) - made(q) || p.tie - q.tie;
  const add = (list, x) => {
    const same = list.findIndex((o) => sign(o) === sign(x));
    if (same >= 0) { if (better(x, list[same]) < 0) list[same] = x; } else list.push(x);
    list.sort(better);
    if (list.length > keep) list.length = keep;
  };
  for (let a = -1; a < m; a++) for (let i = 0; i <= n; i++) {
    const here = at[a + 1][i];
    if (!here.length) continue;
    for (let b = a + 1; b <= m; b++) {
      const gap = between(a, b), va = val(a), vb = val(b);
      // A stop read once may be a number passing by; the closing number read with a digit wrong is not the HP.
      // The closing number may be the number before it with a digit wrong, where that number is read again after
      // it: else the HP went there and came back, a change nothing tells of.
      const slips = b === m && later !== undefined && later === va && digitSlip(va, vb);
      const ends = [{ cost: b < m && runs[b].reads < 2 && vb !== va ? COST.HP_GLIMPSE : slips ? COST.UNEXPLAINED_DROP : 0 }];
      if (slips) ends.push({ cost: COST.HP_SLIP, slip: true });
      for (const e of ends) for (let j = b === m ? n : i; j <= n; j++) {
        const ways = e.slip ? stretch(a, b, i, j, gap, va) : stretch(a, b, i, j, gap);
        for (let w of ways) for (const h of here) {
          // One change of a key that comes once, unless it goes on from the step before: then it is that change,
          // seen in two parts.
          const once = w.steps.map((s) => s.assumed).filter((x) => x?.once);
          const on = once.length === 1 && w.steps[0].assumed === once[0] && h.steps.at(-1)?.assumed?.key === once[0].key;
          if (once.some((x) => h.steps.some((s) => s.assumed?.key === x.key)) && !on) continue;
          if (on) w = { ...w, cost: w.cost - once[0].cost + COST.SAME_HIT };
          // What the HP is in the end: the closing number, else where the last change ended, else the last stop
          // (not known where the number was seen running on from it).
          const last = b < m ? undefined : e.slip ? va : end ?? (w.steps.length ? w.steps.at(-1).to : gap.ran ? null : va);
          add(at[b + 1][j], { cost: h.cost + gap.cost + e.cost + w.cost, tie: h.tie + w.tie, steps: [...h.steps, ...w.steps], left: [...h.left, ...w.left], stops: h.stops + (b < m ? 1 : 0), last, ...(e.slip ? { endSlip: true } : {}) });
        }
      }
    }
  }
  return at[m + 1][n].map((x) => ({ cost: x.cost, steps: x.steps, left: x.left, endSlip: Boolean(x.endSlip), last: x.last }));
}
