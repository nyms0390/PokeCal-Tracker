// Your own team from the game's team sheet (reader/team-screen.mjs reads its two tabs) -> a Showdown paste with
// exact stat points, as --team would give.
//   const teams = teamsFromReads(lex, reads);   // [{ t, tabs, sets: [{ species, ability, item, moves, nature, sp, unsure }] }]
//   teamPaste(team)                              // "Species @ Item\nAbility: …\nLevel: 50\nSPs: …\n… Nature\n- Move" × 6
// The names are zh-TW, snapped to catalog names through their aliases (lexicon.mjs), moves and ability among the
// species' own first. The 狀態 tab gives each stat's value and stat points, and the nature as which stat is raised
// and which lowered. The shown values must come out of the species' base stats with those stat points and that
// nature: that check settles a form the name doesn't (洛托姆 is every Rotom; the learnset then picks the one whose
// moves fit), and a stat point misread is taken from its value instead when only one fits. Forms that neither the stats
// nor the moves tell apart are told by the card's picture, when the reader matched it (米立龍 is each Tatsugiri).
import { calculateStat } from 'pokecal/src/engine/stats.js';
import { match } from './lexicon.mjs';

const STATS = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'];
const LABEL = { hp: 'HP', atk: 'Atk', def: 'Def', spa: 'SpA', spd: 'SpD', spe: 'Spe' };
const NATURE = {
  atk: { def: 'Lonely', spa: 'Adamant', spd: 'Naughty', spe: 'Brave' }, def: { atk: 'Bold', spa: 'Impish', spd: 'Lax', spe: 'Relaxed' },
  spa: { atk: 'Modest', def: 'Mild', spd: 'Rash', spe: 'Quiet' }, spd: { atk: 'Calm', def: 'Gentle', spa: 'Careful', spe: 'Sassy' },
  spe: { atk: 'Timid', def: 'Hasty', spa: 'Jolly', spd: 'Naive' },
};
// The recogniser's lookalikes in these names: 丫 for the Y of a Mega Stone, simplified for traditional forms.
const FIX = { 丫: 'Y', 喷: '噴', 带: '帶', 龙: '龍', 弹: '彈', 击: '擊', 护: '護', 气: '氣' };
const clean = (s) => String(s ?? '').replace(/[丫喷带龙弹击护气]/g, (c) => FIX[c]).trim();
const id = (n) => String(n).toLowerCase().replace(/[^a-z0-9]/g, '');
const num = (s) => { const d = String(s ?? '').replace(/\D/g, ''); return d ? +d : null; };
// The reading most reads agree on; a tie settles nothing (a short showing gives two reads, and the first is not
// more likely right than the second).
const mode = (xs) => {
  const n = new Map();
  for (const x of xs) if (x != null) n.set(x, (n.get(x) ?? 0) + 1);
  const [first, second] = [...n].sort((a, b) => b[1] - a[1]);
  return first && !(second && second[1] === first[1]) ? first[0] : null;
};
// A name read close enough: exact or one off (match()'s 'sure' and 'likely').
const near = (m) => m && m.conf !== 'unsure';

// Reads of one tab showing, within one visit to the menu: a run of reads of the same tab, with no read of the other
// tab between them. A tab held open is read again every 20 s (track.mjs), and those reads join its vote.
// One visit to the team menu: tab reads each within MENU_VISIT s of the one before (you flip between the two tabs).
export const MENU_VISIT = 60;
// Whether two reads of one tab clearly show different teams: at most one card has the same name (能力) or HP (狀態), as
// read. A misread leaves more than that alike.
const ALIKE = 1;
export const otherTeam = (a, b) => a.mons.filter((m, i) => {
  const of = (x) => (a.tab === 'ability' ? clean(x?.species) : num(x?.stats?.hp?.value));
  return of(m) && of(m) === of(b.mons[i]);
}).length <= ALIKE;

function showings(reads) {
  const out = [];
  for (const r of reads) {
    const last = out.at(-1);
    if (last && last.tab === r.tab) { last.reads.push(r); last.t = r.t; }
    else out.push({ tab: r.tab, t: r.t ?? null, t0: r.t ?? null, reads: [r] });
  }
  return out;
}

