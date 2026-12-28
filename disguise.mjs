// A Zoroark under Illusion is shown as another Pokémon of its team: its plate, its messages and so the turn log name
// the Pokémon it is shown as, until a hit breaks the disguise. Once a game proves that a stay on the field was
// Zoroark's, that whole stay is written as Zoroark's, with `shownAs` naming what it was shown as, so that a move, a hit
// or a Speed is never credited to the Pokémon that was only shown.
//
//   creditDisguise(events, lex) -> the stays credited: [{ side, slot, species, shownAs, proof: 'broke' | 'move' }]
//
// `events` is one game's turn log, changed in place. Two things prove a stay:
//   'broke'  the "illusion wore off" line: the Pokémon of that side that was just hit is Zoroark;
//   'move'   with a Zoroark on that side's team (the preview or the team sheet), a move the shown Pokémon cannot learn
//            and Zoroark can. A move that another move called (Copycat, Metronome) or repeated (Instruct) proves nothing.
// What the parser made up at the break, where one Pokémon seemed to leave and another to come in, is taken out.

const id = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const isZoroark = (name) => /^Zoroark\b/.test(String(name ?? ''));
const CALLS = new Set(['copycat', 'metronome', 'sleeptalk', 'mirrormove', 'mefirst', 'assist', 'naturepower', 'instruct']);
// A Pokémon that takes another's moves for its own: what it uses says nothing of who it is.
const BORROWS = new Set(['transform', 'mimic', 'sketch']);
const madeUp = (e) => e.src === 'inferred' && /^(?:choose-screen diff|not on the next choose screen)/.test(e.raw ?? '');

