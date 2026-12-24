#!/usr/bin/env node
// Match review: reads a turn log (docs/battle-tracker.md "Turn log format") and checks it with
// PokéCal's engine. For each opposing Pokémon it tests every listed Smogon spread and NCP set
// against what happened: who moved first, the damage it dealt, and the damage it took. The
// result is a Markdown review plus, with --json, the raw checks.
//
// Usage: node review.mjs <turn-log.jsonl> [review.md] [--team <paste file>] [--json <out.json>]
//
// --team is your team as a Showdown paste (PokéCal Teams export). Without it, each of your
// Pokémon gets the most used listed spread whose HP matches the max HP the game showed, and
// the review says so.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createStrategyContext, sideState, survivalEndureSource } from 'pokecal/src/data/strategy-tools.js';
import { parseUsageSpread } from 'pokecal/src/data/usage-defaults.js';
import { calculateDamage } from 'pokecal/src/engine/damage.js';
import { createField } from 'pokecal/src/engine/field.js';
import { finalSpeed } from 'pokecal/src/engine/speed.js';
import { calculateStat } from 'pokecal/src/engine/stats.js';
import { normalizeId } from 'pokecal/src/identifiers.js';
import { POKECAL_DIR } from './pokecal.mjs';
import { searchSpreads, SP_MAX, STAT_KEYS } from './spread-search.mjs';

const CONSUMABLE = /berry|herb|seed|sash|gem|booster|balloon/i;
// Moves that use another move, so what follows them in that turn was not picked by the Pokémon.
const CALLS_A_MOVE = new Set(['assist', 'copycat', 'mefirst', 'metronome', 'mirrormove', 'naturepower', 'sleeptalk']);
// Moves after which a Pokémon's item is not the one it came with: its user's, and its target's.
const CHANGES_OWN_ITEM = new Set(['trick', 'switcheroo', 'thief', 'covet', 'bestow', 'fling']);
const CHANGES_TARGET_ITEM = new Set(['trick', 'switcheroo', 'thief', 'covet', 'bestow', 'knockoff', 'corrosivegas']);
const MIN_ITEM_PERCENT = 2;
const MAX_SPREADS = 14;
const ASSUMED_NOTE = ' (uses an assumed set for your Pokémon, so it does not count)';

export function loadContext() {
  const dir = pathToFileURL(join(POKECAL_DIR, 'public/mcp-catalogs/'));
  const load = (name) => {
    const json = JSON.parse(readFileSync(new URL(`${name}.json`, dir), 'utf8'));
    return Array.isArray(json) ? json : Object.values(json)[0];
  };
  return createStrategyContext({ pokemon: load('pokemon'), moves: load('moves'), items: load('items'), abilities: load('abilities') });
}

// ---------- candidate sets ----------

const isMega = (entry) => /-Mega(?:-|$)/.test(entry?.name ?? '');

// The stone a Mega form comes from: its item, whatever else is listed for the species.
export function megaStone(ctx, species) {
  const entry = entryOf(ctx, species);
  if (!isMega(entry)) return null;
  return [...new Set(ctx.itemLookup.values())].find((i) => Object.values(i.megaStone ?? {}).includes(entry.name))?.name ?? null;
}

function entryOf(ctx, species) {
  return ctx.pokemonLookup.get(normalizeId(species)) ?? null;
}

// The form the game has. A log's "Floette" is Floette-Eternal: the catalog also has the plain one, with other stats.
const formInGame = (ctx, entry) => (entry?.id === 'floette' ? entryOf(ctx, 'Floette-Eternal') ?? entry : entry);

function usageOf(ctx, entry) {
  if (entry?.champions?.usage?.spreads?.length) return entry.champions;
  const base = entryOf(ctx, entry?.baseSpecies);
  return base?.champions?.usage ? base.champions : entry?.champions ?? {};
}

function spreadLabel(name) {
  const parsed = parseUsageSpread(name);
  if (!parsed) return name;
  const parts = STAT_KEYS.filter((k) => parsed.sp[k]).map((k) => `${parsed.sp[k]} ${k === 'hp' ? 'HP' : k[0].toUpperCase() + k.slice(1)}`);
  return `${parsed.nature} ${parts.join(' / ')}`;
}

// Every listed spread (Smogon ladder share, NCP sets) × every item with at least 2% use, or the
// revealed item. Weight is the spread share times the item share; NCP-only spreads get a small
// weight so they rank below ladder spreads but still get tested.
// With a nature (an open team sheet shows it), only the spreads of that nature; if none is listed, every listed
// spread's stat points with that nature.
export function opponentCandidates(ctx, species, { item = null, ability = null, nature = null } = {}) {
  const entry = entryOf(ctx, species);
  if (!entry) return [];
  const champ = usageOf(ctx, entry);
  const usage = champ.usage ?? {};
  let spreads = new Map();
  for (const s of (usage.spreads ?? []).slice(0, MAX_SPREADS)) {
    if (parseUsageSpread(s.name)) spreads.set(s.name, { name: s.name, weight: s.usagePercent, source: 'Smogon' });
  }
  for (const set of champ.ncp?.sets ?? []) {
    if (!parseUsageSpread(set.spreadName)) continue;
    const known = spreads.get(set.spreadName);
    if (known) known.ncp = set.name;
    else spreads.set(set.spreadName, { name: set.spreadName, weight: 0.5, source: 'NCP', ncp: set.name });
  }
  if (!spreads.size) spreads.set('Hardy:0/0/0/0/0/0', { name: 'Hardy:0/0/0/0/0/0', weight: 1, source: 'none' });
  if (nature) {
    const same = [...spreads.values()].filter((s) => parseUsageSpread(s.name).nature === nature);
    const pool = same.length ? same : [...spreads.values()].map((s) => ({ ...s, name: s.name.replace(/^[^:]+:/, `${nature}:`), source: `${s.source}, sheet nature` }));
    spreads = new Map();
    for (const s of pool) if (!spreads.has(s.name)) spreads.set(s.name, s);
  }
  let items;
  if (item) items = [{ name: item, weight: 100 }];
  else {
    items = (usage.items ?? []).filter((i) => i.usagePercent >= MIN_ITEM_PERCENT).map((i) => ({ name: i.name, weight: i.usagePercent }));
    if (!items.length) items = [{ name: 'none', weight: 100 }];
  }
  const out = [];
  for (const s of spreads.values()) {
    for (const i of items) {
      let state;
      try {
        state = sideState(ctx, entry.name, { spread: s.name, item: resolvesItem(ctx, i.name) ? i.name : 'none', ability: ability ?? undefined });
      } catch { continue; }
      out.push({ id: `${s.name} @ ${i.name}`, spread: s.name, item: i.name, source: s.source, ncp: s.ncp, weight: s.weight * i.weight, state });
    }
  }
  const total = out.reduce((a, c) => a + c.weight, 0) || 1;
  for (const c of out) c.share = c.weight / total;
  return out.sort((a, b) => b.weight - a.weight);
}