// One 能力 showing -> per card: species (base name), ability, item, moves, each voted over the reads; `name`: the name
// as the card shows it.
function abilityCards(lex, sh) {
  return [0, 1, 2, 3, 4, 5].map((i) => {
    const cards = sh.reads.map((r) => r.mons[i]).filter(Boolean);
    const sp = mode(cards.map((c) => { const m = match(lex.pokemon, clean(c.species)); return near(m) ? m.name : null; }));
    const entry = lex.allPokemon.find((p) => p.name === sp) ?? lex.pokemon.entries.find((p) => p.baseSpecies === sp);
    const learn = (entry?.moves ?? []);
    const moveNames = lex.moves.entries.filter((m) => learn.includes(m.id ?? id(m.name))).map((m) => m.name);
    const field = (pick, tab, prefer) => mode(cards.map((c) => { const m = match(tab, clean(pick(c)), { prefer }); return near(m) ? m.name : null; }));
    // The ability is one of the species' own two or three: a read missing glyphs (糙皮 for 粗糙皮膚) still names the one
    // it shares the most glyphs with, at least two and more than with any other.
    const own = (entry?.abilities ?? []).map((name) => ({ name, zh: lex.abilities.entries.find((e) => e.name === name)?.aliases ?? [] }));
    const partial = (text) => {
      const glyphs = new Set(clean(text));
      const shared = own.map((o) => ({ name: o.name, n: Math.max(0, ...o.zh.map((z) => [...new Set(z)].filter((g) => glyphs.has(g)).length)) }))
        .sort((a, b) => b.n - a.n);
      return shared[0] && shared[0].n >= 2 && (shared[1]?.n ?? 0) < shared[0].n ? shared[0].name : null;
    };
    return {
      species: sp,
      name: mode(cards.map((c) => clean(c.species) || null)),
      ability: field((c) => c.ability, lex.abilities, entry?.abilities ?? [])
        ?? mode(cards.map((c) => partial(c.ability))),
      item: field((c) => c.item, lex.items, []),
      moves: [0, 1, 2, 3].map((j) => field((c) => c.moves[j], lex.moves, moveNames)),
    };
  });
}

// One 狀態 showing -> per card: value and stat points per stat, raised and lowered stat, each voted.
function statusCards(sh) {
  return [0, 1, 2, 3, 4, 5].map((i) => {
    const cards = sh.reads.map((r) => r.mons[i]).filter(Boolean);
    const stats = Object.fromEntries(STATS.map((k) => [k, {
      value: mode(cards.map((c) => num(c.stats?.[k]?.value))),
      sp: mode(cards.map((c) => { const v = num(c.stats?.[k]?.sp); return v != null && v <= 32 ? v : null; })),
    }]));
    return { stats, up: mode(cards.map((c) => c.up)), down: mode(cards.map((c) => c.down)) };
  });
}

// Every nature once: the 20 that raise one stat and lower another, and one neutral (they all give the same stats).
const NATURES = [...Object.values(NATURE).flatMap((o) => Object.values(o)), 'Serious'];
const statOf = (p, k, sp, nature) => calculateStat({ base: p.baseStats[k], stat: k, sp, nature });