export function creditDisguise(events, lex) {
  const credited = [];
  const match = events[0]?.type === 'match' ? events[0] : {};
  const byName = new Map(lex.allPokemon.map((p) => [p.name, p]));
  const onTeam = {
    opp: (match.oppPreview ?? []).filter(isZoroark)[0] ?? (/^Zoroark[\w-]*/m.exec(match.oppSheet ?? '') ?? [])[0] ?? null,
    you: (/^Zoroark[\w-]*/m.exec(match.yourTeam ?? '') ?? [])[0] ?? null,
  };
  // A stay is one place's: the Pokémon shown may itself stand beside its copy.
  const here = (e, slot) => !slot || !e.slot || e.slot === slot;
  const comesIn = (e, side, name, slot) => e.side === side && here(e, slot) && ((e.type === 'lead' && e.species === name) || (e.type === 'switch' && e.in === name));
  const leaves = (e, side, name, slot) => e.side === side && here(e, slot) && ((e.type === 'switch' && (e.out === name || (slot && e.slot === slot && e.in))) || (e.type === 'faint' && e.species === name && !madeUp(e)));
  const turnStart = (i) => { for (let k = i; k >= 0; k--) if (events[k].type === 'turn') return k; return 0; };
  const nextTurn = (i) => { for (let k = i + 1; k < events.length; k++) if (events[k].type === 'turn') return k; return events.length; };
  // Where the stay of `name` that holds line i began.
  function stayStart(i, side, name, slot) { for (let k = i; k >= 0; k--) if (comesIn(events[k], side, name, slot)) return k; return 0; }
  function stayEnd(i, side, name, slot) { for (let k = i + 1; k < events.length; k++) if (leaves(events[k], side, name, slot) || comesIn(events[k], side, name, slot)) return k; return events.length; }
  // The lines from `from` up to `to` that speak of `shown` on that side become Zoroark's.
  function rename(from, to, side, slot, shown, real) {
    // With the shown Pokémon itself in the other place, a line that names no place may be either's: it is left.
    const twin = events.slice(from, to).some((e) => (e.type === 'turn' ? Object.entries(e.active?.[side] ?? {}).some(([where, a]) => where !== slot && a?.species === shown) : e.side === side && e.slot && e.slot !== slot && [e.species, e.in].includes(shown)));
    for (let k = from; k < to; k++) {
      const e = events[k];
      if (e.type === 'turn') {
        for (const [where, a] of Object.entries(e.active?.[side] ?? {})) if (a?.species === shown && (!slot || where === slot)) { a.species = real; a.shownAs = shown; }
        continue;
      }
      if (e.type === 'field' && e.by?.side === side && e.by.species === shown) { e.by.species = real; continue; }
      if (e.side !== side || (slot && e.slot && e.slot !== slot) || (twin && !e.slot)) continue;
      if (e.type === 'switch' && e.in === shown) { e.in = real; e.shownAs = shown; } else if (e.type === 'switch' && e.out === shown) { e.out = real; e.shownAs = shown; } else if (e.species === shown) { e.species = real; e.shownAs = shown; }
    }
  }

  // ---------- the disguise broke ----------
  for (let r = 0; r < events.length; r++) {
    const e = events[r];
    if (e.type !== 'reveal' || e.ability !== 'Illusion' || !isZoroark(e.species) || !e.side) continue;
    const side = e.side, real = e.species, began = turnStart(r);
    const until0 = nextTurn(r), before = events[began], after = events[until0];
    const real1 = (x) => !madeUp(x);
    const said = new Set(); // every place something points at: "slot|shown"
    // The place where the next choose screen shows Zoroark and the one before showed another, with nobody sent in.
    for (const [where, a] of Object.entries(after?.active?.[side] ?? {})) {
      const was = before?.active?.[side]?.[where]?.species;
      const sentIn = events.slice(began, until0).some((x) => x.type === 'switch' && x.side === side && x.slot === where && real1(x));
      if (isZoroark(a?.species) && was && !isZoroark(was) && !sentIn) said.add(`${where}|${was}`);
    }
    // It stood in that place when the turn began or came in there since: a place the parser only guessed for a name
    // that came in after the break does not count.
    const stoodAt = (where, name) => before?.active?.[side]?.[where]?.species === name || events.slice(began, r).some((x) => x.type === 'switch' && x.side === side && x.slot === where && x.in === name && real1(x));
    // Knocked out in disguise: the shown Pokémon the parser found gone, with no knock-out line of its own.
    if (!said.size) for (let k = r + 1; k < until0; k++) { const x = events[k]; if (x.side === side && x.type === 'faint' && madeUp(x) && x.slot && !isZoroark(x.species) && stoodAt(x.slot, x.species)) said.add(`${x.slot}|${x.species}`); }
    // Else whoever of that side a move hit before the line, when that is one Pokémon only. Where no hit was tied to a
    // move, a plate that dropped after the other side's last move counts, and to 0 if Zoroark is knocked out here.
    const drops = events.slice(began + 1, r).filter((x) => x.type === 'hp' && x.side === side && x.slot);
    const lastMove = events.slice(0, r).findLastIndex((x, k) => k > began && x.type === 'move' && x.side !== side);
    const out = events.slice(r + 1, until0).some((x) => x.side === side && x.type === 'faint' && isZoroark(x.species));
    const tied = drops.filter((x) => x.cause === 'move');
    const hits = tied.length ? tied : drops.filter((x) => x.cause === 'unknown' && x.to < x.from && lastMove >= 0 && events.indexOf(x) > lastMove && (!out || x.to === 0));
    if (!said.size) for (const x of hits) { const was = isZoroark(x.species) ? before?.active?.[side]?.[x.slot]?.species : x.species; if (was && !isZoroark(was)) said.add(`${x.slot}|${was}`); }
    // Hit together with its partner: one that has a knock-out line under its own name was not the disguise.
    if (said.size > 1) for (const x of events.slice(r + 1, until0)) if (x.side === side && x.type === 'faint' && real1(x) && !isZoroark(x.species)) for (const where of ['left', 'right']) if (!x.slot || x.slot === where) said.delete(`${where}|${x.species}`);
    if (said.size !== 1) continue;
    const [slot, shown] = [...said][0].split('|');
    const hit = hits.filter((x) => x.slot === slot).at(-1) ?? null;
    // The parser may have put the change of name at the turn's start, as a switch nobody made.
    for (let k = r - 1; k >= began; k--) {
      const x = events[k];
      if (x.type === 'switch' && x.side === side && x.slot === slot && madeUp(x) && isZoroark(x.in) && (!x.out || x.out === shown)) { events.splice(k, 1); r -= 1; }
    }
    rename(stayStart(r, side, shown, slot), r, side, slot, shown, real);
    // After the line the parser saw one Pokémon vanish and another stand in its place.
    const until = nextTurn(r);
    const alive = Object.values(events[until]?.active?.[side] ?? {}).find((a) => isZoroark(a?.species));
    let stood = null; // the HP the made-up Zoroark was "found" at: where the hit really left it
    const others = [];
    for (let k = until - 1; k > r; k--) {
      const x = events[k];
      if (x.side !== side) continue;
      const ofShown = x.species === shown && (x.type === 'faint' || x.type === 'hp') && madeUp(x);
      const cameIn = x.type === 'switch' && isZoroark(x.in) && madeUp(x) && (!x.slot || x.slot === slot);
      const found = x.type === 'hp' && isZoroark(x.species) && x.raw === 'choose-screen diff' && x.cause === 'unknown';
      // "Zoroark fainted" after a hit that already took the shown one to 0 is the same knock-out said again.
      const again = x.type === 'hp' && isZoroark(x.species) && x.from == null && x.to === 0 && hit?.to === 0 && !alive;
      if (found) stood = x;
      if (ofShown || cameIn || found || again) events.splice(k, 1);
      else if (isZoroark(x.species) && x.type === 'hp') others.push(x);
      // Its knock-out is where it stood, whatever place the parser gave a name it had not seen come in.
      if (x.type === 'faint' && isZoroark(x.species)) x.slot = slot;
    }
    // Who comes in after the knock-out was placed with Zoroark's line in the wrong place: the next choose screen says where.
    const end = nextTurn(r);
    if (!alive) for (let k = r + 1; k < end; k++) {
      const x = events[k];
      if (x.type !== 'switch' || x.side !== side || !x.in || !x.slot) continue;
      const shownAt = Object.entries(events[end]?.active?.[side] ?? {}).filter(([, a]) => a?.species === x.in).map(([where]) => where);
      if (shownAt.length !== 1 || shownAt[0] === x.slot) continue;
      // Its lines up to that screen go with it.
      for (let n = k + 1; n < end; n++) if (events[n].side === side && events[n].species === x.in && events[n].slot === x.slot) events[n].slot = shownAt[0];
      x.slot = shownAt[0];
    }
    // The hit was written as a knock-out because the shown Pokémon was gone from the next choose screen.
    if (hit && hit.to === 0 && alive) {
      if (stood && !others.length) hit.to = stood.to;
      else { hit.to = null; hit.conf = 'unsure'; for (const x of others) if (x.from === 100 || x.from == null) { x.from = null; x.conf = 'unsure'; } }
    }
    credited.push({ side, slot, species: real, shownAs: shown, proof: 'broke' });
  }

  // ---------- a move the shown Pokémon cannot learn ----------
  const learns = (name, move) => {
    const p = byName.get(name);
    const forms = p ? lex.allPokemon.filter((q) => (q.baseSpecies ?? q.name) === (p.baseSpecies ?? p.name)) : [];
    return forms.some((q) => !q.moves || q.moves.includes(move));
  };
  for (let i = 0; i < events.length; i++) {
    const m = events[i];
    if (m.type !== 'move' || !onTeam[m.side] || m.shownAs || isZoroark(m.species) || m.conf === 'unsure' || !byName.get(m.species)?.moves) continue;
    const move = id(m.move), side = m.side, shown = m.species;
    if (!move || learns(shown, move)) continue;
    if ((byName.get(shown).abilities ?? []).includes('Imposter') || events.slice(0, i).some((x) => x.type === 'move' && x.side === side && x.species === shown && BORROWS.has(id(x.move)))) continue;
    // Which Zoroark: the one the team shows, or the form that learns the move where the preview does not say.
    const forms = onTeam[side] === 'Zoroark' ? ['Zoroark', 'Zoroark-Hisui'] : [onTeam[side]];
    const can = forms.filter((f) => byName.get(f)?.moves?.includes(move));
    if (!can.length) continue;
    const real = can.length === 1 ? can[0] : onTeam[side];
    // Called or repeated by another move, it is not its own. Read sure, or followed by the damage it did.
    const began = turnStart(i);
    const earlier = events.slice(began, i).filter((x) => x.type === 'move');
    if (earlier.some((x) => (x.side === side && x.species === shown) || CALLS.has(id(x.move)))) continue;
    const then = events.slice(i + 1).find((x) => x.type === 'move' || x.type === 'turn' || x.type === 'hp');
    if (m.conf !== 'sure' && !(then?.type === 'hp' && then.cause === 'move')) continue;
    // Their Zoroark stands elsewhere or has fainted: this one is not it.
    const slot = m.slot ?? null;
    const start = stayStart(i, side, shown, slot);
    const elsewhere = events.slice(0, i).some((x, k) => x.side === side && ((x.type === 'faint' && isZoroark(x.species)) || (comesIn(x, side, x.species ?? x.in) && isZoroark(x.species ?? x.in) && stayEnd(k, side, x.species ?? x.in, x.slot) > i)));
    if (elsewhere) continue;
    const end = stayEnd(i, side, shown, slot);
    rename(start, end < events.length && leaves(events[end], side, shown, slot) && !comesIn(events[end], side, shown, slot) ? end + 1 : end, side, slot, shown, real);
    credited.push({ side, slot, species: real, shownAs: shown, proof: 'move' });
  }
  return credited;
}
