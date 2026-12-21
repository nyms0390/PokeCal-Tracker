// Your own team from the game's team sheet (reader/team-screen.mjs reads its two tabs) -> a Showdown paste with
// exact stat points, as --team would give.
//   const teams = teamsFromReads(lex, reads);   // [{ t, sets: [{ species, ability, item, moves, nature, sp, unsure }] }]
//   teamPaste(team)                              // "Species @ Item\nAbility: …\nLevel: 50\nSPs: …\n… Nature\n- Move" × 6
// The names are zh-TW, snapped to catalog names through their aliases (lexicon.mjs), moves and ability among the
// species' own first. The 狀態 tab gives each stat's value and stat points, and the nature as which stat is raised
// and which lowered. The shown values must come out of the species' base stats with those stat points and that
// nature: that check settles a form the name doesn't (洛托姆 is every Rotom; the learnset then picks the one whose
// moves fit), and a stat point misread is taken from its value instead when only one fits.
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

// Reads of one tab showing: the same tab, each within SHOWING s of the one before.
const SHOWING = 10;
// A 狀態 showing goes with the 能力 showing nearest in time, if within PAIR s (you flip between the two tabs).
const PAIR = 60;

function showings(reads) {
  const out = [];
  for (const r of reads) {
    const last = out.at(-1);
    if (last && last.tab === r.tab && r.t != null && last.t != null && r.t - last.t <= SHOWING) { last.reads.push(r); last.t = r.t; }
    else out.push({ tab: r.tab, t: r.t ?? null, t0: r.t ?? null, reads: [r] });
  }
  return out;
}

// One 能力 showing -> per card: species (base name), ability, item, moves, each voted over the reads.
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

// A card's two tabs together -> a set. unsure lists what is left out of the paste.
function setOf(lex, a, s) {
  const unsure = [];
  if (!a.species) return { species: null, unsure: ['species'] };
  const arrows = s && s.up && s.down && s.up !== s.down ? NATURE[s.up][s.down] : s && !s.up && !s.down ? 'Serious' : null;
  // How many of the shown stats a form gives with the read stat points and a nature.
  const fitWith = (q, n) => STATS.filter((k) => s.stats[k].value != null && statOf(q, k, s.stats[k].sp ?? 0, n) === s.stats[k].value).length;
  // The form: every non-Mega form under this name; the one the shown stats fit, then the one whose ability and
  // moves fit. Forms the same in battle (same base stats and types: Maushold-Four, Tatsugiri's, Sinistcha's) are
  // one; a tie between forms that differ (Rotom's, by type) leaves the species unsure.
  const all = lex.allPokemon.filter((p) => (p.name === a.species || p.baseSpecies === a.species) && !/-Mega/.test(p.name));
  const same = (x, y) => JSON.stringify(x.baseStats) === JSON.stringify(y.baseStats) && JSON.stringify(x.types) === JSON.stringify(y.types);
  const forms = [];
  // The plain name first, so it stands for the forms like it.
  for (const p of [...all].sort((x, y) => (x.name === a.species ? -1 : y.name === a.species ? 1 : 0))) {
    const kin = forms.find((f) => same(f.p, p));
    if (kin) kin.alike.push(p); else forms.push({ p, alike: [p] });
  }
  const fits = (f) => (s ? Math.max(...NATURES.map((n) => fitWith(f.p, n))) : 0);
  const learns = (f) => Math.max(...f.alike.map((p) => a.moves.filter((m) => m && p.moves?.includes(id(m))).length + (a.ability && p.abilities?.includes(a.ability) ? 1 : 0)));
  const ranked = forms.sort((x, y) => fits(y) - fits(x) || learns(y) - learns(x));
  const p = ranked[0]?.p;
  const tied = ranked.filter((q) => fits(q) === fits(ranked[0]) && learns(q) === learns(ranked[0]));
  if (!p || tied.length > 1) unsure.push('species');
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
  if (s && !nature) unsure.push('nature');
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
  return { species, ability: a.ability, item: a.item, moves: a.moves, nature, sp, unsure };
}