// A card's two tabs together -> a set. unsure lists what is left out of the paste. a.icon: the Pokémon the card's
// picture shows, as the reader matched it (a catalog name), or null. a.name: the name as the card shows it.
function setOf(lex, a0, s) {
  const unsure = [];
  // The card shows a Pokémon's nickname where it has one, and a nickname says nothing about the species (it can even
  // be another Pokémon's name). The picture does: its Pokémon is the card's when the name is no Pokémon's, or when what
  // is read (the ability, the six stats) is that Pokémon's and not the named one's. On a card without a Pokémon's name
  // the ability is read with no help from the picture (abilityCards knows no species there), so it counts on its own. A picture is matched, not
  // read, so it never stands alone: without an ability or stats that back it the species stays unsure.
  const baseOf = (name) => lex.allPokemon.find((p) => p.name === name)?.baseSpecies ?? name;
  const formsOf = (name) => lex.allPokemon.filter((p) => (p.name === name || p.baseSpecies === name) && !/-Mega/.test(p.name));
  const backs = (name) => formsOf(name).some((p) => (a0.ability && p.abilities?.includes(a0.ability))
    || (s && NATURES.some((n) => STATS.every((k) => s.stats[k].value != null && statOf(p, k, s.stats[k].sp ?? 0, n) === s.stats[k].value))));
  const pictured = a0.icon ? baseOf(a0.icon) : null;
  const byPicture = Boolean(pictured) && (!a0.species || (pictured !== baseOf(a0.species) && !backs(a0.species) && backs(pictured)));
  const a = byPicture ? { ...a0, species: pictured } : a0;
  if (!a.species) return { species: null, unsure: ['species'] };
  if (byPicture && !backs(pictured)) unsure.push('species');
  // The name is a nickname unless it reads as the pictured Pokémon's own name with a glyph or two wrong.
  const read = byPicture && a.name ? match(lex.pokemon, a.name) : null;
  const nickname = byPicture && a.name && !(read && baseOf(read.name) === pictured) ? a.name : null;
  const arrows = s && s.up && s.down && s.up !== s.down ? NATURE[s.up][s.down] : s && !s.up && !s.down ? 'Serious' : null;
  // How many of the shown stats a form gives with the read stat points and a nature.
  const fitWith = (q, n) => STATS.filter((k) => s.stats[k].value != null && statOf(q, k, s.stats[k].sp ?? 0, n) === s.stats[k].value).length;
  // The form: every non-Mega form under this name; the one the shown stats fit, then the one whose ability and
  // moves fit, then the one in the card's picture. Forms with the same base stats and types (Maushold-Four,
  // Tatsugiri's, Sinistcha's) are weighed as one; a tie between forms that differ (Tauros's breeds, by type) leaves
  // the species unsure.
  const all = formsOf(a.species);
  const same = (x, y) => JSON.stringify(x.baseStats) === JSON.stringify(y.baseStats) && JSON.stringify(x.types) === JSON.stringify(y.types);
  const forms = [];
  // The plain name first, so it stands for the forms like it.
  for (const p of [...all].sort((x, y) => (x.name === a.species ? -1 : y.name === a.species ? 1 : 0))) {
    const kin = forms.find((f) => same(f.p, p));
    if (kin) kin.alike.push(p); else forms.push({ p, alike: [p] });
  }
  const fits = (f) => (s ? Math.max(...NATURES.map((n) => fitWith(f.p, n))) : 0);
  const learnsAs = (p) => a.moves.filter((m) => m && p.moves?.includes(id(m))).length + (a.ability && p.abilities?.includes(a.ability) ? 1 : 0);
  const learns = (f) => Math.max(...f.alike.map(learnsAs));
  // The form the card's picture shows, when it is one of this name's: it settles what the stats, the ability and the
  // moves leave open, and never overrules them (they are read exactly; a picture is matched).
  const pic = all.find((q) => q.name === a.icon) ?? null;
  const shown = (f) => (pic && f.alike.includes(pic) ? 1 : 0);
  const ranked = forms.sort((x, y) => fits(y) - fits(x) || learns(y) - learns(x) || shown(y) - shown(x));
  const tied = ranked.filter((q) => fits(q) === fits(ranked[0]) && learns(q) === learns(ranked[0]) && shown(q) === shown(ranked[0]));
  if ((!ranked[0] || tied.length > 1) && !unsure.includes('species')) unsure.push('species');
  // Among forms the same in battle: the one whose ability and moves fit best, then the one in the picture, then the
  // plain name.
  const p = ranked[0] && [...ranked[0].alike].sort((x, y) => learnsAs(y) - learnsAs(x) || (y === pic) - (x === pic))[0];
  const species = p?.name ?? a.species;
  // The nature: the arrows, checked against the stats. The one nature the stats fit best (all six, or five with
  // one stat misread) wins over arrows missed or misread; arrows the stats don't single out are kept only if they
  // fit as well as any.
  let nature = arrows;
  if (s && p) {
    const score = new Map(NATURES.map((n) => [n, fitWith(p, n)]));
    const best = Math.max(...score.values());
    const top = NATURES.filter((n) => score.get(n) === best);
    if (top.length === 1 && best >= 5) nature = top[0];
    else if (!top.includes(arrows)) nature = null;
  }
  if (s?.clash?.nature) nature = null;
  if (s && !nature) unsure.push('nature');
  if (s?.clash?.sp && nature) unsure.push('sp');
  let sp = null;
  if (s && nature && p) {
    sp = {};
    for (const k of STATS) {
      const { value, sp: read } = s.stats[k];
      if (value != null && read != null && statOf(p, k, read, nature) === value) { sp[k] = read; continue; }
      // A stat point not read is taken from its stat when exactly one amount gives it. A stat point and a stat that
      // disagree are not settled: either could be the misread one.
      const from = value == null || read != null ? [] : [...Array(33).keys()].filter((v) => statOf(p, k, v, nature) === value);
      if (from.length === 1) sp[k] = from[0];
      else { sp[k] = read ?? 0; if (!unsure.includes('sp')) unsure.push('sp'); }
    }
    if (Object.values(sp).reduce((x, y) => x + y, 0) > 66 && !unsure.includes('sp')) unsure.push('sp');
  }
  if (!a.ability) unsure.push('ability');
  if (!a.item) unsure.push('item');
  a.moves.forEach((m, j) => { if (!m) unsure.push(`move${j + 1}`); });
  return { species, ...(nickname ? { nickname } : {}), ability: a.ability, item: a.item, moves: a.moves, nature, sp, unsure };
}