function resolvesItem(ctx, name) {
  return name !== 'none' && ctx.itemLookup.has(normalizeId(name));
}

// A paste's sets, one block each. Line ends from any system (a paste saved on Windows has CRLF).
const pasteBlocks = (text) => String(text ?? '').replace(/\r\n?/g, '\n').split(/\n\s*\n/);

// A paste block's first line: "Species @ Item", or "Nickname (Species) (M) @ Item".
function pasteHeader(ctx, block) {
  const header = block.trim().split('\n')[0];
  if (!header) return null;
  const name = header.replace(/@.*$/, '').replace(/\((?:M|F)\)\s*$/, '').trim();
  const named = /^(.*)\(([^()]+)\)\s*$/.exec(name);
  const entry = entryOf(ctx, named ? named[2] : name);
  return entry ? { entry, nickname: named ? named[1].trim() : '' } : null;
}

// Splits a team paste into sets keyed by species id (base species too, for Megas).
export function parseTeamPaste(ctx, text) {
  const sets = new Map();
  for (const block of pasteBlocks(text)) {
    const entry = pasteHeader(ctx, block)?.entry;
    if (!entry) continue;
    sets.set(entry.id, block.trim());
    // Logs name forms like Rotom-Wash or Indeedee-F by their base species.
    const base = entryOf(ctx, entry.baseSpecies);
    if (base && !sets.has(base.id)) sets.set(base.id, block.trim());
  }
  return sets;
}

// What an open team sheet (the match line's yourTeam or oppSheet, from parse.mjs) says of each set, keyed by
// species id and base species id: { item, ability, nature }. Blocks without those lines give only what they have.
export function sheetSets(ctx, text) {
  const sets = new Map();
  for (const block of pasteBlocks(text)) {
    const h = pasteHeader(ctx, block);
    if (!h) continue;
    const ls = block.trim().split('\n');
    const info = {
      item: /@\s*(.+)$/.exec(ls[0])?.[1].trim() ?? null,
      ability: ls.map((l) => /^Ability:\s*(.+)$/.exec(l.trim())?.[1]).find(Boolean) ?? null,
      nature: ls.map((l) => /^(\w+) Nature$/.exec(l.trim())?.[1]).find(Boolean) ?? null,
    };
    sets.set(h.entry.id, info);
    const base = entryOf(ctx, h.entry.baseSpecies);
    if (base && !sets.has(base.id)) sets.set(base.id, info);
  }
  return sets;
}

// The nicknames a team paste gives: nickname -> species name.
export function teamNicknames(ctx, text) {
  const names = new Map();
  for (const block of pasteBlocks(text)) {
    const h = pasteHeader(ctx, block);
    // "Floette (Floette-Eternal)" repeats the species or its base species: that is its name, not a nickname.
    const own = h?.nickname ? entryOf(ctx, h.nickname) : null;
    if (h?.nickname && !(own && [h.entry.id, entryOf(ctx, h.entry.baseSpecies)?.id].includes(own.id))) names.set(h.nickname, h.entry.name);
  }
  return names;
}

// The log with one side's nicknames replaced by their species, wherever an event names a Pokémon.
function withSpecies(events, side, names) {
  if (!names.size) return events;
  const to = (n) => names.get(typeof n === 'string' ? n.trim() : n) ?? n;
  return events.map((e) => {
    if (e.type === 'turn' && e.active?.[side]) {
      return { ...e, active: { ...e.active, [side]: Object.fromEntries(Object.entries(e.active[side]).map(([slot, a]) => [slot, a?.species ? { ...a, species: to(a.species) } : a])) } };
    }
    if (e.side !== side) return e;
    const out = { ...e };
    for (const f of ['species', 'in', 'out']) if (typeof out[f] === 'string') out[f] = to(out[f]);
    return out;
  });
}

function maxHp(state) {
  return calculateStat({ base: state.pokemon.baseStats.hp, stat: 'hp', sp: state.sp.hp ?? 0, nature: state.nature });
}

// Your set: the paste when given; otherwise the most used listed spread whose HP matches the
// max HP the game showed (or the top spread with its HP SP solved to match).
function ownState(ctx, species, { paste, observedMaxHp, item, ability = null, nature = null }) {
  const entry = entryOf(ctx, species);
  if (paste) {
    const state = sideState(ctx, null, { set: paste });
    const hp = maxHp(state);
    const note = observedMaxHp && hp !== observedMaxHp ? `paste gives ${hp} HP but the game showed ${observedMaxHp}` : '';
    return { state, source: 'paste', note };
  }
  const options = opponentCandidates(ctx, species, { item, ability, nature });
  const byHp = observedMaxHp ? options.filter((c) => maxHp(c.state) === observedMaxHp) : options;
  if (byHp.length) return { state: byHp[0].state, source: `assumed ${spreadLabel(byHp[0].spread)}`, note: '' };
  const state = options[0]?.state ?? sideState(ctx, entry.name, item ? { item } : {});
  if (observedMaxHp) {
    for (let hp = 0; hp <= 32; hp++) {
      if (maxHp({ ...state, sp: { ...state.sp, hp } }) === observedMaxHp) {
        state.sp = { ...state.sp, hp };
        break;
      }
    }
  }
  return { state, source: `assumed ${spreadLabel(options[0]?.spread ?? 'usage default')}, HP SP set to match ${observedMaxHp ?? '?'} HP`, note: '' };
}

// ---------- replaying the log ----------

const key = (side, slot) => `${side}.${slot}`;

