// Open team sheets (reader/sheet.mjs reads them off a broadcast) -> catalog names -> Showdown pastes.
//   const sheets = sheetsFromReads(lex, reads);  // one per player: { player, side, reads, sets: [{ species, ability, nature, moves, item, unsure }] }
//   sheetPaste(sheet)                             // "Species @ Item\nAbility: …\nLevel: 50\n… Nature\n- Move" × 6
//   assignSheets(sheets, seen)                    // which sheet is whose in one game, by the species each side used
// Every field is snapped to the nearest catalog name, compared on letters and digits only (the OCR drops spaces
// and reads ALL CAPS), within what the species can have: its abilities and its learnset. A field read too far
// from every name is kept as the nearest one and listed in `unsure`.
import { levenshtein } from './lexicon.mjs';

export const NATURES = ['Hardy', 'Lonely', 'Brave', 'Adamant', 'Naughty', 'Bold', 'Docile', 'Relaxed', 'Impish', 'Lax',
  'Timid', 'Hasty', 'Serious', 'Jolly', 'Naive', 'Modest', 'Mild', 'Quiet', 'Bashful', 'Rash',
  'Calm', 'Gentle', 'Sassy', 'Careful', 'Quirky'];

const key = (s) => String(s ?? '').normalize('NFKC').toLowerCase().replace(/[^a-z0-9]/g, '');

// -> { name, dist, sure }: the nearest name; sure when it is within a quarter of the text's length and no other
// name is as near.
export function snap(text, names) {
  const t = key(text);
  if (!t || !names.length) return { name: null, dist: Infinity, sure: false };
  let best = null, bd = Infinity, second = Infinity;
  for (const n of names) {
    const d = levenshtein(t, key(n));
    if (d < bd) { second = bd; bd = d; best = n; } else if (d < second) second = d;
  }
  return { name: best, dist: bd, sure: bd <= Math.max(1, Math.floor(t.length / 4)) && second > bd };
}

// "INDEEDEE (MALE)" -> Indeedee, "Indeedee (Female)" -> Indeedee-F, "ROTOM (WASH)" -> Rotom-Wash.
function speciesText(text) {
  const m = /^(.*?)\s*\(([^)]*)\)?\s*$/.exec(String(text ?? '').trim());
  if (!m) return [text];
  const [, base, form] = m;
  if (/^female$/i.test(form.trim())) return [`${base}-F`, base];
  if (/^male$/i.test(form.trim())) return [base];
  return [`${base}-${form}`, base];
}

function catalog(lex) {
  if (lex._sheet) return lex._sheet;
  const species = lex.pokemon.entries;
  const byName = new Map(species.map((e) => [e.name, e]));
  // The catalog may hold only a forme ("Floette-Eternal", the Champions Floette); the sheet and the battle text
  // name the base species. Same rule as lexicon.mjs.
  for (const e of species) if (e.baseSpecies && !byName.has(e.baseSpecies) && !/-Mega/.test(e.name)) byName.set(e.baseSpecies, e);
  const moveName = new Map(lex.moves.entries.map((m) => [m.id ?? key(m.name), m.name]));
  lex._sheet = {
    species, byName, moveName,
    speciesNames: [...byName.keys()],
    moves: lex.moves.entries.map((m) => m.name),
    items: lex.items.entries.map((i) => i.name),
    abilities: lex.abilities.entries.map((a) => a.name),
  };
  return lex._sheet;
}

// One read of a sheet (reader/sheet.mjs) -> catalog names.
export function snapRead(lex, read) {
  const c = catalog(lex);
  return read.mons.map((m) => {
    const unsure = [];
    const tries = speciesText(m.species).map((t) => snap(t, c.speciesNames));
    const sp = tries.find((s) => s.sure) ?? tries.sort((a, b) => a.dist - b.dist)[0];
    if (!sp.sure) unsure.push('species');
    const entry = c.byName.get(sp.name);
    const learn = (entry?.moves ?? []).map((id) => c.moveName.get(id)).filter(Boolean);
    const field = (name, text, names, wider) => {
      let s = snap(text, names);
      // Outside the species' own list only an exact reading counts: a misread there is often another real name.
      if (!s.sure && wider) { const w = snap(text, wider); if (w.sure && w.dist === 0) s = w; }
      if (!s.sure) unsure.push(name);
      return s.name;
    };
    return {
      species: sp.name,
      ability: field('ability', m.ability, entry?.abilities?.length ? entry.abilities : c.abilities, c.abilities),
      nature: field('nature', m.nature, NATURES),
      moves: m.moves.map((t, i) => field(`move${i + 1}`, t, learn.length ? learn : c.moves, c.moves)),
      item: field('item', m.item, c.items),
      unsure,
    };
  });
}