// Another team of the menu came on screen between two reads of one tab: at least three cards were read in both, and at
// most one of them is the same.
const ENOUGH = 3;
const cardOf = (tab, x) => (tab === 'ability' ? clean(x?.species) : num(x?.stats?.hp?.value));
const told = (r) => r.mons.filter((m) => cardOf(r.tab, m)).length;
const swiped = (a, b) => a.mons.filter((m, i) => cardOf(a.tab, m) && cardOf(a.tab, b.mons[i])).length >= ENOUGH && otherTeam(a, b);

// The visits to the team menu, in time: { t0, t, reads }. Looking through several teams, each is a visit of its own.
function visitsOf(reads) {
  // One visit to the team menu: reads (either tab) each within MENU_VISIT s of the one before. Its 能力 and 狀態 tabs are
  // one team. Each showing of a tab is voted on its own; where two showings of the visit settle a card's field
  // differently (a misread, or sets edited in between), that field is not settled: a card's stat points are never
  // taken from a 狀態 showing that disagrees with another, and nothing carries over from one visit to the next.
  const visits = [];
  for (const r of [...reads].sort((a, b) => (a.t ?? 0) - (b.t ?? 0))) {
    // Compared with the last read of the tab that had enough cards to tell: a half-read one says nothing either way.
    const last = visits.at(-1), before = last?.reads.findLast((x) => x.tab === r.tab && told(x) >= ENOUGH);
    if (last && r.t != null && last.t != null && r.t - last.t <= MENU_VISIT && !(before && swiped(before, r))) { last.reads.push(r); last.t = r.t; }
    else visits.push({ t0: r.t ?? null, t: r.t ?? null, reads: [r] });
  }
  return visits;
}
const tabsOf = (v) => ['ability', 'status'].filter((tab) => v.reads.some((r) => r.tab === tab));

// The last visit to the team menu: when it began and which tabs were read. Null when there was none.
export function lastVisit(reads) {
  const v = visitsOf(reads).at(-1);
  return v ? { t: v.t0, tabs: tabsOf(v) } : null;
}

