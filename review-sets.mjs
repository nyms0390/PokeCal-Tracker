// The catalog as the review reads it, and the sets a Pokémon can have: the listed spreads and items of the ladder, a
// pasted team, a team sheet. Nothing here follows a battle.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createStrategyContext, sideState } from 'pokecal/src/data/strategy-tools.js';
import { parseUsageSpread } from 'pokecal/src/data/usage-defaults.js';
import { calculateStat } from 'pokecal/src/engine/stats.js';
import { normalizeId } from 'pokecal/src/identifiers.js';
import { POKECAL_DIR } from './pokecal.mjs';
import { STAT_KEYS } from './spread-search.mjs';

const MIN_ITEM_PERCENT = 2;
export const MAX_SPREADS = 14;

export function loadContext() {
  const dir = pathToFileURL(join(POKECAL_DIR, 'public/mcp-catalogs/'));
  const load = (name) => {
    const json = JSON.parse(readFileSync(new URL(`${name}.json`, dir), 'utf8'));
    return Array.isArray(json) ? json : Object.values(json)[0];
  };
  return createStrategyContext({ pokemon: load('pokemon'), moves: load('moves'), items: load('items'), abilities: load('abilities') });
}

// ---------- candidate sets ----------

export const isMega = (entry) => /-Mega(?:-|$)/.test(entry?.name ?? '');

// The stone a Mega form comes from: its item, whatever else is listed for the species.
export function megaStone(ctx, species) {
  const entry = entryOf(ctx, species);
  if (!isMega(entry)) return null;
  return [...new Set(ctx.itemLookup.values())].find((i) => Object.values(i.megaStone ?? {}).includes(entry.name))?.name ?? null;
}

export function entryOf(ctx, species) {
  return ctx.pokemonLookup.get(normalizeId(species)) ?? null;
}

// The forms a name in the log can stand for, most used first. The game's battle text names the forms of a species
// alike (愛管侍 is Indeedee and Indeedee-F, 風速狗 Arcanine and Arcanine-Hisui), so a log that has the plain name has not
// been told which it is: every form played in Pokémon Champions is one it can be, and the readings decide. A name of a
// form itself (the reader saw its icon, or a move only it learns) stands. A species whose plain form is not in the game
// is its one form that is (Floette is Floette-Eternal). Forms taken during a battle (Mega, Gigantamax, Totem) are none.
const BATTLE_FORM = /-(?:Mega|Gmax|Totem)(?:-|$)/;
const siblings = new WeakMap();
export function formsOf(ctx, entry) {
  if (!entry) return [];
  if (BATTLE_FORM.test(entry.name) || (entry.baseSpecies && entry.baseSpecies !== entry.name)) return [entry];
  if (!siblings.has(ctx)) {
    const by = new Map();
    for (const e of new Set(ctx.pokemonLookup.values())) if (e.baseSpecies) by.set(e.baseSpecies, [...by.get(e.baseSpecies) ?? [], e]);
    siblings.set(ctx, by);
  }
  const all = [entry, ...(siblings.get(ctx).get(entry.name) ?? []).filter((e) => e.id !== entry.id)];
  const pool = all.filter((e) => e.champions?.legal && !BATTLE_FORM.test(e.name));
  const played = pool.filter((e) => e.champions.usageCount > 0).sort((a, b) => b.champions.usageCount - a.champions.usageCount);
  return played.length ? played : [pool[0] ?? entry];
}
// The one form to take where only one can be used (your own assumed set, a status that changes a hit): the most played.
export const formInGame = (ctx, entry) => formsOf(ctx, entry)[0] ?? entry;

export function usageOf(ctx, entry) {
  if (entry?.champions?.usage?.spreads?.length) return entry.champions;
  const base = entryOf(ctx, entry?.baseSpecies);
  return base?.champions?.usage ? base.champions : entry?.champions ?? {};
}

export function spreadLabel(name) {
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
// abilities: with no ability given, each one the Pokémon can have is tested as a set of its own (by ladder use; one
// nobody is listed with gets a small weight, as an unlisted spread does). Otherwise the most used one stands for all.
export function opponentCandidates(ctx, species, { item = null, ability = null, nature = null, abilities: open = false } = {}) {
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
  const can = open && !ability ? abilityShares(ctx, entry) : [];
  const out = [];
  for (const s of spreads.values()) {
    for (const i of items) {
      for (const a of can.length > 1 ? can : [null]) {
        let state;
        try {
          state = sideState(ctx, entry.name, { spread: s.name, item: resolvesItem(ctx, i.name) ? i.name : 'none', ability: a?.name ?? ability ?? undefined });
        } catch { continue; }
        const set = `${s.name} @ ${i.name}`;
        out.push({ id: a ? `${set}, ${a.name}` : set, spread: s.name, item: i.name, source: s.source, ncp: s.ncp, weight: s.weight * i.weight * (a?.share ?? 1), state, ...(a ? { set, ability: a.name } : {}) });
      }
    }
  }
  const total = out.reduce((a, c) => a + c.weight, 0) || 1;
  for (const c of out) c.share = c.weight / total;
  return out.sort((a, b) => b.weight - a.weight);
}

// The abilities a Pokémon can have, each with its share of the ladder's use: [{ name, share }], most used first.
const UNLISTED_ABILITY_PERCENT = 0.5;
export function abilityShares(ctx, entry) {
  const used = new Map((usageOf(ctx, entry).usage?.abilities ?? []).map((a) => [normalizeId(a.name), a.usagePercent]));
  const all = (entry.abilities ?? []).filter((name) => ctx.abilityLookup?.get(normalizeId(name))?.champions?.legal !== false)
    .map((name) => ({ name, weight: Math.max(used.get(normalizeId(name)) ?? 0, UNLISTED_ABILITY_PERCENT) }));
  const total = all.reduce((n, a) => n + a.weight, 0) || 1;
  return all.map((a) => ({ name: a.name, share: a.weight / total })).sort((a, b) => b.share - a.share);
}

function resolvesItem(ctx, name) {
  return name !== 'none' && ctx.itemLookup.has(normalizeId(name));
}

// A paste's sets, one block each. Line ends from any system (a paste saved on Windows has CRLF).
export const pasteBlocks = (text) => String(text ?? '').replace(/\r\n?/g, '\n').split(/\n\s*\n/);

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
      form: h.entry.name,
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
export function withSpecies(events, side, names) {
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

export function maxHp(state) {
  return calculateStat({ base: state.pokemon.baseStats.hp, stat: 'hp', sp: state.sp.hp ?? 0, nature: state.nature });
}

// Your set: the paste when given; otherwise the most used listed spread whose HP matches the
// max HP the game showed (or the top spread with its HP SP solved to match).
export function ownState(ctx, species, { paste, observedMaxHp, item, ability = null, nature = null }) {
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