const mode = (xs) => {
  const n = new Map();
  for (const x of xs) if (x != null) n.set(x, (n.get(x) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
};
const FIELDS = ['species', 'ability', 'nature', 'move1', 'move2', 'move3', 'move4', 'item'];
const valueOf = (set, f) => (f.startsWith('move') ? set.moves[+f.slice(4) - 1] : set[f]);
// Reads of one showing: the same half of the picture, each within SHOWING s of the one before (the reader reads
// a showing every 2 s). Cards are merged by position within a showing, where they cannot move.
const SHOWING = 10;
// Cards of two reads of one showing that must name the same species, in place (a misread may change one or two).
const SAME_CARDS = 4;
const speciesKey = (sets) => sets.map((s) => s.species).sort().join('|');

function mergeCards(snapped) {
  return snapped[0].map((_, i) => {
    const all = snapped.map((s) => s[i]).filter(Boolean);
    const vote = (cards, f) => {
      const sure = cards.filter((c) => !c.unsure.includes(f));
      return { value: mode((sure.length ? sure : cards).map((c) => valueOf(c, f))), sure: sure.length > 0 };
    };
    const sp = vote(all, 'species');
    const cards = all.filter((c) => c.species === sp.value);
    const set = { species: sp.value, ability: null, nature: null, moves: [], item: null, unsure: sp.sure ? [] : ['species'] };
    for (const f of FIELDS.slice(1)) {
      const v = vote(cards, f);
      if (f.startsWith('move')) set.moves.push(v.value); else set[f] = v.value;
      if (!v.sure) set.unsure.push(f);
    }
    return set;
  });
}

// Every read of every sheet -> one sheet per team. Reads are first grouped into showings and merged card by card:
// the species most reads were sure of wins, then each other field is voted among the reads that gave that
// species, counting only the reads sure of that field when there are any; a field stays unsure when no read
// behind the winning value was sure of it. Showings of the exact same six species (a sheet shown again before a
// later game) are then one sheet, their cards matched by species. Player names are not compared: two names can
// read a letter apart, and a name can read empty. Two different teams stay two sheets however many species
// they share.
export function sheetsFromReads(lex, reads) {
  const showings = [];
  for (const r of reads) {
    const snapped = snapRead(lex, r);
    const last = showings.at(-1);
    // The next player's sheet can come up on the same half: the cards must mostly name the same species too.
    const near = last && last.side === r.side && r.t != null && last.t != null && r.t - last.t <= SHOWING
      && snapped.filter((c, i) => c.species === last.snapped[0][i]?.species).length >= SAME_CARDS;
    if (near) { last.reads.push(r); last.snapped.push(snapped); last.t = r.t; } else showings.push({ side: r.side, t: r.t ?? null, reads: [r], snapped: [snapped] });
  }
  const merged = showings.map((sh) => ({ side: sh.side, t: sh.t, reads: sh.reads, sets: mergeCards(sh.snapped) }));
  const sheets = [];
  for (const sh of merged) {
    const same = sheets.find((x) => !x.sets.some((s) => s.unsure.includes('species')) && !sh.sets.some((s) => s.unsure.includes('species'))
      && speciesKey(x.sets) === speciesKey(sh.sets));
    if (!same) { sheets.push({ ...sh, reads: [...sh.reads], showings: [sh] }); continue; }
    same.showings.push(sh);
    same.reads.push(...sh.reads);
    same.sets = same.sets.map((s) => mergeShowings(same.showings, s.species));
  }
  return sheets.map((g) => ({ player: mode(g.reads.map((r) => String(r.player ?? '').trim()).filter(Boolean)) ?? '', side: g.side, reads: g.reads.length,
    t: g.reads[0].t ?? null, sets: g.sets }));
}

// One species' card across showings of the same sheet: each showing's merged card is one vote.
function mergeShowings(showings, species) {
  const cards = showings.map((sh) => sh.sets.find((x) => x.species === species));
  return mergeCards(cards.map((c) => [c]))[0];
}

// A sheet as a Showdown paste. No EVs line: the sheet does not show stat points. A field no read of the sheet was
// sure of is left out (a set whose species is unsure, entirely), so a misread never stands in for what was shown.
export function sheetPaste(sheet) {
  const ok = (s, f) => !s.unsure.includes(f);
  return sheet.sets.filter((s) => s.species && ok(s, 'species')).map((s) => [
    `${s.species}${s.item && ok(s, 'item') ? ` @ ${s.item}` : ''}`,
    ...(s.ability && ok(s, 'ability') ? [`Ability: ${s.ability}`] : []),
    'Level: 50',
    ...(s.nature && ok(s, 'nature') ? [`${s.nature} Nature`] : []),
    ...s.moves.filter((m, i) => m && ok(s, `move${i + 1}`)).map((m) => `- ${m}`),
  ].join('\n')).join('\n\n');
}

// Which sheet belongs to which side of a game. Both sides are placed together: the pair of sheets (or none) whose
// species match the most Pokémon each side used (base species, so Megas and forms count); among equals, the pair
// whose sheets claim fewer of the Pokémon the other side used. A sheet goes to a side only if it holds every
// species that side used (one may be missing once the side used four, for a misread name), so a sheet from
// another match in the same recording is not placed for a shared Incineroar. Two teams often share a species,
// so one side alone can't decide.
// seen: { you: [species], opp: [species] } as used in the game; base(name) -> its base species.
export function assignSheets(sheets, seen, base = (n) => n) {
  const used = { you: new Set((seen.you ?? []).map(base)), opp: new Set((seen.opp ?? []).map(base)) };
  const other = { you: 'opp', opp: 'you' };
  const fit = (sheet, side) => {
    const sp = new Set(sheet.sets.map((s) => base(s.species)));
    const mine = [...used[side]].filter((x) => sp.has(x)).length;
    const missing = used[side].size - mine;
    const theirs = [...used[other[side]]].filter((x) => sp.has(x) && !used[side].has(x)).length;
    return mine && missing <= (used[side].size >= 4 ? 1 : 0) ? { mine, theirs } : null;
  };
  let best = { you: null, opp: null }, bestMine = 0, bestTheirs = 0;
  const options = [null, ...sheets];
  for (const opp of options) for (const you of options) {
    if (opp && opp === you) continue;
    const a = opp ? fit(opp, 'opp') : { mine: 0, theirs: 0 }, b = you ? fit(you, 'you') : { mine: 0, theirs: 0 };
    if (!a || !b) continue;
    const mine = a.mine + b.mine, theirs = a.theirs + b.theirs;
    if (mine > bestMine || (mine === bestMine && mine > 0 && theirs < bestTheirs)) { best = { you, opp }; bestMine = mine; bestTheirs = theirs; }
  }
  return best;
}