// Every read of the team sheet's tabs -> one team per visit to the menu that showed the 能力 tab.
export function teamsFromReads(lex, reads) {
  // The one value the showings settled, null when none did, CLASH when they disagree. A value the last two of them agree
  // on stands whatever came before: shown again after an edit or a misread, the tab says which it is.
  const CLASH = Symbol('clash');
  const agreed = (vs) => { const read = vs.filter((v) => v != null); return !read.length ? null : read.length === 1 || read.at(-1) === read.at(-2) ? read.at(-1) : CLASH; };
  const plain = (v) => (v === CLASH ? null : v);
  const base = (x) => lex.allPokemon.find((p) => p.name === x.species)?.baseSpecies ?? x.species;
  return visitsOf(reads).flatMap((v) => {
    const shows = showings(v.reads);
    // The picture is on both tabs: what every showing of the visit that matched it agrees on.
    const icons = [0, 1, 2, 3, 4, 5].map((i) => plain(agreed(shows.map((x) => mode(x.reads.map((r) => r.mons[i]?.icon?.species ?? null))))));
    const ab = shows.filter((x) => x.tab === 'ability').map((x) => abilityCards(lex, x));
    if (!ab.length) return [];
    const st = shows.filter((x) => x.tab === 'status').map(statusCards);
    const sets = [0, 1, 2, 3, 4, 5].map((i) => {
      const field = (pick) => plain(agreed(ab.map((c) => pick(c[i]))));
      const card = { species: field((c) => c.species), name: field((c) => c.name), ability: field((c) => c.ability), item: field((c) => c.item), moves: [0, 1, 2, 3].map((j) => field((c) => c.moves[j])) };
      let status = null;
      if (st.length) {
        const stats = Object.fromEntries(STATS.map((k) => [k, { value: agreed(st.map((c) => c[i].stats[k].value)), sp: agreed(st.map((c) => c[i].stats[k].sp)) }]));
        // No arrow is a reading too (a neutral nature): showings that differ in their arrows disagree on the nature.
        const arrows = agreed(st.map((c) => `${c[i].up}/${c[i].down}`));
        const [up, down] = arrows === CLASH ? [null, null] : arrows.split('/').map((x) => (x === 'null' ? null : x));
        status = {
          stats: Object.fromEntries(STATS.map((k) => [k, { value: plain(stats[k].value), sp: plain(stats[k].sp) }])),
          up, down,
          // A stat or stat point the showings disagree on is never worked out from another number.
          clash: { sp: STATS.some((k) => stats[k].value === CLASH || stats[k].sp === CLASH), nature: arrows === CLASH },
        };
      }
      return setOf(lex, { ...card, icon: icons[i] }, status);
    });
    // A team never holds a species twice: two cards read as one species are both in doubt.
    for (const x of sets) if (x.species && sets.filter((y) => y.species && base(y) === base(x)).length > 1 && !x.unsure.includes('species')) x.unsure.push('species');
    return [{ t: v.t0, tabs: tabsOf(v), sets }];
  });
}

const spsOf = (sp) => STATS.filter((k) => sp[k]).map((k) => `${sp[k]} ${LABEL[k]}`).join(' / ') || '0 HP';

// A team as the waiting view shows it (ui/team-view.mjs): each card's fields as read, null where the reads did not
// settle one, and in `unsure` the names of those.
export const teamCards = (team) => team.sets.map((s) => {
  const settled = (f) => s[f] && !s.unsure.includes(f);
  return { species: s.species ?? null, ...(s.nickname ? { nickname: s.nickname } : {}), item: s.item ?? null, ability: s.ability ?? null, nature: settled('nature') ? s.nature : null, sps: settled('sp') ? spsOf(s.sp) : null, moves: (s.moves ?? []).filter(Boolean), unsure: s.unsure };
});

// A team as a paste. A field the reads did not settle is left out (a set whose species is unsure, entirely), and
// the stat points only when every one of them fits its shown value.
export function teamPaste(team) {
  const ok = (s, f) => !s.unsure.includes(f);
  return team.sets.filter((s) => s.species && ok(s, 'species')).map((s) => [
    // A nickname as the header of a paste has it: review.mjs and the parser's --team know the Pokémon by it.
    `${s.nickname ? `${s.nickname} (${s.species})` : s.species}${s.item ? ` @ ${s.item}` : ''}`,
    ...(s.ability ? [`Ability: ${s.ability}`] : []),
    'Level: 50',
    // A set with stat points is taken as exact (review.mjs, as --team), where a missing item or ability means none:
    // so stat points only with the item and ability settled too.
    ...(s.sp && ['sp', 'nature', 'item', 'ability'].every((f) => ok(s, f)) ? [`SPs: ${spsOf(s.sp)}`] : []),
    ...(s.nature && ok(s, 'nature') ? [`${s.nature} Nature`] : []),
    ...s.moves.filter(Boolean).map((m) => `- ${m}`),
  ].join('\n')).join('\n\n');
}