// Every read of the team sheet's tabs -> one team per 能力 showing, with the 狀態 showing nearest it.
export function teamsFromReads(lex, reads) {
  const all = showings(reads);
  // Each 能力 showing is a team. Showings whose settled fields never disagree (flipping back, nothing changed; one
  // read may still differ or tie) are one group, and a field one of them left unsettled is taken from the others.
  const FIELDS = ['species', 'ability', 'item', 'moves.0', 'moves.1', 'moves.2', 'moves.3'];
  const get = (c, f) => (f.startsWith('moves.') ? c.moves[+f.slice(6)] : c[f]);
  const fits = (x, y) => x.every((c, i) => FIELDS.every((f) => get(c, f) == null || get(y[i], f) == null || get(c, f) === get(y[i], f)));
  const groups = [];
  const shown = all.filter((x) => x.tab === 'ability').map((a) => {
    const cards = abilityCards(lex, a);
    let g = groups.find((x) => x.members.every((m) => fits(m, cards)));
    if (!g) groups.push(g = { members: [], times: [] });
    g.members.push(cards); g.times.push(a.t0);
    return { t: a.t0, cards, group: g };
  });
  const filled = (a) => a.cards.map((c, i) => {
    const pick = (f) => get(c, f) ?? a.group.members.map((m) => get(m[i], f)).find((v) => v != null) ?? null;
    return { species: pick('species'), ability: pick('ability'), item: pick('item'), moves: [0, 1, 2, 3].map((j) => pick(`moves.${j}`)) };
  });
  // Each 狀態 showing goes with the group shown nearest it in time (within PAIR s); a showing takes the nearest of
  // its group's. So a 狀態 showing never gives its stat points to sets that changed since.
  const gap = (times, x) => Math.min(...times.filter((t) => t != null && x.t0 != null).map((t) => Math.abs(x.t0 - t)));
  const status = all.filter((x) => x.tab === 'status').map((x) => ({
    x, group: groups.filter((g) => gap(g.times, x) <= PAIR).sort((p, q) => gap(p.times, x) - gap(q.times, x))[0],
  }));
  const base = (x) => lex.allPokemon.find((p) => p.name === x.species)?.baseSpecies ?? x.species;
  return shown.map((a) => {
    const mine = status.filter((st) => st.group === a.group).sort((p, q) => gap([a.t], p.x) - gap([a.t], q.x))[0];
    const st = mine ? statusCards(mine.x) : null;
    const sets = filled(a).map((c, i) => setOf(lex, c, st?.[i] ?? null));
    // A team never holds a species twice: two cards read as one species are both in doubt.
    for (const x of sets) if (x.species && sets.filter((y) => y.species && base(y) === base(x)).length > 1 && !x.unsure.includes('species')) x.unsure.push('species');
    return { t: a.t, sets };
  });
}

// A team as a paste. A field the reads did not settle is left out (a set whose species is unsure, entirely), and
// the stat points only when every one of them fits its shown value.
export function teamPaste(team) {
  const ok = (s, f) => !s.unsure.includes(f);
  return team.sets.filter((s) => s.species && ok(s, 'species')).map((s) => [
    `${s.species}${s.item ? ` @ ${s.item}` : ''}`,
    ...(s.ability ? [`Ability: ${s.ability}`] : []),
    'Level: 50',
    // A set with stat points is taken as exact (review.mjs, as --team), where a missing item or ability means none:
    // so stat points only with the item and ability settled too.
    ...(s.sp && ['sp', 'nature', 'item', 'ability'].every((f) => ok(s, f)) ? [`SPs: ${STATS.filter((k) => s.sp[k]).map((k) => `${s.sp[k]} ${LABEL[k]}`).join(' / ') || '0 HP'}`] : []),
    ...(s.nature && ok(s, 'nature') ? [`${s.nature} Nature`] : []),
    ...s.moves.filter(Boolean).map((m) => `- ${m}`),
  ].join('\n')).join('\n\n');
}