export function reviewLog(ctx, log, { teamPaste = '' } = {}) {
  // A nickname the reader could not place is still text in the log: the paste says whose it is.
  const nicknames = teamNicknames(ctx, teamPaste);
  const events = withSpecies(log, 'you', nicknames);
  const match = events.find((e) => e.type === 'match') ?? {};
  const pasteSets = parseTeamPaste(ctx, teamPaste);
  // Your team as the game's own team sheet showed it (parse.mjs, own-team.mjs): sets with their stat points are as
  // exact as --team, which still wins.
  const screenSets = parseTeamPaste(ctx, pasteBlocks(match.yourTeam ?? '').filter((b) => /^SPs:/m.test(b)).join('\n\n'));
  // The team preview's items, or your open team sheet (item, ability, nature).
  const ownSheet = sheetSets(ctx, match.yourTeam);
  const oppSheet = sheetSets(ctx, match.oppSheet);
  const observedMaxHp = new Map();
  for (const e of events) {
    if (e.type !== 'turn') continue;
    for (const slot of Object.values(e.active?.you ?? {})) {
      const id = entryOf(ctx, slot.species)?.id;
      if (id && slot.hp?.max) observedMaxHp.set(id, slot.hp.max);
    }
  }

  const own = new Map();
  const ownFor = (species) => {
    const entry = entryOf(ctx, species);
    if (!entry) return null;
    if (!own.has(entry.id)) {
      const base = entryOf(ctx, entry.baseSpecies) ?? entry;
      const given = pasteSets.get(entry.id) ?? pasteSets.get(base.id);
      const screen = given ? null : screenSets.get(entry.id) ?? screenSets.get(base.id);
      const paste = given ?? screen;
      const sheet = ownSheet.get(entry.id) ?? ownSheet.get(base.id) ?? {};
      const built = ownState(ctx, base.name, {
        paste,
        observedMaxHp: observedMaxHp.get(base.id) ?? observedMaxHp.get(entry.id),
        // A Mega form's ability is its own, not the one the sheet shows for the base form.
        item: sheet.item ?? null, ability: isMega(entry) ? undefined : sheet.ability, nature: sheet.nature,
      });
      if (entry.id !== base.id) built.state = { ...built.state, pokemon: entry };
      // An open team sheet (not a team preview, which gives only items) fixed these, unless --team gave the set.
      const fromSheet = paste || !(sheet.ability || sheet.nature) ? []
        : [sheet.item && 'item', !isMega(entry) && sheet.ability && 'ability', sheet.nature && 'nature'].filter(Boolean);
      own.set(entry.id, { species: entry.name, ...built, sheet: fromSheet, ...(screen ? { screen: true } : {}) });
    }
    return own.get(entry.id);
  };

  const oppReveals = new Map();
  for (const e of events) {
    if (e.type === 'reveal' && e.side === 'opp') {
      const id = entryOf(ctx, e.species)?.id;
      if (!id) continue;
      const r = oppReveals.get(id) ?? {};
      if (e.item) r.item = e.item;
      if (e.ability) r.ability = e.ability;
      oppReveals.set(id, r);
    }
  }
  // Stat stages, consumed items and hits taken stay with the Pokémon when it Mega Evolves.
  const baseId = (species) => {
    const entry = entryOf(ctx, species);
    return entryOf(ctx, entry?.baseSpecies)?.id ?? entry?.id;
  };
  // The Mega form each opposing Pokémon takes in this game. Before and after it is one Pokémon with one set, so its
  // readings are judged together, against the listed sets of the Mega form with its stone.
  const oppMega = new Map();
  for (const e of events) {
    const names = e.type === 'turn' ? Object.values(e.active?.opp ?? {}).map((x) => x?.species) : e.side === 'opp' ? [e.form, e.species, e.in] : [];
    for (const entry of names.filter((n) => typeof n === 'string').map((n) => entryOf(ctx, n))) if (isMega(entry)) oppMega.set(baseId(entry.name), entry);
  }
  const opp = new Map();
  const oppFor = (species) => {
    const entry = entryOf(ctx, species);
    if (!entry) return null;
    const mega = oppMega.get(baseId(species)) ?? null;
    const id = mega ? baseId(species) : entry.id;
    if (!opp.has(id)) {
      const base = entryOf(ctx, entry.baseSpecies) ?? entry;
      const reveal = oppReveals.get(entry.id) ?? oppReveals.get(base.id) ?? {};
      // The sheet shows the form the Pokémon starts in: a Mega form keeps its nature, and has an ability and an item of
      // its own. Other forms (Rotom-Wash, Indeedee-F) are on the sheet as themselves.
      const shown = oppSheet.get(entry.id) ?? oppSheet.get(base.id) ?? {};
      const sheet = mega ? { nature: shown.nature } : shown;
      const item = mega ? megaStone(ctx, mega.name) : sheet.item ?? (entry.id !== base.id ? null : reveal.item) ?? null;
      const ability = shown.ability ?? reveal.ability ?? null; // of the form it starts in
      const form = mega ?? formInGame(ctx, entry);
      const candidates = opponentCandidates(ctx, form.name, { item, ability: mega ? null : ability, nature: sheet.nature });
      // What the sheet fixed, for the report.
      const fromSheet = [sheet.item && 'item', sheet.ability && 'ability', sheet.nature && 'nature'].filter(Boolean);
      opp.set(id, { species: mega ? mega.name.replace(/-Mega(-[XYZ])?$/, '') : entry.name, form, ability, itemKnown: Boolean(item), candidates, checks: [], misread: new Set(), sheet: fromSheet, nature: sheet.nature ?? null });
    }
    return opp.get(id);
  };
  // What the form on the field changes in the candidate sets: a Pokémon that Mega Evolves in this game is read before
  // that too, with the stats and ability it had then.
  const formState = (t, species) => {
    const entry = formInGame(ctx, entryOf(ctx, species));
    if (entry.id === t.form.id) return { pokemon: entry };
    const has = (entry.abilities ?? []).some((a) => normalizeId(a) === normalizeId(t.ability));
    return { pokemon: entry, ability: sideState(ctx, entry.name, has && !isMega(entry) ? { ability: t.ability } : {}).ability };
  };
  // Sturdy is only sure where the ability is. Of a Pokémon that may have it: { sturdy, other }, the ability and what it
  // has otherwise; null for one that cannot have it, or whose ability is known.
  const maybeSturdy = (t, species) => {
    const entry = entryOf(ctx, species);
    const abilities = entry.abilities ?? [];
    if (abilities.length < 2 || (t.ability && !isMega(entry)) || !abilities.some((a) => normalizeId(a) === 'sturdy')) return null;
    const usual = sideState(ctx, entry.name, {}).ability;
    const as = (ability) => sideState(ctx, entry.name, { ability }).ability;
    return { sturdy: as('Sturdy'), other: usual.id === 'sturdy' ? as(abilities.find((a) => normalizeId(a) !== 'sturdy')) : usual };
  };

  const active = new Map();
  const stages = new Map();
  const consumed = new Set();
  const hitsReceived = new Map();
  const oppPct = new Map();
  let field = {};
  let turn = 0;
  let moves = [];
  const notes = [];
  const turnNotes = new Map();
  const addNote = (text) => {
    if (!turnNotes.has(turn)) turnNotes.set(turn, []);
    turnNotes.get(turn).push(text);
  };
  const stageOf = (side, species) => stages.get(`${side}:${baseId(species)}`) ?? { atk: 0, def: 0, spa: 0, spd: 0, spe: 0 };
  const stateFor = (side, species, base) => ({
    ...base,
    stages: stageOf(side, species),
    itemConsumed: consumed.has(`${side}:${baseId(species)}`) || undefined,
    tailwind: Boolean(field.tailwind?.[side]),
  });
  const fieldFor = () => createField({ format: 'doubles', weather: field.weather ?? '', terrain: field.terrain ?? '', trickRoom: Boolean(field.trickRoom) });
  let lastMove = null;
  let turnMoves = []; // every move this turn, for hits whose damage was never read
  let at = 0; // the line of the event being read, so a reading can be shown at its step
  const picked = new Map(); // opposing Pokémon on the field -> the move it picked since it came in
  const readings = new Map(); // check -> how to test it against any stat points (spread-search.mjs)
  const itemUnknown = new Set(); // "side:id" of each Pokémon whose item may not be the one it came with
  let itemsTaken = []; // the same, of the last move's targets: they had their item when it hit them
  let called = new Set(); // opposing Pokémon that used a move this turn which uses another one
  let enduring = new Set(); // "side:id" of each Pokémon that used Endure this turn

  for (const [index, e] of events.entries()) {
    at = index;
    if (['turn', 'switch', 'move'].includes(e.type)) {
      for (const id of itemsTaken) itemUnknown.add(id);
      itemsTaken = [];
    }
    if (e.type === 'turn') {
      called = new Set();
      enduring = new Set();
      turn = e.n;
      field = e.field ?? {};
      moves = [];
      turnMoves = [];
      lastMove = null;
      active.clear();
      for (const side of ['you', 'opp']) {
        for (const [slot, a] of Object.entries(e.active?.[side] ?? {})) {
          active.set(key(side, slot), a.species);
          if (side === 'opp' && a.hp?.pct != null) oppPct.set(baseId(a.species), a.hp.pct);
        }
      }
      const theirs = ['left', 'right'].map((slot) => baseId(active.get(key('opp', slot))));
      for (const id of picked.keys()) if (!theirs.includes(id)) picked.delete(id);
      continue;
    }
    if (e.type === 'switch') {
      if (e.in) {
        active.set(key(e.side, e.slot), e.in);
        stages.delete(`${e.side}:${baseId(e.in)}`);
        if (e.side === 'opp') picked.delete(baseId(e.in));
      }
      continue;
    }
    if (e.type === 'mega') {
      active.set(key(e.side, e.slot), e.form);
      continue;
    }
    if (e.type === 'stat') {
      const id = `${e.side}:${baseId(e.species)}`;
      const s = { ...(stages.get(id) ?? { atk: 0, def: 0, spa: 0, spd: 0, spe: 0 }) };
      for (const [k, v] of Object.entries(e.stages ?? {})) s[k] = Math.max(-6, Math.min(6, (s[k] ?? 0) + v));
      stages.set(id, s);
      continue;
    }
    if (e.type === 'reveal' && e.item && CONSUMABLE.test(e.item)) {
      consumed.add(`${e.side}:${baseId(e.species)}`);
      continue;
    }
    if (e.type === 'move') {
      const move = ctx.moveLookup.get(normalizeId(e.move));
      const m = { ...e, moveEntry: move, priority: move?.priority ?? 0 };
      lastMove = m;
      turnMoves.push(m);
      if (turn > 0) {
        for (const earlier of moves) checkOrder(earlier, m);
        moves.push(m);
      }
      checkItem(m);
      continue;
    }
    if (e.type === 'hp' && e.cause === 'move' && lastMove && lastMove.side !== e.side) {
      lastMove.read = true;
      checkHit(lastMove, e);
      continue;
    }
    if (e.type === 'hp' && e.side === 'opp' && e.to != null) oppPct.set(baseId(e.species), e.to);
  }

  // Priority that depends on the field or an ability is not knowable from the log alone, so
  // those pairs are skipped rather than guessed.
  function priorityKnown(m) {
    const move = m.moveEntry;
    if (!move) return false;
    if (move.id === 'grassyglide') return false;
    const abilities = (entryOf(ctx, m.species)?.abilities ?? []).map(normalizeId);
    if (abilities.includes('prankster') && move.category === 'Status') return false;
    if (abilities.includes('triage') && move.flags?.heal) return false;
    if (abilities.includes('galewings') && move.type === 'Flying') return false;
    return true;
  }

  // What picking this move says of the item: a Choice item allows one move until its holder leaves the field, and
  // an Assault Vest no status move.
  function checkItem(m) {
    const move = m.moveEntry;
    if (!move) return;
    if (move.id === 'endure') enduring.add(`${m.side}:${baseId(m.species)}`);
    if (m.side === 'opp') checkPick(m, move);
    if (CHANGES_OWN_ITEM.has(move.id)) itemUnknown.add(`${m.side}:${baseId(m.species)}`);
    if (CHANGES_TARGET_ITEM.has(move.id)) {
      // A target that was not read could be anyone else, the partner too; Corrosive Gas reaches everyone else.
      const others = [...active.keys()].filter((ref) => ref !== key(m.side, m.slot));
      const targets = m.targets?.length && move.id !== 'corrosivegas' ? m.targets : others;
      itemsTaken = targets.map((ref) => `${ref.split('.')[0]}:${baseId(active.get(ref))}`);
    }
  }

  function checkPick(m, move) {
    if (m.conf === 'unsure' || move.id === 'struggle') return;
    const id = baseId(m.species);
    // A move another move used, or Dancer copied, was not picked. After Transform the moves are another Pokémon's.
    if (!id || called.has(id) || (move.flags?.dance && (entryOf(ctx, m.species)?.abilities ?? []).map(normalizeId).includes('dancer'))) return;
    if (CALLS_A_MOVE.has(move.id)) called.add(id);
    if (move.id === 'transform' || itemUnknown.has(`opp:${id}`)) return;
    const before = picked.get(id);
    picked.set(id, move);
    const says = (rule, text, impossible, said) => {
      const t = oppFor(m.species);
      if (!t || t.checks.some((c) => c.rule === rule)) return; // said once: it does not change
      const fits = t.candidates.map((c) => ({ id: c.id, ok: !impossible(c.item) }));
      if (fits.every((f) => f.ok)) return;
      // An item that was shown stands: then a move was misread, which says nothing of the spread.
      if (t.itemKnown) {
        if (!t.misread.has(rule)) addNote(`${text}, but it was shown to hold one: one of these is likely misread, so this is not counted`);
        t.misread.add(rule);
        return;
      }
      t.checks.push({ turn, at, kind: 'item', rule, text, said, fits, assumed: false });
      addNote(`${text}: ${summarizeFits(t, fits)}`);
    };
    if (before && before.id !== move.id) says('choice', `${m.species} used ${before.name} and ${move.name} without leaving the field, so it holds no Choice item`, (item) => /^Choice /.test(item), { moves: [before.name, move.name] });
    if (move.category === 'Status') says('vest', `${m.species} used ${move.name}, a status move, so it holds no Assault Vest`, (item) => item === 'Assault Vest', { moves: [move.name] });
  }

  function checkOrder(first, second) {
    if (first.side === second.side) return;
    if (!priorityKnown(first) || !priorityKnown(second)) return;
    if (first.priority !== second.priority) return;
    const mine = first.side === 'you' ? first : second;
    const theirs = first.side === 'opp' ? first : second;
    const o = ownFor(mine.species);
    const t = oppFor(theirs.species);
    if (!o || !t) return;
    const f = fieldFor();
    const mySpeed = finalSpeed(stateFor('you', mine.species, o.state), f);
    const oppFirst = first.side === 'opp';
    const trickRoom = Boolean(field.trickRoom);
    const now = stateFor('opp', theirs.species, formState(t, theirs.species));
    const measure = (state) => ({ speed: finalSpeed({ ...state, ...now }, f) });
    const judge = ({ speed }) => speed === mySpeed || (speed > mySpeed) !== trickRoom === oppFirst;
    const fits = t.candidates.map((c) => {
      const { speed } = measure(c.state);
      return { id: c.id, ok: judge({ speed }), tie: speed === mySpeed, speed };
    });
    const verb = oppFirst ? 'before' : 'after';
    const text = `${theirs.species} (${theirs.move}) moved ${verb} your ${mine.species} (${mine.move}, Speed ${mySpeed}${trickRoom ? ', Trick Room' : ''})`;
    const assumed = o.source !== 'paste';
    const check = { turn, at, kind: 'speed', text, said: { other: mine.species, before: oppFirst, trickRoom }, fits, assumed };
    t.checks.push(check);
    readings.set(check, { measure, judge, as: (state) => ({ ...state, ...formState(t, theirs.species) }) });
    addNote(`${text}: ${summarizeFits(t, fits)}${assumed ? ASSUMED_NOTE : ''}`);
  }

  function checkHit(m, hp) {
    if (hp.effect === 'immune' || !m.moveEntry || m.moveEntry.category === 'Status') return;
    if (hp.side === 'you') {
      const id = baseId(hp.species);
      hitsReceived.set(id, (hitsReceived.get(id) ?? 0) + 1);
    }
    if (hp.from == null || hp.to == null) return;
    // A KO after an earlier attack this turn that may have hit the same Pokémon, with no HP read
    // for it, did less than the HP the log starts it from: no damage check (live-2, Double-Edge
    // then Shadow Ball on Malamar).
    if (hp.to === 0 && unreadHitBefore(m, hp)) {
      addNote(`${m.side === 'opp' ? '' : 'your '}${m.species}'s ${m.move} KO'd ${hp.side === 'you' ? 'your ' : ''}${hp.species}: not checked, an earlier hit this turn had no HP reading`);
      return;
    }
    // Endure leaves 1 HP whatever the hit would have done.
    if (hp.to > 0 && hp.to <= 1 && enduring.has(`${hp.side}:${baseId(hp.species)}`)) {
      addNote(`${m.side === 'opp' ? '' : 'your '}${m.species}'s ${m.move} left ${hp.side === 'you' ? 'your ' : ''}${hp.species} at 1: not checked, it used Endure`);
      if (hp.side === 'opp') oppPct.set(baseId(hp.species), hp.to);
      return;
    }
    const targets = (m.targets ?? []).length;
    const moveOptions = targets <= 1 ? { singleTarget: true } : {};
    const f = fieldFor();
    const unsure = hp.conf === 'unsure' || hp.src === 'inferred' ? ' (HP reading unsure)' : '';
    if (m.side === 'opp') {
      const t = oppFor(m.species);
      const o = ownFor(hp.species);
      if (!t || !o) return;
      const defender = stateFor('you', hp.species, o.state);
      const max = maxHp(defender);
      defender.currentHpFraction = Math.min(1, Math.max(hp.from, 1) / max);
      const observed = hp.from - hp.to;
      const ko = hp.to === 0;
      const now = stateFor('opp', m.species, formState(t, m.species));
      const hit = hitReading({ as: (state) => ({ ...state, ...now }), sides: (state) => ({ attacker: { ...state, ...now }, defender }), move: m.moveEntry, f, moveOptions, observed, ko, unit: 'hp', from: hp.from, holder: `you:${baseId(hp.species)}`, crit: hp.crit });
      const fits = t.candidates.map((c) => ({ id: c.id, ...hit.fit(c.state) }));
      const text = `${m.species}'s ${m.move} did ${observed} HP to your ${hp.species} (${hp.from}→${hp.to}${ko ? ', KO' : ''}${hp.crit ? ', crit' : ''})${unsure}`;
      const assumed = o.source !== 'paste';
      const check = { turn, at, kind: 'attack', text, said: { move: m.move, other: hp.species, amount: observed, ko, crit: Boolean(hp.crit) }, fits, unsure: Boolean(unsure), assumed };
      t.checks.push(check);
      readings.set(check, hit);
      addNote(`${text}: ${summarizeFits(t, fits)}${assumed ? ASSUMED_NOTE : ''}`);
    } else {
      const t = oppFor(hp.species);
      const o = ownFor(m.species);
      if (!t || !o) return;
      const attacker = stateFor('you', m.species, o.state);
      const from = hp.from ?? oppPct.get(baseId(hp.species)) ?? 100;
      const observed = from - hp.to;
      const ko = hp.to === 0;
      const opts = { ...moveOptions, hitsReceived: hitsReceived.get(baseId(m.species)) ?? 0 };
      const sturdy = maybeSturdy(t, hp.species);
      const now = { ...stateFor('opp', hp.species, { ...formState(t, hp.species), ...(sturdy ? { ability: sturdy.other } : {}) }), currentHpFraction: Math.min(1, Math.max(from, 1) / 100) };
      const hit = hitReading({ as: (state) => ({ ...state, ...now }), sides: (state) => ({ attacker, defender: { ...state, ...now } }), move: m.moveEntry, f, moveOptions: opts, observed, ko, unit: 'pct', from, holder: `opp:${baseId(hp.species)}`, crit: hp.crit, sturdy: sturdy?.sturdy });
      const fits = t.candidates.map((c) => ({ id: c.id, ...hit.fit(c.state) }));
      const text = `your ${m.species}'s ${m.move} did ${observed}% to ${hp.species} (${from}%→${hp.to}%${ko ? ', KO' : ''}${hp.crit ? ', crit' : ''})${unsure}`;
      const assumed = o.source !== 'paste';
      const check = { turn, at, kind: 'defense', text, said: { move: m.move, other: m.species, amount: observed, ko, crit: Boolean(hp.crit) }, fits, unsure: Boolean(unsure), assumed };
      t.checks.push(check);
      readings.set(check, hit);
      addNote(`${text}: ${summarizeFits(t, fits)}${assumed ? ASSUMED_NOTE : ''}`);
      oppPct.set(baseId(hp.species), hp.to);
    }
  }

  function unreadHitBefore(m, hp) {
    const target = `${hp.side}.${hp.slot}`;
    return turnMoves.some((x) => x !== m && x.side === m.side && !x.read
      && x.moveEntry && x.moveEntry.category !== 'Status'
      && (!(x.targets ?? []).length || x.targets.includes(target)));
  }

  // One hit read from the log, to be tested against any set of the opposing Pokémon. sides(state): both sides of the
  // hit with that set in it; as(state): the set in the form it had then; sturdy: the ability, for a target that may have it. fit(state): whether it explains the reading; measure and judge: the same in two halves.
  function hitReading({ as, sides, move, f, moveOptions, observed, ko, unit, from, holder, crit: wasCrit, sturdy = null }) {
    // A Sash that may have changed hands by this hit says nothing either way.
    const sashKnown = !itemUnknown.has(holder);
    const calc = (state, critical, ability = null) => {
      const { attacker, defender: target } = sides(state);
      const defender = ability ? { ...target, ability } : target;
      return calculateDamage({ attacker: attacker.pokemon, defender: defender.pokemon, move, attackerState: attacker, defenderState: defender, field: f, critical, moveOptions });
    };
    // Focus Sash or Sturdy at full HP: the hit leaves 1 HP (shown as 1%) whatever it would have done, and never KOs.
    const endures = (r) => {
      const source = survivalEndureSource(r);
      return source !== '' && (source !== 'Focus Sash' || sashKnown);
    };
    const left1 = !ko && from - observed <= 1;
    const roll = (r, state, critical) => ({
      min: r.minDamage, max: r.maxDamage, endures: Number(endures(r)),
      // Sturdy would explain this 1%, if it has it. A KO is no reason against a set: it may have another ability.
      may: Number(left1 && sturdy !== null && survivalEndureSource(calc(state, critical, sturdy)) === 'Sturdy'),
    });
    const range = ({ min, max }, hp) => (unit === 'hp' ? [min, max] : [min / hp * 100, max / hp * 100]);
    const inRange = ([lo, hi]) => (ko ? hi >= from - (unit === 'pct' ? 1 : 0) : lo - (unit === 'pct' ? 1.5 : 0) <= observed && observed <= hi + (unit === 'pct' ? 1.5 : 0));
    const explains = (r, hp) => {
      if (r.endures && ko) return false;
      if ((r.endures || r.may) && left1) return true;
      return inRange(range(r, hp));
    };
    return {
      as,
      fit(state) {
        const first = calc(state, Boolean(wasCrit));
        if (!first.supported) return { ok: null, reason: first.reason ?? 'unsupported' };
        const normal = roll(first, state, Boolean(wasCrit));
        if (explains(normal, first.defenderHp)) return { ok: true, range: range(normal, first.defenderHp) };
        if (!wasCrit) {
          const second = calc(state, true);
          const crit = second.supported ? roll(second, state, true) : null;
          if (crit && explains(crit, second.defenderHp)) return { ok: true, crit: true, range: range(crit, second.defenderHp) };
        }
        return { ok: false, range: range(normal, first.defenderHp), low: ko ? !normal.endures : observed > range(normal, first.defenderHp)[1] };
      },
      measure(state, { allowCrit = false } = {}) {
        const first = calc(state, Boolean(wasCrit));
        if (!first.supported) return null;
        const out = { ...roll(first, state, Boolean(wasCrit)), defenderHp: unit === 'pct' ? first.defenderHp : 0 };
        const second = allowCrit && !wasCrit ? calc(state, true) : null;
        if (second?.supported) for (const [k, v] of Object.entries(roll(second, state, true))) out[`crit${k}`] = v;
        return out;
      },
      judge: (m) => explains(m, m.defenderHp) || ('critmin' in m && explains({ min: m.critmin, max: m.critmax, endures: m.critendures, may: m.critmay }, m.defenderHp)),
      // Whether a hit is endured depends on whether it would have knocked the target out.
      hpMatters: (state) => unit === 'pct' && (sturdy !== null || state.item?.id === 'focussash' || state.ability?.id === 'sturdy'),
    };
  }

  function summarizeFits(t, fits) {
    const known = fits.filter((f) => f.ok !== null);
    if (!known.length) return 'not calculable';
    const share = known.filter((f) => f.ok).reduce((a, f) => a + (t.candidates.find((c) => c.id === f.id)?.share ?? 0), 0);
    const top = t.candidates[0];
    const topFit = fits.find((f) => f.id === top.id);
    const topText = topFit?.ok === null ? '' : `; the most used set (${spreadLabel(top.spread)} @ ${top.item}) ${topFit.ok ? (topFit.crit ? 'fits only with a crit' : 'fits') : 'does not fit'}${topFit.range ? ` (${topFit.crit ? 'crit ' : ''}${fmtRange(topFit.range, topFit)})` : ''}`;
    return `${Math.round(share * 100)}% of listed sets fit${topText}`;
  }

  // Every legal spread, not only the listed ones, against the readings that count: which stat points are possible.
  // A limit is only as good as its reading, so unsure ones set none.
  function searchAll(t) {
    const counted = t.checks.filter((c) => !c.assumed && !c.unsure);
    const tests = counted.map((c) => readings.get(c)).filter(Boolean);
    const items = new Map();
    for (const c of t.candidates) if (!items.has(c.item)) items.set(c.item, { name: c.item, state: c.state });
    // An item one reading rules out for every spread (two different moves with a Choice item) is out here too.
    const ruledOut = new Set(counted.filter((c) => c.kind === 'item').flatMap((c) => t.candidates.filter((x, i) => !c.fits[i].ok).map((x) => x.item)));
    // Items alone, with one of them left: nothing to solve.
    if (!tests.length && (!counted.length || ruledOut.size < items.size)) return null;
    const natures = t.nature ? [{ name: t.nature, weight: 100 }] : (usageOf(ctx, t.form).usage?.natures ?? []).map((n) => ({ name: n.name, weight: n.usagePercent }));
    return searchSpreads({ items: [...items.values()].filter((i) => !ruledOut.has(i.name)), natures, fixed: Boolean(t.nature), readings: tests });
  }

  // ---------- verdicts per opposing Pokémon ----------
  const verdicts = [];
  for (const t of opp.values()) {
    if (!t.checks.length) continue;
    const scored = t.candidates.map((c) => {
      let misses = 0;
      let sureMisses = 0;
      let crits = 0;
      for (const check of t.checks) {
        const f = check.fits.find((x) => x.id === c.id);
        if (!f || f.ok === null) continue;
        if (!f.ok && !check.assumed) misses += check.unsure ? 0.5 : 1;
        if (!f.ok && !check.assumed && !check.unsure) sureMisses++;
        if (f.crit) crits++;
      }
      return { ...c, misses, sureMisses, crits };
    });
    // An unsure reading narrows the sets, but when it leaves none, it is the reading that is set aside.
    const setAside = !scored.some((c) => c.misses === 0) && scored.some((c) => c.sureMisses === 0);
    const fitting = scored.filter((c) => (setAside ? c.sureMisses : c.misses) === 0).sort((a, b) => a.crits - b.crits || b.weight - a.weight);
    const share = fitting.reduce((a, c) => a + c.share, 0);
    verdicts.push({ species: t.species, form: t.form.name, setAside, sheet: t.sheet, search: searchAll(t), candidates: t.candidates, checks: t.checks, total: scored.length, fitting, share, best: [...scored].sort((a, b) => a.misses - b.misses || a.crits - b.crits || b.weight - a.weight).slice(0, 5), ruledOut: scored.filter((c) => (setAside ? c.sureMisses : c.misses) > 0).slice(0, 3) });
  }

  verdicts.sort((a, b) => a.checks[0].at - b.checks[0].at);

  for (const o of own.values()) if (o.note) notes.push(`Your ${o.species}: ${o.note}.`);
  // Names the catalog does not have (a nickname nothing identified, a misread): their moves and hits were not
  // checked above, so say which.
  const unknown = new Map();
  for (const e of events) {
    if (!['move', 'hp'].includes(e.type) || !e.side || typeof e.species !== 'string' || !e.species.trim() || entryOf(ctx, e.species)) continue;
    const id = `${e.side}:${e.species}`;
    // "Raichu-Mega" is the reader's name for a Mega of a species with two (X and Y) when the text did not say which.
    const reason = entryOf(ctx, e.species.replace(/-Mega$/, '')) ? 'form' : 'name';
    unknown.set(id, { side: e.side, name: e.species, readings: (unknown.get(id)?.readings ?? 0) + 1, reason });
  }
  // A nickname the paste explains but the reader did not know: the reader could not place that Pokémon on the
  // field, so its lineups and HP are missing from the log and little of it can be checked.
  const readBlind = [...nicknames].filter(([nick]) => log.some((e) => e.species === nick || e.in === nick || e.out === nick)).map(([nickname, species]) => ({ nickname, species }));
  return { match, own: [...own.values()], verdicts, turnNotes, notes, unidentified: [...unknown.values()], readBlind };
}

