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
      if (!s.sure && wider) { const w = snap(text, wider); if (w.sure) s = w; }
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

const playerKey = (s) => key(s).replace(/[0-9]/g, '');
const mode = (xs) => {
  const n = new Map();
  for (const x of xs) if (x != null) n.set(x, (n.get(x) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
};

// Every read of every sheet -> one sheet per player. Reads of the same player (same name, letters only, within
// two edits) are merged field by field, the most common value winning; a field is unsure only if every read of
// it was.
export function sheetsFromReads(lex, reads) {
  const groups = [];
  for (const r of reads) {
    const k = playerKey(r.player);
    const g = groups.find((x) => (k && x.key && levenshtein(k, x.key) <= 2) || (!k && !x.key && x.side === r.side));
    if (g) g.reads.push(r);
    else groups.push({ key: k, side: r.side, reads: [r] });
  }
  return groups.map((g) => {
    const snapped = g.reads.map((r) => snapRead(lex, r));
    const sets = snapped[0].map((_, i) => {
      const all = snapped.map((s) => s[i]);
      const pick = (f) => mode(all.map((s) => s[f]));
      const sure = (f) => all.some((s) => !s.unsure.includes(f));
      const set = { species: pick('species'), ability: pick('ability'), nature: pick('nature'),
        moves: [0, 1, 2, 3].map((j) => mode(all.map((s) => s.moves[j]))), item: pick('item') };
      set.unsure = ['species', 'ability', 'nature', 'move1', 'move2', 'move3', 'move4', 'item'].filter((f) => !sure(f));
      return set;
    });
    return { player: mode(g.reads.map((r) => r.player.trim()).filter(Boolean)) ?? '', side: g.side, reads: g.reads.length, t: g.reads[0].t ?? null, sets };
  });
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
// whose sheets claim fewer of the Pokémon the other side used. A sheet goes to a side only if that side used at
// least one of its species. Two teams often share a species (Incineroar), so one side alone can't decide.
// seen: { you: [species], opp: [species] } as used in the game; base(name) -> its base species.
export function assignSheets(sheets, seen, base = (n) => n) {
  const used = { you: new Set((seen.you ?? []).map(base)), opp: new Set((seen.opp ?? []).map(base)) };
  const other = { you: 'opp', opp: 'you' };
  const fit = (sheet, side) => {
    const sp = new Set(sheet.sets.map((s) => base(s.species)));
    const mine = [...used[side]].filter((x) => sp.has(x)).length;
    const theirs = [...used[other[side]]].filter((x) => sp.has(x) && !used[side].has(x)).length;
    return mine ? { mine, theirs } : null;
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