function fmtRange([lo, hi], f) {
  const pct = f && !Number.isInteger(lo);
  return pct ? `${lo.toFixed(1)}–${hi.toFixed(1)}%` : `${lo}–${hi}`;
}

// ---------- Markdown ----------

// "item, ability and nature"
const listed = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : xs[0]);

export function formatReview(review) {
  const lines = [];
  const { match } = review;
  lines.push(`# Match review${match.players?.opp ? ` vs ${match.players.opp}` : ''}`, '');
  if (match.video) lines.push(`Source: ${match.video}.`, '');
  if (review.unidentified?.length) {
    lines.push('## Not identified', '', 'Speed and damage were not checked for these:', '');
    for (const u of review.unidentified) {
      lines.push(`- ${u.side === 'you' ? 'your ' : "the opponent's "}${u.name} (${u.readings} ${u.readings === 1 ? 'reading' : 'readings'}): ${u.reason === 'form' ? 'the log does not say which of its Mega forms this is' : 'not a Pokémon name in the catalog'}`);
    }
    const mine = review.unidentified.find((u) => u.side === 'you' && u.reason === 'name');
    if (mine) lines.push('', `If one of yours is a nickname, give it in the team paste header as \`${mine.name} (Species) @ Item\` and pass \`--team\` when reading the recording and here.`);
    lines.push('');
  }
  if (review.readBlind?.length) {
    lines.push('## Read without the team', '', `The recording was read without knowing ${review.readBlind.map((r) => `${r.nickname} (${r.species})`).join(', ')}, so the log lacks lineups and HP for ${review.readBlind.length === 1 ? 'it' : 'them'}. Read it again with \`--team\` (\`run-track.mjs\` or \`parse.mjs\`) to have ${review.readBlind.length === 1 ? 'it' : 'them'} checked.`, '');
  }
  lines.push('## Opponent sets', '');
  if (!review.verdicts.length) lines.push('No Speed or damage readings to check.', '');
  for (const v of review.verdicts) {
    lines.push(`### ${v.species}${v.form === v.species ? '' : ` (${v.form})`}`, '');
    if (v.sheet?.length) {
      const named = listed(v.sheet);
      lines.push(`${named[0].toUpperCase()}${named.slice(1)} from the open team sheet; the sheet does not show stat points, so those are what is checked.`, '');
    }
    const counted = v.checks.filter((c) => !c.assumed).length;
    if (!counted) {
      lines.push('Every reading for this Pokémon depends on one of your sets, which are assumed, so nothing is ruled out. Pass `--team`.');
    } else if (v.fitting.length) {
      lines.push(`${v.fitting.length} of ${v.total} listed sets fit ${v.setAside ? 'every sure reading; the unsure ones fit none' : 'everything seen'} (${Math.round(v.share * 100)}% of usage weight). Most likely:`, '');
      for (const c of v.fitting.slice(0, 5)) lines.push(`- ${spreadLabel(c.spread)} @ ${c.item} (${(c.share * 100).toFixed(1)}%${c.ncp ? `, NCP "${c.ncp}"` : ''}${c.crits ? ', needs a crit' : ''})`);
    } else {
      lines.push(`No listed set fits every reading. Closest:`, '');
      for (const c of v.best.slice(0, 3)) lines.push(`- ${spreadLabel(c.spread)} @ ${c.item} (misses ${c.misses})`);
    }
    const any = anySpread(v.search);
    if (any) lines.push('', any);
    if (v.fitting.length && v.ruledOut.length) {
      lines.push('', `Ruled out: ${v.ruledOut.map((c) => `${spreadLabel(c.spread)} @ ${c.item} (${(c.share * 100).toFixed(1)}%)`).join('; ')}.`);
    }
    lines.push('', 'Based on:', '');
    for (const c of v.checks) lines.push(`- T${c.turn}: ${c.text}${c.assumed ? ' (not counted: your set is assumed)' : ''}`);
    lines.push('');
  }
  lines.push('## Turn by turn', '');
  for (const [turn, notes] of [...review.turnNotes.entries()].sort((a, b) => a[0] - b[0])) {
    lines.push(`**Turn ${turn || 'lead'}**`, '');
    for (const n of notes) lines.push(`- ${n}`);
    lines.push('');
  }
  lines.push('## Your sets', '');
  for (const o of review.own) lines.push(`- ${o.species}: ${o.source}${o.screen ? ' from the in-game team sheet' : ''}${o.sheet?.length ? `; ${listed(o.sheet)} from the open team sheet` : ''}${o.note ? ` (${o.note})` : ''}`);
  if (review.own.some((o) => o.source !== 'paste')) {
    lines.push('', review.own.some((o) => o.sheet?.length)
      ? 'The open team sheet does not show stat points, so yours are assumed: they only match your HP, not your offence or Speed. Pass `--team <paste>` with the real spreads for exact results.'
      : 'Pass `--team <paste>` for exact results; assumed sets only match your HP, not your offence or Speed.');
  }
  lines.push('');
  return lines.join('\n');
}

const STAT_NAMES = { hp: 'HP', atk: 'Atk', def: 'Def', spa: 'SpA', spd: 'SpD', spe: 'Spe' };

// What the search over every legal spread found, in one line; nothing when it narrows no stat.
function anySpread(search) {
  if (!search) return '';
  if (!search.natures.length) return 'No legal spread fits every reading either: one of them is misread, or its ability is not the usual one.';
  const said = search.natures.map(({ name, stats }) => {
    const narrowed = STAT_KEYS.filter((k) => stats[k][0] > 0 || stats[k][1] < SP_MAX);
    return narrowed.length ? `${name} with ${narrowed.map((k) => `${stats[k].join('–')} ${STAT_NAMES[k]}`).join(', ')}` : '';
  });
  if (!said.some(Boolean)) return '';
  const shown = search.natures.map((n, i) => said[i] || `${n.name} with anything`).slice(0, 3);
  const more = said.length - shown.length;
  return `Any spread: ${shown.join('; ')}${more ? `; ${more} more nature${more > 1 ? 's' : ''}` : ''}${search.crit ? ' (only with a critical hit that was not read)' : ''}.`;
}

// A live session's log holds one match … end run per match: review each on its own.
export function splitMatches(events) {
  const games = [];
  for (const e of events) {
    if (e.type === 'match' || !games.length) games.push([]);
    games.at(-1).push(e);
  }
  return games;
}

// ---------- CLI ----------

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const opt = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const positional = args.filter((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));
  const [logPath, outPath] = positional;
  if (!logPath) {
    console.error('Usage: node review.mjs <turn-log.jsonl> [review.md] [--team <paste file>] [--json <out.json>]');
    process.exit(2);
  }
  const events = readFileSync(logPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const teamPath = opt('--team');
  const ctx = loadContext();
  const teamPaste = teamPath ? readFileSync(teamPath, 'utf8') : '';
  const games = splitMatches(events);
  const reviews = games.map((g) => reviewLog(ctx, g, { teamPaste }));
  const md = reviews.map((r, i) => {
    const text = formatReview(r);
    return games.length > 1 ? text.replace(/^# Match review/, `# Match ${i + 1} review`) : text;
  }).join('\n');
  if (outPath) writeFileSync(outPath, md);
  else process.stdout.write(md);
  const jsonPath = opt('--json');
  if (jsonPath) {
    const slim = (review) => ({ ...review, turnNotes: Object.fromEntries(review.turnNotes), own: review.own.map(({ state, ...o }) => o), verdicts: review.verdicts.map((v) => ({ ...v, fitting: v.fitting.map(({ state, ...c }) => c), best: v.best.map(({ state, ...c }) => c), ruledOut: v.ruledOut.map(({ state, ...c }) => c), candidates: undefined })) });
    writeFileSync(jsonPath, JSON.stringify(reviews.length > 1 ? reviews.map(slim) : slim(reviews[0]), null, 1));
  }
}
