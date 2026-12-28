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
import { effectivePriority } from 'pokecal/src/engine/battle-order.js';
import { finalSpeed } from 'pokecal/src/engine/speed.js';
import { calculateStat } from 'pokecal/src/engine/stats.js';
import { normalizeId } from 'pokecal/src/identifiers.js';
import { POKECAL_DIR } from './pokecal.mjs';
import { CRIT, jointListed, jointSearch } from './joint-sets.mjs';
import { AFTER_A_FAILURE, History, historyOptions, mayHaveFailed, openEffect, unknownTypes, withHistory } from './review-history.mjs';
import { isBroadcast } from './broadcast.mjs';
import { searchSpreads, SP_MAX, STAT_KEYS } from './spread-search.mjs';

const CONSUMABLE = /berry|herb|seed|sash|gem|booster|balloon/i;
// Moves that use another move, so what follows them in that turn was not picked by the Pokémon.
const CALLS_A_MOVE = new Set(['assist', 'copycat', 'mefirst', 'metronome', 'mirrormove', 'naturepower', 'sleeptalk']);
// Moves after which a Pokémon's item is not the one it came with: its user's, and its target's.
const CHANGES_OWN_ITEM = new Set(['trick', 'switcheroo', 'thief', 'covet', 'bestow', 'fling']);
const CHANGES_TARGET_ITEM = new Set(['trick', 'switcheroo', 'thief', 'covet', 'bestow', 'knockoff', 'corrosivegas']);
// What changes the field for the moves after it in the same turn: abilities as their Pokémon comes in, and moves.
const ABILITY_FIELD = { grassysurge: { terrain: 'grassy' }, psychicsurge: { terrain: 'psychic' }, electricsurge: { terrain: 'electric' }, mistysurge: { terrain: 'misty' }, drought: { weather: 'sun' }, drizzle: { weather: 'rain' }, sandstream: { weather: 'sand' }, snowwarning: { weather: 'snow' } };
const MOVE_FIELD = { grassyterrain: { terrain: 'grassy' }, psychicterrain: { terrain: 'psychic' }, electricterrain: { terrain: 'electric' }, mistyterrain: { terrain: 'misty' }, sunnyday: { weather: 'sun' }, raindance: { weather: 'rain' }, sandstorm: { weather: 'sand' }, snowscape: { weather: 'snow' } };
const SCREEN_MOVES = { reflect: 'Reflect', lightscreen: 'Light Screen', auroraveil: 'Aurora Veil' };
// Abilities that change the hits of everyone on the field.
const FIELD_ABILITIES = new Set(['fairyaura', 'darkaura', 'swordofruin', 'beadsofruin', 'tabletsofruin', 'vesselofruin']);
const STATUS = { brn: 'burn', par: 'paralysis', psn: 'poison', tox: 'toxic', slp: 'sleep', frz: 'freeze' };
// Moves that end a screen on the other side, or the terrain; and those whose power goes by the user's own HP.
const BREAKS_SCREENS = new Set(['brickbreak', 'psychicfangs', 'ragingbull', 'defog']);
const ENDS_TERRAIN = new Set(['icespinner', 'steelroller', 'defog']);
// What lets its holder move first now and then, whatever its Speed.
const JUMPS_AHEAD = new Set(['quickclaw', 'custapberry', 'quickdraw']);
const jumpsAhead = (state) => JUMPS_AHEAD.has(state.item?.id) || JUMPS_AHEAD.has(state.ability?.id);
// ---- what a Pokémon's ability forbids: seen happening, it rules the ability out ----
// Abilities that keep a status off their Pokémon, by the status a choose screen shows.
const KEEPS_OFF = { brn: ['waterveil', 'waterbubble', 'thermalexchange'], par: ['limber'], psn: ['immunity', 'pastelveil'], tox: ['immunity', 'pastelveil'], slp: ['insomnia', 'vitalspirit', 'sweetveil'], frz: ['magmaarmor'] };
const KEEPS_ALL_OFF = ['comatose', 'purifyingsalt'];
const STATUS_WORD = { brn: 'burned', par: 'paralyzed', psn: 'poisoned', tox: 'badly poisoned', slp: 'asleep', frz: 'frozen' };
// Abilities that stop another Pokémon from lowering any stat, or one stat; and those Intimidate does nothing to.
const KEEPS_STATS = ['clearbody', 'whitesmoke', 'fullmetalbody', 'mirrorarmor'];
const KEEPS_STAT = { atk: ['hypercutter'], def: ['bigpecks'] };
const NOT_INTIMIDATED = ['innerfocus', 'owntempo', 'oblivious', 'scrappy', 'guarddog'];
const NO_CRITS = ['shellarmor', 'battlearmor'];
const STOPS_PRIORITY = ['armortail', 'queenlymajesty', 'dazzling']; // for its partner too
// What lets a move go through the target's ability, and what makes an ability another one during the battle.
const BREAKS_ABILITIES = ['moldbreaker', 'teravolt', 'turboblaze'];
const CHANGES_ABILITY = new Set(['skillswap', 'entrainment', 'worryseed', 'gastroacid', 'simplebeam', 'roleplay', 'doodle', 'coreenforcer']);
const SPREADS_BY_CONTACT = ['mummy', 'wanderingspirit', 'lingeringaroma'];
const TAKES_ANOTHER = ['trace', 'receiver', 'powerofalchemy', 'imposter'];
// Moves that make another Pokémon move out of its turn.
const BENDS_ORDER = new Set(['afteryou', 'quash']);
const STAT_WORDS = { atk: 'Attack', def: 'Defense', spa: 'Sp. Atk', spd: 'Sp. Def', spe: 'Speed' };
// ---- an item, from HP that was read and from how long what its holder set lasted ----
const ROCKS = { rain: 'Damp Rock', sun: 'Heat Rock', sand: 'Smooth Rock', snow: 'Icy Rock' };
const WEATHER_WORD = { rain: 'rain', sun: 'sun', sand: 'sandstorm', snow: 'snow' };
const LASTS = [5, 8]; // turns, without and with the item that makes it last
// A Pokémon that pays HP for its own move, beyond recoil: what it has left after says nothing of what it ate.
// Abilities that turn a move into HP for the Pokémon hit by it.
const HEALED_BY_A_MOVE = ['dryskin', 'waterabsorb', 'voltabsorb', 'eartheater'];
// Your moves after which a berry that was not eaten says nothing: they stop the healing, or eat or burn the berry.
const STOPS_BERRY = new Set(['psychicnoise', 'healblock', 'bugbite', 'pluck', 'incinerate', 'embargo']);
// What sets a weather or a terrain as its holder comes in.
const SETS_ON_ENTRY = { rain: ['drizzle'], sun: ['drought', 'orichalcumpulse'], sand: ['sandstream'], snow: ['snowwarning'], grassy: ['grassysurge'], electric: ['electricsurge', 'hadronengine'], psychic: ['psychicsurge'], misty: ['mistysurge'] };
const COSTS_HP = new Set(['substitute', 'bellydrum', 'curse', 'clangoroussoul', 'filletaway', 'shedtail', 'mindblown', 'steelbeam', 'chloroblast', 'painsplit', 'explosion', 'selfdestruct', 'mistyexplosion', 'memento', 'finalgambit', 'healingwish', 'lunardance']);
// Abilities with which a Life Orb costs nothing, or that heal a tenth back at the end of a turn.
const NO_ORB_LOSS = ['sheerforce', 'magicguard', 'klutz', ...HEALED_BY_A_MOVE, 'poisonheal'];
const an = (name) => `${/^[aeiou]/i.test(name) ? 'an' : 'a'} ${name}`;
const isRule = (check) => check.kind === 'item' || check.kind === 'ability';
// An item and an ability together, as one thing a set has that no stat points change.
const variantOf = (c) => (c.ability ? `${c.item}|${c.ability}` : c.item);
const NEVER_IDLE = new Set(['focussash', 'focusband', 'choicescarf', 'ironball', 'machobrace', 'quickpowder']);
const POWER_BY_HP = new Set(['eruption', 'waterspout', 'dragonenergy', 'flail', 'reversal']);
const POWER_BY_SPEED = new Set(['electroball', 'gyroball']); // in steps, or up to a limit
const FRISKED = /frisk|察覺/i; // a berry another Pokémon's Frisk shows is still held
const NO_STAGES = { atk: 0, def: 0, spa: 0, spd: 0, spe: 0 };
const MIN_ITEM_PERCENT = 2;
const MAX_SPREADS = 14;
const MAX_PAIRED = 8; // readings of one Pokémon among which two wrong ones are still looked for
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
const formInGame = (ctx, entry) => formsOf(ctx, entry)[0] ?? entry;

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

// forms: a form somebody chose for a Pokémon whose name does not tell it, { 'opp:Indeedee': 'Indeedee-F' } (side, then
// the species' plain name). It is the only form tried, whatever the log names.
export function reviewLog(ctx, log, { teamPaste = '', forms: chosen = {} } = {}) {
  // A nickname the reader could not place is still text in the log: the paste says whose it is.
  const nicknames = teamNicknames(ctx, teamPaste);
  const events = withSpecies(log, 'you', nicknames);
  const matches = events.filter((e) => e.type === 'match');
  // Games of one match read together (sameMatch) hold one match line each; what one of them lacks another may have.
  const match = matches.length < 2 ? matches[0] ?? {} : { ...matches[0], ...Object.fromEntries(['yourTeam', 'oppSheet'].map((k) => [k, matches.map((m) => m[k]).find(Boolean) ?? ''])), players: Object.fromEntries(['you', 'opp'].map((k) => [k, matches.map((m) => m.players?.[k]).find(Boolean) ?? null])) };
  // A broadcast shows neither player's stat points: no side is "yours".
  const joint = isBroadcast(match, events);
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

  // What each side's Pokémon showed: "side:id" -> { item, ability }.
  const reveals = new Map();
  for (const e of events) {
    if (e.type !== 'reveal' || !e.side) continue;
    const id = entryOf(ctx, e.species)?.id;
    if (!id) continue;
    const r = reveals.get(`${e.side}:${id}`) ?? {};
    if (e.item) r.item = e.item;
    if (e.ability) r.ability = e.ability;
    reveals.set(`${e.side}:${id}`, r);
  }
  // Stat stages, consumed items and hits taken stay with the Pokémon when it Mega Evolves.
  const baseId = (species) => {
    const entry = entryOf(ctx, species);
    return entryOf(ctx, entry?.baseSpecies)?.id ?? entry?.id;
  };
  // The Mega form each Pokémon takes in this game ("side:id" -> its entry). Before and after it is one Pokémon with one
  // set, so its readings are judged together, against the listed sets of the Mega form with its stone.
  const megaOf = new Map();
  for (const e of events) for (const side of ['you', 'opp']) {
    const names = e.type === 'turn' ? Object.values(e.active?.[side] ?? {}).map((x) => x?.species) : e.side === side ? [e.form, e.species, e.in] : [];
    for (const entry of names.filter((n) => typeof n === 'string').map((n) => entryOf(ctx, n))) if (isMega(entry)) megaOf.set(`${side}:${baseId(entry.name)}`, entry);
  }
  // The games in which the log has the Mega Evolution itself ("game|side:id"). There the form on the field goes by that
  // line: a log can name the Mega form in lines before it (the name it had when the game ended).
  const megaRead = new Set();
  { let g = 0; for (const e of events) { if (e.type === 'match' && e !== matches[0]) g += 1; if (e.type === 'mega') megaRead.add(`${g}|${e.side}:${baseId(e.form ?? e.species)}`); } }
  // The Pokémon whose sets are worked out, by "side:id": the opponent's, and on a broadcast both sides'.
  const units = new Map();
  const unitFor = (side, species) => {
    const entry = entryOf(ctx, species);
    if (!entry) return null;
    const mega = megaOf.get(`${side}:${baseId(species)}`) ?? null;
    const id = `${side}:${mega ? baseId(species) : entry.id}`;
    if (!units.has(id)) {
      const base = entryOf(ctx, entry.baseSpecies) ?? entry;
      const reveal = reveals.get(`${side}:${entry.id}`) ?? reveals.get(`${side}:${base.id}`) ?? {};
      // The sheet shows the form the Pokémon starts in: a Mega form keeps its nature, and has an ability and an item of
      // its own. Other forms (Rotom-Wash, Indeedee-F) are on the sheet as themselves.
      const sheets = side === 'opp' ? oppSheet : ownSheet;
      const shown = sheets.get(entry.id) ?? sheets.get(base.id) ?? {};
      const sheet = mega ? { nature: shown.nature } : shown;
      const item = mega ? megaStone(ctx, mega.name) : sheet.item ?? reveal.item ?? null;
      const ability = shown.ability ?? reveal.ability ?? null; // of the form it starts in
      // The sheet names the form. Otherwise every form the name can stand for that can have the ability it showed.
      // The forms its plain name can stand for, and the one somebody chose among them.
      const choices = mega ? [] : formsOf(ctx, base);
      const picked = choices.length > 1 ? choices.find((f) => f.name === chosen[`${side}:${base.name}`]) ?? null : null;
      const named = picked ? [picked] : !mega && entryOf(ctx, shown.form)?.baseSpecies === base.name ? [entryOf(ctx, shown.form)] : formsOf(ctx, entry);
      const able = named.filter((f) => !ability || (f.abilities ?? []).some((a) => normalizeId(a) === normalizeId(ability)));
      const forms = mega ? [mega] : picked ? [picked] : able.length ? able : named;
      const form = forms[0];
      // A pasted set is the only one it can be.
      const exact = side === 'you' ? [pasteSets, screenSets].map((sets) => sets.get(entry.id) ?? sets.get(base.id)).find(Boolean) : null;
      // An ability nobody showed is part of what is worked out: each one it can have is tested. Not for a Pokémon that
      // Mega Evolves (two forms, two abilities), nor on a broadcast, where each reading is a question about two sets.
      const abilities = side === 'opp' && !joint && !mega && !ability && !exact;
      let candidates = opponentCandidates(ctx, form.name, { item, ability: mega ? null : ability, nature: sheet.nature, abilities }).map((c) => ({ ...c, form: form.name }));
      if (forms.length > 1) {
        // Each form's listed sets, weighed by how much the form is played.
        const played = forms.reduce((n, f) => n + (f.champions?.usageCount || 1), 0);
        candidates = forms.flatMap((f) => opponentCandidates(ctx, f.name, { item, ability, nature: sheet.nature, abilities }).map((c) => ({ ...c, form: f.name, id: `${f.name}: ${c.id}`, ...(c.set ? { set: `${f.name}: ${c.set}` } : {}), weight: c.share * (f.champions?.usageCount || 1) / played })));
        for (const c of candidates) c.share = c.weight;
        candidates.sort((a, b) => b.weight - a.weight);
      }
      if (exact) {
        const state = sideState(ctx, null, { set: exact });
        candidates = [{ id: 'paste', form: form.name, spread: `${state.nature}:${STAT_KEYS.map((k) => state.sp[k] ?? 0).join('/')}`, item: state.item?.name ?? 'none', source: 'paste', weight: 1, share: 1, state: mega ? { ...state, pokemon: mega, ability: sideState(ctx, mega.name, {}).ability } : state }];
      }
      // What the sheet fixed, for the report.
      const fromSheet = [sheet.item && 'item', sheet.ability && 'ability', sheet.nature && 'nature'].filter(Boolean);
      units.set(id, { side, species: mega ? mega.name.replace(/-Mega(-[XYZ])?$/, '') : entry.name, form, forms: exact ? [form] : forms, mega, ability, exact: Boolean(exact), itemKnown: Boolean(item || exact), open: candidates.some((c) => c.ability), candidates, checks: [], misread: new Set(), sheet: fromSheet, nature: sheet.nature ?? null, base: base.name, choices: exact || choices.length < 2 ? [] : choices.map((f) => f.name), picked: picked?.name ?? null });
    }
    return units.get(id);
  };
  const oppFor = (species) => unitFor('opp', species);
  // What the form on the field changes in the candidate sets: a Pokémon that Mega Evolves in this game is read before
  // that too, with the stats and ability it had then.
  const formState = (t, species) => {
    // A candidate set carries its own form; only a Pokémon that Mega Evolves is seen in two.
    if (!t.mega) return {};
    const entry = entryOf(ctx, species);
    if (entry.id === t.form.id) return {};
    const has = (entry.abilities ?? []).some((a) => normalizeId(a) === normalizeId(t.ability));
    return { pokemon: entry, ability: sideState(ctx, entry.name, has && !isMega(entry) ? { ability: t.ability } : {}).ability };
  };
  // Sturdy is only sure where the ability is. Of a Pokémon that may have it: { sturdy, other }, the ability and what it
  // has otherwise; null for one that cannot have it, or whose ability is known.
  const maybeSturdy = (t, species) => {
    const entry = entryOf(ctx, species);
    const abilities = entry.abilities ?? [];
    // Where each ability is tested as a set of its own, the sets with Sturdy have it and the others do not.
    if (t.open || abilities.length < 2 || (t.ability && !isMega(entry)) || !abilities.some((a) => normalizeId(a) === 'sturdy')) return null;
    const usual = sideState(ctx, entry.name, {}).ability;
    const as = (ability) => sideState(ctx, entry.name, { ability }).ability;
    return { sturdy: as('Sturdy'), other: usual.id === 'sturdy' ? as(abilities.find((a) => normalizeId(a) !== 'sturdy')) : usual };
  };

  const active = new Map();
  const stages = new Map();
  const consumed = new Set();
  const hitsReceived = new Map();
  const hpShare = new Map(); // "side:id" -> percent of its HP, as last read
  const statuses = new Map(); // "side:id" -> the engine's word for its status
  const fieldAbility = new Map(); // "side:id" -> its ability, where it is sure
  let field = {};
  let nextField = null; // the field the next choose screen shows: whether a Tailwind or Trick Room of this turn took hold
  let coming = new Map(); // "side:id" -> a status the next choose screen shows and this one did not: taken some time this turn
  let helped = new Set(); // "side:id" of each Pokémon given a Helping Hand this turn
  const history = new History(); // what earlier moves left on each Pokémon and on this turn (review-history.mjs)
  let turn = 0;
  let game = 0;
  let moves = [];
  const links = []; // on a broadcast: each reading as a question about two sets (joint-sets.mjs)
  const notes = [];
  const turnNotes = new Map();
  const turnName = () => (matches.length > 1 ? `G${matches[game]?.game ?? game + 1} T${turn}` : turn);
  const addNote = (text) => {
    if (!turnNotes.has(turnName())) turnNotes.set(turnName(), []);
    turnNotes.get(turnName()).push(text);
  };
  const ref = (side, species) => `${side}:${baseId(species)}`;
  // Everything a move meets: what changes during its turn, also by the move itself, must not reach back to it.
  const boardNow = () => ({ field, stages: new Map(stages), consumed: new Set(consumed), statuses: new Map(statuses), hp: new Map(hpShare), helped: new Set(helped), past: history.snapshot(), active: new Map(active), itemMoved: new Set(itemMoved) });
  const stateFor = (board, side, species, base) => {
    const id = ref(side, species);
    const gone = board.consumed.has(id);
    return withHistory(board.past, id, {
      ...base,
      stages: board.stages.get(id) ?? NO_STAGES,
      itemConsumed: gone || undefined,
      ...(gone ? { item: null } : {}),
      status: board.statuses.get(id) ?? '',
      tailwind: Boolean(board.field.tailwind?.[side]),
    });
  };
  const abilityOn = (side, species) => {
    const entry = entryOf(ctx, species);
    if (!entry) return '';
    if (isMega(entry)) return normalizeId(entry.abilities?.[0]);
    const sheet = side === 'opp' ? oppSheet : ownSheet;
    // The log gives a Mega's ability under its first name too, so only one this form can have is taken.
    const can = (entry.abilities ?? []).map(normalizeId);
    return [fieldAbility.get(ref(side, species)), sheet.get(entry.id)?.ability, reveals.get(`${side}:${entry.id}`)?.ability, can.length === 1 ? can[0] : ''].map(normalizeId).find((a) => can.includes(a)) ?? '';
  };
  // The field for a hit, or for who moves first when no attacker is given.
  const fieldFor = (board, attacker = null, target = null) => {
    const f = board.field;
    const on = [...board.active].map(([slot, species]) => [slot.split('.')[0], species]);
    const screens = target && !BREAKS_SCREENS.has(attacker.moveEntry?.id) ? f.screens?.[target.side] ?? [] : [];
    return createField({
      format: 'doubles', weather: f.weather ?? '', terrain: f.terrain ?? '', trickRoom: Boolean(f.trickRoom),
      attackerSide: { helpingHand: Boolean(attacker && board.helped.has(ref(attacker.side, attacker.species))) },
      defenderSide: { reflect: screens.includes('Reflect'), lightScreen: screens.includes('Light Screen'), auroraVeil: screens.includes('Aurora Veil'), friendGuard: Boolean(target && on.some(([side, sp]) => side === target.side && baseId(sp) !== baseId(target.species) && abilityOn(side, sp) === 'friendguard')) },
      bystanderAbilities: on.map(([side, sp]) => abilityOn(side, sp)).filter((a) => FIELD_ABILITIES.has(a)),
    });
  };
  const comesIn = (side, species) => {
    const sets = ABILITY_FIELD[abilityOn(side, species)];
    if (sets) field = { ...field, ...sets };
  };
  let lastMove = null;
  let turnMoves = []; // every move this turn, for hits whose damage was never read
  let at = 0; // the line of the event being read, so a reading can be shown at its step
  const picked = new Map(); // "side:id" of a Pokémon on the field -> the move it picked since it came in
  const readings = new Map(); // check -> how to test it against any stat points (spread-search.mjs)
  const itemUnknown = new Set(); // "side:id" of each Pokémon whose item may not be the one it came with
  const itemMoved = new Set(); // the same, without those whose item was only aimed at: a hit that was blocked, a Mega Stone
  let itemsTaken = []; // the same, of the last move's targets: they had their item when it hit them
  const aimed = new Set(); // "side:id" of each Pokémon a move that takes items was used on this turn, with no hit read
  let called = new Set(); // "side:id" of each Pokémon that used a move this turn which uses another one
  const landed = new Set(); // "side:id" of each Pokémon the last move hit
  const fainted = new Set(); // "side:id" of each Pokémon that fainted this game
  const lasting = new Map(); // 'weather' | 'terrain' | 'screen|name|side' -> { value, since, by, side, known } of what is on now and who set it
  let counted = true; // every choose screen since the game began is in the log, so turns can be counted
  let quiet = null; // what this turn's HP readings may still say of an item, judged at the next choose screen
  let seeded = false; // a Leech Seed was used this game: HP moves between the sides at the end of each turn
  let worn = false; // a Curse or a Salt Cure was used this game: HP goes at the end of each turn
  let cameIn = []; // [side, species] of whoever came in this turn
  let roomed = false; // a Magic Room or an Embargo was used this game, by either side: items may be doing nothing
  let noBerry = false; // a Heal Block or a Psychic Noise was used this game: a berry may not have been eaten
  let abilityOdd = false; // a move changed or switched off an ability this turn
  let broke = false; // one of yours that can break through abilities was on the field this turn
  let stayed = new Set(); // their Pokémon on the field since this turn's choose screen, with no status on it
  const wished = new Set(); // the sides that used Wish this game: it heals a turn later, whoever stands there
  const lowAt = new Map(); // an opposing Pokémon -> the line of its first HP reading at three quarters or less (-1: its berry may be gone or stopped some other way). From there on a Sitrus Berry may be eaten already: half or less with a quarter back is at most that, also where the low point was not read
  const lastShare = new Map(); // an opposing Pokémon -> its HP as last read
  let ended = []; // a weather, terrain or screen that ended this turn, judged at the next choose screen: [{ key, rec, total }]
  const abilityUnknown = new Set(); // "side:id" of each Pokémon on the field whose ability may not be the one it came with
  const disguises = new Map(); // side -> whether a Zoroark is known on its team
  let bent = false; // a move this turn made another Pokémon move out of its turn
  let entered = []; // [side, species] of each Pokémon that came in (or Mega Evolved) since the last move
  let replayed = false; // a broadcast shows earlier moves again: what is read until the next choose screen is not this turn's
  let enduring = new Set(); // "side:id" of each Pokémon that used Endure this turn
  const evolved = new Set(); // "side:id" of each Pokémon that has Mega Evolved in this game, where the log has that line
  // The name of the form a Pokémon has on the field now, for the name a line gives it.
  const nameNow = (side, species) => {
    const id = ref(side, species), mega = megaOf.get(id);
    if (!mega || !megaRead.has(`${game}|${id}`)) return species;
    return evolved.has(id) ? mega.name : entryOf(ctx, mega.baseSpecies)?.name ?? species;
  };
  // An event with its Pokémon named that way.
  const asSeen = (e) => {
    if (!e.side || typeof e.species !== 'string' || e.type === 'mega' || e.type === 'reveal') return e;
    const species = nameNow(e.side, e.species);
    return species === e.species ? e : { ...e, species };
  };

  for (const [index, logged] of events.entries()) {
    at = index;
    const e = asSeen(logged);
    if (e.type === 'match' && index > events.indexOf(matches[0])) {
      // The next game of the same match: the sets are the same, everything else starts over.
      game += 1; turn = 0; field = {}; moves = []; turnMoves = []; lastMove = null; itemsTaken = [];
      for (const x of [active, stages, consumed, hitsReceived, hpShare, statuses, fieldAbility, picked, itemUnknown, itemMoved, landed, aimed, helped, enduring, called, fainted, evolved, abilityUnknown]) x.clear();
      bent = false; entered = [];
      lasting.clear(); counted = true; quiet = null; seeded = false; roomed = false; noBerry = false; abilityOdd = false; broke = false; stayed = new Set(); worn = false; cameIn = []; wished.clear(); lowAt.clear(); lastShare.clear(); ended = [];
      history.clear();
      replayed = false;
      continue;
    }
    if (['turn', 'switch', 'move'].includes(e.type)) {
      for (const id of itemsTaken) {
        itemUnknown.add(id);
        if (megaOf.has(id)) continue;
        // A status move (Trick) leaves no line to tell whether it worked. A hit without one was blocked, or not read.
        if (landed.has(id) || lastMove?.moveEntry?.category === 'Status') itemMoved.add(id); else aimed.add(id);
      }
      landed.clear();
      itemsTaken = [];
    }
    if (e.type === 'turn') {
      called = new Set();
      enduring = new Set();
      helped = new Set();
      replayed = false;
      bent = false;
      if (e.n !== turn + 1) { counted = false; lasting.clear(); quiet = null; ended = []; }
      if (quiet) checkQuiet(e);
      for (const x of ended) lasted(x.key, x.rec, x.total);
      ended = [];
      // A status counts against an ability only where it came in the turn that just ended, with the Pokémon on the
      // field from that turn's choose screen on, and nothing in that turn could have gone around the ability: a changed
      // ability, or one of yours that breaks through.
      const plain = e.n === turn + 1 && !abilityOdd && !broke, clean = stayed;
      cameIn = [];
      // An ability that came in with the leads set it, unless another lead could have: the log names the one it saw.
      if (e.n === 1) for (const [k, rec] of lasting) if (rec.ability && ['you', 'opp'].some((side) => Object.values(e.active?.[side] ?? {}).some((a) => a && !(side === rec.side && baseId(a.species) === baseId(rec.species)) && canHave(side, a.species, SETS_ON_ENTRY[rec.value] ?? [])))) lasting.delete(k);
      // HP at three quarters or less, or more HP than was last read with nothing read for it: a Sitrus Berry may be eaten.
      for (const a of Object.values(e.active?.opp ?? {})) {
        if (!a || a.hp?.pct == null) continue;
        const id = ref('opp', a.species), was = lastShare.get(id);
        if ((a.hp.pct <= 75 && !lowAt.has(id)) || (was != null && a.hp.pct > was + 1)) lowAt.set(id, -1);
        lastShare.set(id, a.hp.pct);
      }
      quiet = joint ? null : { n: e.n, at, active: e.active ?? {}, field: e.field ?? {}, hp: new Map(), moves: [], dealt: new Map(), left: new Map(), touched: [], swapped: new Set(), heals: new Set() };
      checkTurnsLeft(e);
      // The leads come in as the game starts; a later choose screen brings nobody in.
      entered = turn === 0 ? ['you', 'opp'].flatMap((side) => Object.values(e.active?.[side] ?? {}).map((a) => [side, a.species])) : [];
      turn = e.n;
      field = e.field ?? {};
      const next = events.slice(index + 1).find((x) => x.type === 'turn' || x.type === 'match' || x.type === 'end');
      nextField = next?.field ?? null;
      coming = new Map(['you', 'opp'].flatMap((side) => Object.values(next?.active?.[side] ?? {}).filter((a) => STATUS[a?.status]).map((a) => [ref(side, a.species), STATUS[a.status]])));
      moves = [];
      abilityOdd = false;
      turnMoves = [];
      lastMove = null;
      active.clear();
      for (const side of ['you', 'opp']) {
        for (const [slot, a] of Object.entries(e.active?.[side] ?? {})) {
          active.set(key(side, slot), nameNow(side, a.species));
          const share = a.hp?.pct ?? (a.hp?.max ? a.hp.cur / a.hp.max * 100 : null);
          // It has less HP than was read last, so the hit may have landed.
          if (aimed.has(ref(side, a.species)) && !(share >= (hpShare.get(ref(side, a.species)) ?? 101))) itemMoved.add(ref(side, a.species));
          if (share != null) hpShare.set(ref(side, a.species), share);
          if (STATUS[a.status]) statuses.set(ref(side, a.species), STATUS[a.status]); else statuses.delete(ref(side, a.species));
          if (coming.get(ref(side, a.species)) === STATUS[a.status]) coming.delete(ref(side, a.species));
          fainted.delete(ref(side, a.species));
          if (side === 'opp' && a.status && plain && clean.has(ref(side, a.species))) checkStatus(a);
        }
      }
      stayed = new Set(Object.values(e.active?.opp ?? {}).filter((a) => a && !a.status).map((a) => ref('opp', a.species)));
      broke = Object.values(e.active?.you ?? {}).some((a) => a && breaks(a.species));
      aimed.clear();
      const there = [...active].map(([slot, species]) => ref(slot.split('.')[0], species));
      history.newTurn();
      history.onField(there, (id) => fallen(id.split(':')[0]));
      for (const id of picked.keys()) if (!there.includes(id)) picked.delete(id);
      continue;
    }
    if (e.type === 'switch') {
      if (e.out) stayed.delete(ref(e.side, e.out));
      if (e.side === 'you' && e.in && breaks(e.in)) broke = true;
      if (e.out) { history.leaves(ref(e.side, e.out)); abilityUnknown.delete(ref(e.side, e.out)); quiet?.swapped.add(ref(e.side, e.out)); }
      if (e.in) {
        quiet?.swapped.add(ref(e.side, e.in));
        cameIn.push([e.side, e.in]);
        abilityUnknown.delete(ref(e.side, e.in));
        entered.push([e.side, e.in]);
        active.set(key(e.side, e.slot), e.in);
        stages.delete(`${e.side}:${baseId(e.in)}`);
        picked.delete(ref(e.side, e.in));
        history.comesIn(ref(e.side, e.in), fallen(e.side));
        comesIn(e.side, e.in);
      }
      continue;
    }
    if (e.type === 'mega') {
      active.set(key(e.side, e.slot), e.form);
      evolved.add(ref(e.side, e.form));
      history.megaEvolves(ref(e.side, e.form));
      entered.push([e.side, e.form]);
      comesIn(e.side, e.form);
      continue;
    }
    if (e.type === 'faint') {
      active.delete(key(e.side, e.slot));
      fainted.add(ref(e.side, e.species));
      abilityUnknown.delete(ref(e.side, e.species));
      history.leaves(ref(e.side, e.species));
      continue;
    }
    if (e.type === 'stat') {
      const id = `${e.side}:${baseId(e.species)}`;
      const s = { ...(stages.get(id) ?? NO_STAGES) };
      for (const [k, v] of Object.entries(e.stages ?? {})) s[k] = Math.max(-6, Math.min(6, (s[k] ?? 0) + v));
      stages.set(id, s);
      history.statChanged(id, e.stages);
      if (!replayed) checkDrop(e);
      continue;
    }
    if (e.type === 'reveal' && e.item && CONSUMABLE.test(e.item) && !FRISKED.test(e.raw ?? '')) {
      consumed.add(`${e.side}:${baseId(e.species)}`);
      continue;
    }
    if (e.type === 'reveal' && e.ability) {
      // An ability known before has done its part when its Pokémon came in; read again, it undoes nothing set since.
      const before = fieldAbility.get(ref(e.side, e.species));
      fieldAbility.set(ref(e.side, e.species), e.ability);
      if (normalizeId(before) !== normalizeId(e.ability)) comesIn(e.side, e.species);
      continue;
    }
    if (joint && e.type === 'move' && !replayed && entryOf(ctx, e.species)) {
      const id = ref(e.side, e.species);
      const again = moves.some((m) => ref(m.side, m.species) === id) && !called.has(id) && !ctx.moveLookup.get(normalizeId(e.move))?.flags?.dance;
      // A Pokémon that has fainted, or has moved already, is seen in a highlight (or in a turn whose start was not read).
      replayed = fainted.has(id) || again;
      if (replayed) addNote(`from ${e.species}'s ${e.move} on: not checked, it ${fainted.has(id) ? 'had fainted' : 'had moved already'}, so this is a replay or another turn`);
    }
    if (replayed && ['move', 'hp', 'stat'].includes(e.type)) continue;
    if (e.type === 'move') {
      const move = ctx.moveLookup.get(normalizeId(e.move));
      const m = { ...e, at, moveEntry: move, priority: move?.priority ?? 0, board: boardNow(), hitsReceived: hitsReceived.get(ref(e.side, e.species)) ?? 0, fallen: fallen(e.side) };
      lastMove = m;
      turnMoves.push(m);
      if (turn > 0) {
        // A second move in one turn (Instruct, Dancer) says nothing of the order.
        if (!moves.some((x) => x.side === m.side && x.species === m.species)) {
          for (const earlier of moves) checkOrder(earlier, m);
          moves.push(m);
        }
      }
      entered = [];
      quiet?.moves.push(m);
      ended = [];
      if (move?.flags?.heal || move?.id === 'pollenpuff') quiet?.heals.add(m.side);
      if (move?.id === 'wish') wished.add(m.side);
      if (move?.id === 'leechseed') seeded = true;
      if (['magicroom', 'embargo'].includes(move?.id)) roomed = true;
      if (['healblock', 'psychicnoise'].includes(move?.id)) noBerry = true;
      if (['curse', 'saltcure'].includes(move?.id)) worn = true;
      if (STOPS_BERRY.has(move?.id)) for (const [slot, species] of active) if (slot.startsWith('opp')) lowAt.set(ref('opp', species), -1);
      if (BENDS_ORDER.has(move?.id)) bent = true;
      // From here on its user and whoever it was used on may have another ability, or none.
      if (CHANGES_ABILITY.has(move?.id)) abilityOdd = true;
      if (CHANGES_ABILITY.has(move?.id)) for (const slot of [key(m.side, m.slot), ...(m.targets?.length ? m.targets : active.keys())]) if (active.has(slot)) abilityUnknown.add(ref(slot.split('.')[0], active.get(slot)));
      checkItem(m);
      if (move) changesField(m, move);
      if (move) {
        const targets = (m.targets ?? []).map((slot) => active.has(slot) && ref(slot.split('.')[0], active.get(slot))).filter(Boolean);
        history.uses(ref(m.side, m.species), move, targets, (id) => turnMoves.some((x) => x.moveEntry?.stallingMove && ref(x.side, x.species) === id));
      }
      continue;
    }
    if (e.type === 'field' && !replayed) { checkLasting(e); continue; }
    // Whoever is hit, by its partner too. The hit comes after the board it met was taken.
    if (e.type === 'hp' && e.side && entryOf(ctx, e.species)) {
      if (quiet) {
        const id = ref(e.side, e.species);
        if (!quiet.hp.has(id)) quiet.hp.set(id, []);
        quiet.hp.get(id).push({ at, e, by: e.cause === 'move' ? lastMove : null });
      }
      if (e.side === 'opp' && e.to != null) {
        const id = ref('opp', e.species);
        if (e.to <= 75 && !lowAt.has(id)) lowAt.set(id, at);
        lastShare.set(id, e.to);
      }
      if (e.cause === 'move' && lastMove) history.hit(ref(e.side, e.species), ref(lastMove.side, lastMove.species), lastMove.moveEntry, e);
      else history.hurtOtherwise(ref(e.side, e.species), e);
      // A touch passes Mummy on (or swaps Wandering Spirit) between the two.
      if (e.cause === 'move' && lastMove?.moveEntry?.flags?.contact && [[e.side, e.species], [lastMove.side, lastMove.species]].some(([side, sp]) => canHave(side, sp, SPREADS_BY_CONTACT))) {
        abilityUnknown.add(ref(e.side, e.species)); abilityUnknown.add(ref(lastMove.side, lastMove.species)); abilityOdd = true;
      }
    }
    if (e.type === 'hp' && e.cause === 'move' && lastMove && lastMove.side !== e.side) {
      lastMove.read = true;
      if (e.effect !== 'immune') landed.add(ref(e.side, e.species));
      noteHit(lastMove, e);
      checkHit(lastMove, e);
      setHp(e);
      continue;
    }
    if (e.type === 'hp') setHp(e);
  }

  // How many of a side have fainted so far.
  function fallen(side) { return [...fainted].filter((id) => id.startsWith(`${side}:`)).length; }

  function setHp(e) {
    if (e.to == null) { hpShare.set(ref(e.side, e.species), null); return; }
    const max = e.unit === 'hp' ? observedMaxHp.get(baseId(e.species)) : 100;
    if (max) hpShare.set(ref(e.side, e.species), e.to / max * 100);
  }

  // A Tailwind, a Trick Room or a screen counts from the move on when the next choose screen has it (or there is none).
  function changesField(m, move) {
    const holds = (test) => !nextField || test(nextField);
    const other = m.side === 'you' ? 'opp' : 'you';
    if (BREAKS_SCREENS.has(move.id)) field = { ...field, screens: { ...field.screens, [other]: (field.screens?.[other] ?? []).filter((x) => nextField?.screens?.[other]?.includes(x)) } };
    if (ENDS_TERRAIN.has(move.id) && nextField?.terrain !== field.terrain) field = { ...field, terrain: '' };
    if (MOVE_FIELD[move.id]) field = { ...field, ...MOVE_FIELD[move.id] };
    if (move.id === 'tailwind' && holds((f) => f.tailwind?.[m.side])) field = { ...field, tailwind: { ...field.tailwind, [m.side]: true } };
    if (move.id === 'trickroom' && holds((f) => Boolean(f.trickRoom) !== Boolean(field.trickRoom))) field = { ...field, trickRoom: !field.trickRoom };
    if (SCREEN_MOVES[move.id] && holds((f) => f.screens?.[m.side]?.includes(SCREEN_MOVES[move.id]))) field = { ...field, screens: { ...field.screens, [m.side]: [...field.screens?.[m.side] ?? [], SCREEN_MOVES[move.id]] } };
    if (move.id === 'helpinghand') for (const [slot, species] of active) if (slot.startsWith(`${m.side}.`) && slot !== key(m.side, m.slot)) helped.add(ref(m.side, species));
  }


  // Why a reading of this Pokémon can't be worked out at this move, or '': something about it changed that turn and the
  // log does not say when, or what it holds now. stat: 'spe' for its Speed.
  function unsettled(m, side, species, stat) {
    const id = ref(side, species);
    if (m.board.itemMoved.has(id) && !m.board.consumed.has(id)) return 'its item may have changed hands';
    if (stat !== 'spe' && unknownTypes(m.board.past, id)) return 'it took another Pokémon\'s types';
    if (stat === 'spe' && coming.get(id) === 'paralysis') return 'it was paralyzed some time this turn';
    return '';
  }

  // A status the next choose screen shows on either side, taken some time this turn, that would change this hit.
  function statusOpen(m, hp) {
    const [a, b] = [ref(m.side, m.species), ref(hp.side, hp.species)].map((id) => coming.get(id));
    if (!a && !b) return '';
    const as = (side, species, status) => {
      const entry = formInGame(ctx, entryOf(ctx, species)), shown = abilityOn(side, species);
      return { ...sideState(ctx, entry.name, shown ? { ability: shown } : {}), status: status ?? m.board.statuses.get(ref(side, species)) ?? '' };
    };
    const size = (x, y) => { const r = calculateDamage({ attacker: x.pokemon, defender: y.pokemon, move: m.moveEntry, attackerState: x, defenderState: y, field: fieldFor(m.board, m, hp), critical: false, moveOptions: {} }); return `${r.minDamage}/${r.maxDamage}`; };
    if (!entryOf(ctx, m.species) || !entryOf(ctx, hp.species)) return '';
    return size(as(m.side, m.species), as(hp.side, hp.species)) === size(as(m.side, m.species, a), as(hp.side, hp.species, b)) ? '' : 'a status that changes it was taken some time this turn';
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

  // ---------- what was seen happening that an ability forbids ----------

  // Whether a Pokémon can have one of these abilities: the one it is known to have, or any its species can.
  function canHave(side, species, ids) {
    const entry = entryOf(ctx, species);
    const known = side === 'you' && ownFor(species)?.source === 'paste' ? ownFor(species).state.ability?.id : abilityOn(side, species);
    return known ? ids.includes(normalizeId(known)) : (entry?.abilities ?? []).some((a) => ids.includes(normalizeId(a)));
  }
  // A Flying move of a Pokémon that can have Gale Wings, with its HP unread: the ability works at full HP only.
  function galeOpen(m) { return m.moveEntry?.type === 'Flying' && canHave(m.side, m.species, ['galewings']) && m.board.hp.get(ref(m.side, m.species)) == null; }
  // Your move goes through the target's ability.
  function mayBreak(species) { return canHave('you', species, BREAKS_ABILITIES); }
  // The same, counting the Mega form it can become: that form's ability is its own.
  function breaks(species) { return mayBreak(species) || (megaOf.get(`you:${baseId(species)}`)?.abilities ?? []).some((a) => BREAKS_ABILITIES.includes(normalizeId(a))); }
  // A side that may have a Zoroark on the field under another name: what its Pokémon are seen doing is not known to be theirs.
  function mayDisguise(side) {
    if (!disguises.has(side)) {
      const names = [...(side === 'opp' ? match.oppPreview ?? [] : []), ...events.flatMap((e) => (e.side === side ? [e.species, e.in, e.out] : e.type === 'turn' ? Object.values(e.active?.[side] ?? {}).map((a) => a?.species) : []))];
      disguises.set(side, names.some((n) => typeof n === 'string' && /^zoroark/i.test(n)));
    }
    return disguises.get(side);
  }
  // Its ability now is the one it came with, and what it is seen doing is its own.
  function abilityStands(side, species) {
    return !abilityUnknown.has(ref(side, species)) && !mayDisguise(side) && !canHave(side, species, TAKES_ANOTHER);
  }
  // The move's name was read for sure, or a line after it names the move as what changed the field.
  function moveSure(m) {
    if (m.conf !== 'unsure') return true;
    for (const e of events.slice(m.at + 1)) {
      if (['move', 'turn', 'match', 'end'].includes(e.type)) return false;
      if (e.type === 'field' && e.by?.side === m.side && normalizeId(e.by.move) === normalizeId(m.move)) return true;
    }
    return false;
  }
  // `seen` happened to an opposing Pokémon, which the abilities `ids` would have stopped: it has none of them. Said once
  // per rule. Like an item rule it is never weighed against the readings.
  function forbids(species, rule, ids, seen) {
    if (joint || !abilityStands('opp', species)) return;
    const t = unitFor('opp', species);
    if (!t || t.mega || t.checks.some((c) => c.rule === rule) || t.misread.has(rule)) return;
    const has = (c) => ids.includes(normalizeId(c.state.ability?.id ?? c.state.ability?.name));
    const named = [...new Set(t.candidates.filter(has).map((c) => c.state.ability.name))];
    if (!named.length) return;
    const text = `${seen}, so its ability is not ${listed(named, 'or')}`;
    const fits = t.candidates.map((c) => ({ id: c.id, ok: !has(c) }));
    // An ability that was shown stands, and so does the only one it can have: then something was misread.
    const earlier = t.checks.filter((c) => c.kind === 'ability');
    if (!t.open || !fits.some((f, i) => f.ok && earlier.every((c) => c.fits[i].ok))) {
      addNote(`${text}, but ${!t.open ? `it ${t.ability ? 'was shown to have' : 'can only have'} ${t.candidates[0].state.ability?.name}` : 'that leaves it no ability'}: something is likely misread, so this is not counted`);
      t.misread.add(rule);
      return;
    }
    t.checks.push({ turn, game, at, kind: 'ability', rule, text, said: { abilities: named }, fits, assumed: false });
    addNote(text);
  }
  // A status on the choose screen.
  function checkStatus(a) {
    if (!STATUS_WORD[a.status] || !entryOf(ctx, a.species)) return;
    forbids(a.species, `status-${a.status}`, [...KEEPS_OFF[a.status], ...KEEPS_ALL_OFF], `${a.species} is ${STATUS_WORD[a.status]}`);
  }
  // A stat of theirs that fell: to Intimidate, when one of yours that can have it came in and no move was made since;
  // or to your move, when that move lowers just these stats. A Pokémon's own move, or a stat the move does not lower,
  // says nothing.
  function checkDrop(e) {
    if (e.side !== 'opp' || e.conf === 'unsure' || !entryOf(ctx, e.species)) return;
    const fell = Object.entries(e.stages ?? {});
    if (!fell.length || fell.some(([, n]) => !(n < 0))) return;
    const words = listed(fell.map(([k]) => STAT_WORDS[k] ?? k));
    const stops = [...KEEPS_STATS, ...fell.flatMap(([k]) => KEEPS_STAT[k] ?? [])];
    if (fell.length === 1 && e.stages.atk === -1 && entered.some(([side, sp]) => side === 'you' && canHave('you', sp, ['intimidate']))) {
      forbids(e.species, 'intimidate', [...stops, ...NOT_INTIMIDATED], `${e.species}'s Attack fell to Intimidate`);
      return;
    }
    const m = lastMove, move = m?.moveEntry;
    if (!move || m.side !== 'you' || m.conf === 'unsure' || entered.length || move.target === 'self' || mayBreak(m.species)) return;
    const lowers = move.category === 'Status' ? move.boosts : move.secondary?.chance === 100 ? move.secondary.boosts : null;
    if (!lowers || fell.length !== Object.keys(lowers).length || fell.some(([k, n]) => lowers[k] !== n)) return;
    if (m.targets?.length && !/^all/.test(move.target ?? '') && !m.targets.includes(key('opp', e.slot))) return;
    forbids(e.species, `drop-${fell.map(([k]) => k).join('-')}`, stops, `${e.species}'s ${words} fell to ${m.move}`);
  }

  // What picking this move says of the item: a Choice item allows one move until its holder leaves the field, and
  // an Assault Vest no status move.
  function checkItem(m) {
    const move = m.moveEntry;
    if (!move) return;
    if (move.id === 'instruct') for (const slot of m.targets?.length ? m.targets : active.keys()) called.add(ref(slot.split('.')[0], active.get(slot)));
    if (move.id === 'revivalblessing') for (const id of fainted) if (id.startsWith(`${m.side}:`)) fainted.delete(id);
    if (move.id === 'endure') enduring.add(`${m.side}:${baseId(m.species)}`);
    if (m.side === 'opp' || joint) checkPick(m, move);
    if (CHANGES_OWN_ITEM.has(move.id)) {
      itemUnknown.add(ref(m.side, m.species));
      if (!megaOf.has(ref(m.side, m.species))) itemMoved.add(ref(m.side, m.species));
    }
    if (CHANGES_TARGET_ITEM.has(move.id)) {
      // A target that was not read could be anyone else, the partner too; Corrosive Gas reaches everyone else.
      const others = [...active.keys()].filter((ref) => ref !== key(m.side, m.slot));
      const targets = m.targets?.length && move.id !== 'corrosivegas' ? m.targets : others;
      itemsTaken = targets.map((ref) => `${ref.split('.')[0]}:${baseId(active.get(ref))}`);
    }
  }

  // What was read rules an item out for every spread: `impossible(item)` says which. Said once per rule, never weighed.
  // shown: how to name the item it was shown to hold, where that speaks against the rule.
  function itemRule(side, species, rule, text, impossible, said, shown = () => 'one', step = at) {
    const t = unitFor(side, species);
    if (!t || t.checks.some((c) => c.rule === rule)) return; // said once: it does not change
    const fits = t.candidates.map((c) => ({ id: c.id, ok: !impossible(c.item) }));
    if (fits.every((f) => f.ok)) return;
    // An item that was shown stands: then something was misread, which says nothing of the spread.
    if (t.itemKnown) {
      if (!t.misread.has(rule)) addNote(`${text}, but it was shown to hold ${shown(t.candidates[0].item)}: one of these is likely misread, so this is not counted`);
      t.misread.add(rule);
      return;
    }
    t.checks.push({ turn, game, at: step, kind: 'item', rule, text, said, fits, assumed: false });
    addNote(`${text}: ${summarizeFits(t, fits)}`);
  }

  // ---------- an item, from how long what its holder set lasted ----------

  // The item that makes it last eight turns instead of five.
  function extender(what, value) { return what === 'weather' ? ROCKS[value] : what === 'terrain' ? 'Terrain Extender' : 'Light Clay'; }
  function lastingWord(what, value) { return what === 'weather' ? WEATHER_WORD[value] ?? value : what === 'terrain' ? `${value[0].toUpperCase()}${value.slice(1)} Terrain` : value; }
  // `total` turns is how long it was seen to last: five rules the item out, eight proves it.
  function lasted(key, rec, total) {
    const item = extender(rec.what, rec.value);
    if (!item || !LASTS.includes(total) || !rec.known || (rec.side !== 'opp' && !joint)) return;
    // Its item may be doing nothing, or the Pokémon the log names may be a Zoroark shown as it.
    if (roomed || mayDisguise(rec.side)) return;
    const long = total === LASTS[1];
    const text = `The ${lastingWord(rec.what, rec.value)} ${rec.species} set lasted ${total} turns, so it holds ${long ? an(item) : `no ${item}`}`;
    itemRule(rec.side, rec.species, `lasts-${rec.what}`, text, (held) => (held === item) !== long, { what: rec.what, value: rec.value, turns: total, item, holds: long }, an);
  }
  // A weather, a terrain or a screen starts or ends. The turn a move sets it in is the first of its five (or eight, with
  // the item), so it ends at the end of turn S + 4; what the leads' abilities set lasts through turn 5. `since` is the
  // last turn before its first. What an ability sets later is not counted: it may have come in at the start of a turn
  // or at its end, and the count differs by one.
  function checkLasting(e) {
    if (!['weather', 'terrain', 'screen'].includes(e.what)) return;
    const key = e.what === 'screen' ? `screen|${e.value}|${e.side}` : e.what;
    const rec = lasting.get(key);
    if (e.on) {
      lasting.delete(key);
      // Whose it is, with the item it came with, and from when: not when it was already on when first seen.
      const by = e.by?.species && entryOf(ctx, e.by.species) ? e.by : null;
      const since = e.by?.move ? (turn >= 1 ? turn - 1 : null) : e.by?.ability && turn === 0 ? 0 : null;
      if (by && !e.late && counted && since != null) lasting.set(key, { what: e.what, value: e.value, since, ability: Boolean(e.by.ability) && !e.by.move, side: by.side, species: by.species, known: !itemUnknown.has(ref(by.side, by.species)) });
      return;
    }
    lasting.delete(key);
    if (!rec || rec.value !== e.value || !counted || e.late) return;
    // Ended by a move, it says nothing of how long it would have lasted.
    const breaks = e.what === 'screen' ? new Set([...BREAKS_SCREENS, 'courtchange']) : e.what === 'terrain' ? ENDS_TERRAIN : new Set();
    if (turnMoves.some((m) => !m.moveEntry || breaks.has(m.moveEntry.id))) return;
    if (e.what === 'screen' && cameIn.some(([side, species]) => canHave(side, species, ['screencleaner']))) return;
    // It runs out at the end of a turn: a move that comes after it says a move ended it, so this waits for the choose screen.
    ended.push({ key, rec, total: turn - rec.since });
  }
  // The turns left that the choose screen shows for the weather, with the turns it has been on already.
  function checkTurnsLeft(e) {
    const rec = lasting.get('weather'), left = e.field?.weatherTurns;
    if (!rec || !counted || !Number.isInteger(left) || e.field?.weather !== rec.value) return;
    // The digit is one small read: it counts once two choose screens count the same total.
    const total = left + e.n - 1 - rec.since;
    rec.shown = rec.shown ?? new Map();
    rec.shown.set(total, (rec.shown.get(total) ?? 0) + 1);
    if (rec.shown.get(total) >= 2 && rec.shown.size === 1) lasted('weather', rec, total);
  }

  // ---------- an item, from HP that was read ----------

  // The turn that just ended, with the choose screen after it: HP that did not change is two readings, and where
  // nothing else touched the Pokémon between them it shows that its item did nothing.
  function checkQuiet(next) {
    const q = quiet;
    if (next.n !== q.n + 1) return;
    // An ability that was changed or switched off (Skill Swap, Entrainment, Gastro Acid): the abilities these rules
    // look for (Magic Guard, Long Reach, Unnerve) may stand where the catalog does not put them.
    if (abilityOdd || abilityUnknown.size) return;
    const grassy = [q.field.terrain, next.field?.terrain].includes('grassy');
    const shown = (screen, side, species) => Object.values(screen?.[side] ?? {}).find((a) => a && baseId(a.species) === baseId(species));
    const share = (a) => (a?.hp?.pct ?? null);
    for (const a of Object.values(q.active.opp ?? {})) {
      if (!a || !entryOf(ctx, a.species)) continue;
      const id = ref('opp', a.species), after = shown(next.active, 'opp', a.species);
      if (!after || q.swapped.has(id) || megaOf.has(id) || itemUnknown.has(id) || consumed.has(id) || mayDisguise('opp')) continue;
      const events = q.hp.get(id) ?? [];
      const now = share(after);
      if (now == null) continue;
      const sure = (x) => x.e.conf !== 'unsure' && x.e.src !== 'inferred' && x.e.to != null;
      // Life Orb: its move did damage, and from the last HP read before that move to the next choose screen nothing changed.
      const dealt = q.dealt.get(id);
      if (dealt && !grassy && !seeded && !roomed && !cameIn.some(([side]) => side === 'opp') && !wished.has('opp') && !q.heals.has('opp') && !dealt.moveEntry.drain && !canHave('opp', a.species, NO_ORB_LOSS)) {
        const before = events.filter((x) => x.at < dealt.at), later = events.filter((x) => x.at > dealt.at);
        const from = before.length ? (sure(before.at(-1)) ? before.at(-1).e.to : null) : share(a);
        if (from != null && !later.length && from === now && now > 0) {
          itemRule('opp', a.species, 'lifeorb', `${a.species} dealt damage with ${dealt.move} and its HP stayed at ${now}%, so it holds no Life Orb`, (item) => item === 'Life Orb', { move: dealt.move, hp: now }, an, dealt.at);
        }
      }
      // Sitrus Berry: a hit took it from above half to below, and it has no more on the next choose screen.
      const hit = q.left.get(id);
      if (hit && counted && !seeded && !roomed && !noBerry && !worn && lowAt.get(id) === hit.at && !STATUS[after.status] && !['sand'].includes(next.field?.weather) && ![...Object.values(q.active.you ?? {}), ...Object.values(next.active?.you ?? {}), ...cameIn.filter(([side]) => side === 'you').map(([, species]) => ({ species }))].some((x) => x && canHave('you', x.species, ['unnerve'])) && !canHave('opp', a.species, ['klutz'])) {
        const later = events.filter((x) => x.at > hit.at);
        // An attack after the hit may have reached it, and a move of its own may have cost it HP, with the line unread.
        const paid = q.moves.some((m) => m.at > hit.at && (!m.moveEntry || m.moveEntry.category !== 'Status' || COSTS_HP.has(m.moveEntry.id)));
        if (!later.length && !paid && Math.abs(now - hit.to) <= 1) {
          itemRule('opp', a.species, 'sitrus', `${a.species} was left at ${hit.to}% by ${hit.move} and is at ${now}% on the next choose screen, so it holds no Sitrus Berry`, (item) => item === 'Sitrus Berry', { move: hit.move, left: hit.to, hp: now }, an, hit.at);
        }
      }
    }
    // Rocky Helmet: your contact move hit it, and your Pokémon has the HP it had, with nothing else read for it.
    for (const touch of q.touched) {
      const me = shown(q.active, 'you', touch.species), after = shown(next.active, 'you', touch.species);
      const id = ref('you', touch.species);
      if (!me || !after || q.swapped.has(id) || (q.hp.get(id) ?? []).length || grassy || seeded || roomed || cameIn.some(([side]) => side === 'you') || wished.has('you') || q.heals.has('you') || canHave('you', touch.species, HEALED_BY_A_MOVE) || canHave('opp', touch.target, ['klutz'])) continue;
      if (me.hp?.cur == null || me.hp.cur !== after.hp?.cur) continue;
      itemRule('opp', touch.target, 'helmet', `your ${touch.species}'s ${touch.move} made contact with ${touch.target} and ${touch.species} lost no HP, so it holds no Rocky Helmet`, (item) => item === 'Rocky Helmet', { move: touch.move, other: touch.species }, an, touch.at);
    }
  }
  // A hit as the turn's HP rules need it: who dealt damage, who was left below half, whom your contact move touched.
  function noteHit(m, hp) {
    if (!quiet || !m.moveEntry || m.moveEntry.category === 'Status' || m.conf === 'unsure' || hp.conf === 'unsure' || hp.src === 'inferred' || hp.effect === 'immune') return;
    if (hp.from == null || hp.to == null || !(hp.from > hp.to)) return;
    const attacker = ref(m.side, m.species), target = ref(hp.side, hp.species);
    if (m.side === 'opp' && hp.side === 'you' && !quiet.dealt.has(attacker)) quiet.dealt.set(attacker, m);
    if (m.side !== 'you' || hp.side !== 'opp') return;
    const takes = CHANGES_TARGET_ITEM.has(m.moveEntry.id);
    if (hp.from > 75 && hp.to > 0 && hp.to <= 49 && !takes && lowAt.get(target) === at && !itemUnknown.has(target) && !m.board.itemMoved.has(target)) quiet.left.set(target, { at, to: hp.to, move: m.move });
    else quiet.left.delete(target);
    // Contact that the helmet answers: not through Long Reach, Protective Pads or a Punching Glove, nor felt with Magic Guard.
    const own = ownFor(m.species), held = normalizeId(own?.state.item?.name ?? '');
    const padded = held === 'protectivepads' || (held === 'punchingglove' && m.moveEntry.flags?.punch);
    // Your own item decides it too: so only with your set pasted and its item still its own; a Shell Bell gives HP back.
    const mine = ref('you', m.species), sure = own?.source === 'paste' && !itemUnknown.has(mine) && !m.board.itemMoved.has(mine) && held !== 'shellbell';
    if (sure && m.moveEntry.flags?.contact && !takes && !m.moveEntry.drain && !padded && !canHave('you', m.species, ['longreach', 'magicguard']) && !itemUnknown.has(target) && !megaOf.has(target) && !mayDisguise('opp')) {
      quiet.touched.push({ species: m.species, move: m.move, target: hp.species, at });
    }
  }

  function checkPick(m, move) {
    if (m.conf === 'unsure' || move.id === 'struggle') return;
    const id = baseId(m.species) && ref(m.side, m.species);
    // A move another move used, or Dancer copied, was not picked. After Transform the moves are another Pokémon's.
    if (!id || called.has(id) || (move.flags?.dance && (entryOf(ctx, m.species)?.abilities ?? []).map(normalizeId).includes('dancer'))) return;
    if (CALLS_A_MOVE.has(move.id)) called.add(id);
    if (move.id === 'transform' || itemUnknown.has(id)) return;
    const before = picked.get(id);
    picked.set(id, move);
    const says = (rule, text, impossible, said) => itemRule(m.side, m.species, rule, text, impossible, said);
    if (before && before.id !== move.id) says('choice', `${m.species} used ${before.name} and ${move.name} without leaving the field, so it holds no Choice item`, (item) => /^Choice /.test(item), { moves: [before.name, move.name] });
    if (move.category === 'Status') says('vest', `${m.species} used ${move.name}, a status move, so it holds no Assault Vest`, (item) => item === 'Assault Vest', { moves: [move.name] });
  }

  function checkOrder(first, second) {
    if (first.side === second.side && !joint) return; // your own two say nothing of the opponent
    if (bent) return;
    if (joint && (!priorityKnown(first) || !priorityKnown(second) || first.priority !== second.priority)) return;
    if ([first, second].some((m) => unsettled(first, m.side, m.species, 'spe'))) return;
    // The order is settled when the first of the two moves: what that move does (Icy Wind, Tailwind) comes after.
    const board = first.board;
    const trickRoom = Boolean(board.field.trickRoom);
    const f = fieldFor(board);
    if (joint) { linkOrder(first, second, board, f, trickRoom); return; }
    const mine = first.side === 'you' ? first : second;
    const theirs = first.side === 'opp' ? first : second;
    const o = ownFor(mine.species);
    const t = oppFor(theirs.species);
    if (!o || !t) return;
    if (!mine.moveEntry || !theirs.moveEntry || [mine, theirs].some((m) => m.moveEntry.id === 'grassyglide')) return;
    // A move whose priority goes by the ability (Prankster, Gale Wings) is read with each set's own ability, where the
    // log leaves no doubt of the ability or the move; your own, where your set is known.
    if (!priorityKnown(mine) && o.source !== 'paste') return;
    if (!priorityKnown(theirs) && !(abilityStands('opp', theirs.species) && !t.mega && moveSure(theirs))) return;
    if (galeOpen(mine) || galeOpen(theirs)) return;
    const myShare = board.hp.get(ref('you', mine.species));
    const myState = { ...stateFor(board, 'you', mine.species, o.state), ...(myShare == null ? {} : { currentHpFraction: Math.min(1, myShare / 100) }) }, mySpeed = finalSpeed(myState, f);
    const myPriority = effectivePriority(mine.moveEntry, myState, f);
    const oppFirst = first.side === 'opp';
    if (!oppFirst && jumpsAhead(myState)) return;
    const now = nowOf(t, theirs.species, board);
    // ahead: the set's move has a higher (1) or lower (-1) priority than yours, which settles the order whatever the
    // Speed. One that may have jumped ahead is as fast as it has to be.
    const measure = (state) => {
      const s = now(state), ahead = Math.sign(effectivePriority(theirs.moveEntry, s, f) - myPriority);
      // Stall moves last among moves of one priority, whatever its Speed: after yours it is as slow as it has to be.
      const any = oppFirst ? jumpsAhead(s) : s.ability?.id === 'stall';
      return { speed: ahead ? 0 : any ? mySpeed : finalSpeed(s, f), ahead };
    };
    const judge = ({ speed, ahead }) => (ahead ? ahead > 0 === oppFirst : speed === mySpeed || (speed > mySpeed) !== trickRoom === oppFirst);
    const measured = t.candidates.map((c) => measure(c.state));
    // A priority that decides the order against what was read rules its ability out, whatever the stat points of
    // either Pokémon are: so this holds where your own set is only assumed. Not for a move something else made it use.
    const wrong = t.candidates.filter((c, i) => measured[i].ahead && measured[i].ahead > 0 !== oppFirst);
    if (wrong.length && wrong.length < t.candidates.length && !priorityKnown(theirs) && !called.has(ref('opp', theirs.species)) && !theirs.moveEntry.flags?.dance) {
      const ids = [...new Set(wrong.map((c) => normalizeId(c.state.ability?.name)))];
      const mark = myPriority > 0 ? `, a move of priority +${myPriority}` : '';
      forbids(theirs.species, `order-${ids.join('-')}`, ids, `${theirs.species}'s ${theirs.move} came ${oppFirst ? 'before' : 'after'} your ${mine.species}'s ${mine.move}${mark}`);
    }
    // Priorities that differ for every set leave the Speed out of it.
    if (measured.every((m) => m.ahead)) return;
    const fits = t.candidates.map((c, i) => {
      const { speed, ahead } = measured[i], tie = !ahead && speed === mySpeed;
      return { id: c.id, ok: judge(measured[i]), tie, ...(ahead ? {} : { speed }), ...(tie ? { p: 0.5 } : {}) };
    });
    const verb = oppFirst ? 'before' : 'after';
    const text = `${theirs.species} (${theirs.move}) moved ${verb} your ${mine.species} (${mine.move}, Speed ${mySpeed}${trickRoom ? ', Trick Room' : ''})`;
    const assumed = o.source !== 'paste';
    const check = { turn, game, at, kind: 'speed', text, said: { other: mine.species, before: oppFirst, trickRoom }, fits, assumed };
    t.checks.push(check);
    readings.set(check, { measure, judge, as: (state) => ({ ...state, ...formState(t, theirs.species) }) });
    addNote(`${text}: ${summarizeFits(t, fits)}${assumed ? ASSUMED_NOTE : ''}`);
  }

  function checkHit(m, hp) {
    if (hp.effect === 'immune' || !m.moveEntry || m.moveEntry.category === 'Status') return;
    hitsReceived.set(ref(hp.side, hp.species), (hitsReceived.get(ref(hp.side, hp.species)) ?? 0) + 1);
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
      return;
    }
    // Knock Off takes the item it hits: from here on the target holds none.
    if (m.moveEntry.id === 'knockoff' && hp.from > hp.to && hp.to > 0 && !megaOf.has(ref(hp.side, hp.species))) consumed.add(ref(hp.side, hp.species));
    const why = unsettled(m, m.side, m.species) || unsettled(m, hp.side, hp.species) || statusOpen(m, hp)
      || (POWER_BY_HP.has(m.moveEntry.id) && m.board.hp.get(ref(m.side, m.species)) === null ? 'its own HP was not read' : '')
      || (galeOpen(m) && [...m.board.active].some(([slot, sp]) => slot.startsWith(`${hp.side}.`) && canHave(hp.side, sp, STOPS_PRIORITY)) ? 'its own HP was not read, so whether Gale Wings gave the move priority is not known' : '')
      || (openEffect(m.board.past, ref(hp.side, hp.species)) || ['burnup', 'doubleshock'].includes(openEffect(m.board.past, ref(m.side, m.species))) ? 'no hit of a move it used before was read, and what that move leaves on it goes by whether it hit' : '')
      || (AFTER_A_FAILURE.has(m.moveEntry.id) && mayHaveFailed(m.board.past, ref(m.side, m.species)) ? 'its power goes by whether the move before it failed' : '');
    if (why) {
      addNote(`${m.side === 'opp' ? '' : 'your '}${m.species}'s ${m.move} on ${hp.side === 'you' ? 'your ' : ''}${hp.species}: not checked, ${why}`);
      return;
    }
    // A spread move is weaker when it has more than one target, also one it missed or that protected itself.
    const board = m.board;
    const others = [...board.active.keys()].filter((slot) => slot !== key(m.side, m.slot) && (m.moveEntry.target === 'allAdjacent' || !slot.startsWith(`${m.side}.`)));
    const moveOptions = {
      ...(Math.max((m.targets ?? []).length, others.length) <= 1 ? { singleTarget: true } : {}), hitsReceived: m.hitsReceived,
      ...historyOptions(board.past, m.moveEntry, ref(m.side, m.species), ref(hp.side, hp.species), m.fallen),
    };
    const f = fieldFor(board, m, hp);
    const unsure = hp.conf === 'unsure' || hp.src === 'inferred' ? ' (HP reading unsure)' : '';
    if (joint) { linkHit(m, hp, board, f, moveOptions, unsure); return; }
    if (m.side === 'opp') {
      const t = oppFor(m.species);
      const o = ownFor(hp.species);
      if (!t || !o) return;
      const defender = stateFor(board, 'you', hp.species, o.state);
      const max = maxHp(defender);
      defender.currentHpFraction = Math.min(1, Math.max(hp.from, 1) / max);
      const observed = hp.from - hp.to;
      const ko = hp.to === 0;
      const now = nowOf(t, m.species, board);
      const hit = hitReading({ as: now, sides: (state) => ({ attacker: now(state), defender }), move: m.moveEntry, f, moveOptions, observed, ko, unit: 'hp', from: hp.from, holder: `you:${baseId(hp.species)}`, crit: hp.crit });
      const fits = t.candidates.map((c) => ({ id: c.id, ...hit.fit(c.state) }));
      const text = `${m.species}'s ${m.move} did ${observed} HP to your ${hp.species} (${hp.from}→${hp.to}${ko ? ', KO' : ''}${hp.crit ? ', crit' : ''})${unsure}`;
      const assumed = o.source !== 'paste';
      const check = { turn, game, at, kind: 'attack', text, said: { move: m.move, other: hp.species, amount: observed, ko, crit: Boolean(hp.crit) }, fits, unsure: Boolean(unsure), assumed };
      t.checks.push(check);
      readings.set(check, hit);
      addNote(`${text}: ${summarizeFits(t, fits)}${assumed ? ASSUMED_NOTE : ''}`);
    } else {
      const t = oppFor(hp.species);
      const o = ownFor(m.species);
      if (!t || !o) return;
      const attacker = stateFor(board, 'you', m.species, o.state);
      if (board.hp.get(ref('you', m.species)) != null) attacker.currentHpFraction = Math.max(board.hp.get(ref('you', m.species)), 1) / 100;
      const from = hp.from;
      const observed = from - hp.to;
      const ko = hp.to === 0;
      const sturdy = maybeSturdy(t, hp.species);
      const now = nowOf(t, hp.species, board, { ...(sturdy ? { ability: sturdy.other } : {}), currentHpFraction: Math.min(1, Math.max(from, 1) / 100) });
      const hit = hitReading({ as: now, sides: (state) => ({ attacker, defender: now(state) }), move: m.moveEntry, f, moveOptions, observed, ko, unit: 'pct', from, holder: `opp:${baseId(hp.species)}`, crit: hp.crit, sturdy: sturdy?.sturdy });
      const fits = t.candidates.map((c) => ({ id: c.id, ...hit.fit(c.state) }));
      const text = `your ${m.species}'s ${m.move} did ${observed}% to ${hp.species} (${from}%→${hp.to}%${ko ? ', KO' : ''}${hp.crit ? ', crit' : ''})${unsure}`;
      const assumed = o.source !== 'paste';
      const check = { turn, game, at, kind: 'defense', text, said: { move: m.move, other: m.species, amount: observed, ko, crit: Boolean(hp.crit) }, fits, unsure: Boolean(unsure), assumed };
      t.checks.push(check);
      readings.set(check, hit);
      addNote(`${text}: ${summarizeFits(t, fits)}${assumed ? ASSUMED_NOTE : ''}`);
      // What the hit itself shows of the ability: only where some set explains its size as this move's, so that a hit
      // of another move whose line was missed proves nothing.
      if (!unsure && observed > 0 && m.conf !== 'unsure' && fits.some((x) => x.ok) && !mayBreak(m.species)) {
        if (hp.crit) forbids(hp.species, 'crit', NO_CRITS, `${hp.species} took a critical hit`);
        // Your move's priority is known: it does not go by an ability your set is only assumed to have.
        if (m.moveEntry.id !== 'grassyglide' && (priorityKnown(m) || (o.source === 'paste' && !galeOpen(m))) && effectivePriority(m.moveEntry, attacker, f) > 0) {
          for (const [slot, species] of board.active) if (slot.startsWith('opp.')) forbids(species, 'priority', STOPS_PRIORITY, `your ${m.species}'s ${m.move}, a priority move, hit ${hp.species}${baseId(species) === baseId(hp.species) ? '' : `, ${species}'s partner`}`);
        }
      }
    }
  }

  // A candidate set as its Pokémon stood on the field then: its form, stages, item, status, HP.
  function nowOf(t, species, board, more = {}) {
    const form = formState(t, species);
    const share = board.hp.get(ref(t.side, species));
    const hp = share == null ? {} : { currentHpFraction: Math.min(1, Math.max(share, 1) / 100) };
    return (state) => ({ ...stateFor(board, t.side, species, { ...state, ...form }), ...hp, ...more });
  }

  // ---------- a broadcast's readings: each is a question about two sets ----------

  function addLink(a, b, link, check) {
    const both = { turn, game, at, ...check };
    links.push({ ...link, a, b, check: both });
    for (const t of [a, b]) t.checks.push(both);
  }

  function linkOrder(first, second, board, f, trickRoom) {
    const a = unitFor(first.side, first.species), b = unitFor(second.side, second.species);
    if (!a || !b) return;
    const [nowA, nowB] = [nowOf(a, first.species, board), nowOf(b, second.species, board)];
    // One that may have jumped ahead is as fast as it has to be.
    const speed = (now, state) => { const s = now(state); return now === nowA && jumpsAhead(s) ? (trickRoom ? -1e6 : 1e6) : finalSpeed(s, f); };
    // The item, if it changes the Speed.
    const speedItem = (now, state) => (speed(now, state) === speed(now, { ...state, item: null }) ? '' : state.item?.id ?? '');
    // The first is the faster one, or the slower one in Trick Room; a tie goes either way.
    const holds = (x, y) => x === y || (x > y) !== trickRoom;
    const against = (now, other, order) => {
      const judge = (m) => order(m.speed, other);
      const measure = (state) => ({ speed: speed(now, state) });
      return { as: now, measure, judge, size: () => other, between: () => false, fit: (state) => ({ ok: judge(measure(state)) }) };
    };
    addLink(a, b, {
      kind: 'speed', unsure: false, itemA: (state) => speedItem(nowA, state), itemB: (state) => speedItem(nowB, state),
      forA: (state) => { const y = speed(nowB, state); return against(nowA, y, holds); },
      forB: (state) => { const x = speed(nowA, state); return against(nowB, x, (y, other) => holds(other, y)); },
    }, { kind: 'speed', unsure: false, said: { first: a, second: b, moves: [first.move, second.move], trickRoom } });
  }

  function linkHit(m, hp, board, f, moveOptions, unsure) {
    const a = unitFor(m.side, m.species), b = unitFor(hp.side, hp.species);
    if (!a || !b) return;
    const ko = hp.to === 0, observed = hp.from - hp.to;
    const sturdy = maybeSturdy(b, hp.species);
    const nowA = nowOf(a, m.species, board);
    const nowB = nowOf(b, hp.species, board, { ...(sturdy ? { ability: sturdy.other } : {}), currentHpFraction: Math.min(1, Math.max(hp.from, 1) / 100) });
    const given = { move: m.moveEntry, f, moveOptions, observed, ko, unit: 'pct', from: hp.from, holder: ref(hp.side, hp.species), crit: hp.crit, sturdy: sturdy?.sturdy };
    // The hit only depends on some stats of each side; the same final values give the same hit, so it is worked out once.
    const size = (x, y) => { const r = calculateDamage({ attacker: x.pokemon, defender: y.pokemon, move: m.moveEntry, attackerState: x, defenderState: y, field: f, critical: false, moveOptions }); return r.supported ? `${r.minDamage}/${r.maxDamage}` : ''; };
    const [x0, y0] = [nowA(a.candidates[0].state), nowB(b.candidates[0].state)];
    const at = (state, sp) => ({ ...state, sp: { ...Object.fromEntries(STAT_KEYS.map((k) => [k, 0])), ...sp } });
    // One set of each form either Pokémon can be: forms differ in types and stats, so each is looked at by itself.
    const ofEachForm = (t, now) => t.forms.map((f) => now((t.candidates.find((c) => c.form === f.name) ?? t.candidates[0]).state));
    const [xs, ys] = [ofEachForm(a, nowA), ofEachForm(b, nowB)];
    const oneForm = xs.length === 1 && ys.length === 1;
    const moves = (test) => STAT_KEYS.filter((k) => (k === 'spe' && POWER_BY_SPEED.has(m.moveEntry.id)) || xs.some((x) => ys.some((y) => test(x, y, { [k]: SP_MAX }) !== size(at(x), at(y)))));
    const deals = moves((x, y, sp) => size(at(x, sp), at(y))), takes = ['hp', ...moves((x, y, sp) => size(at(x), at(y, sp))).filter((k) => k !== 'hp')];
    // An item that does nothing to the hardest hit there can be, from the most to the least trained, does nothing to any:
    // items multiply a hit. Those count as no item. The ones that work only at some sizes or Speeds are kept apart.
    const hard = { ...at(x0, Object.fromEntries(deals.map((k) => [k, SP_MAX]))), nature: deals.includes('spa') ? 'Modest' : deals.includes('def') ? 'Impish' : 'Adamant' };
    const soft = { ...at(y0), nature: takes.includes('spd') ? 'Naughty' : 'Lonely' };
    const does = (x, y) => { const r = calculateDamage({ attacker: x.pokemon, defender: y.pokemon, move: m.moveEntry, attackerState: x, defenderState: y, field: f, critical: true, moveOptions }); return r.supported ? `${r.minDamage}/${r.maxDamage}` : ''; };
    const idle = new Map();
    const itemId = (s, end) => {
      const own = s.item?.id ?? '', id = `${end},${own}`;
      // What an item does can go by the types of either side (a berry, an Expert Belt): with forms open it is kept.
      if (NEVER_IDLE.has(own) || !oneForm) return own;
      if (!idle.has(id)) idle.set(id, end ? does(hard, { ...soft, item: s.item }) === does(hard, { ...soft, item: null }) : does({ ...hard, item: s.item }, soft) === does({ ...hard, item: null }, soft));
      return idle.get(id) ? '' : own;
    };
    given.cache = new Map();
    given.keyOf = (x, y) => [[x, deals], [y, takes]].map(([s, stats], end) => `${s.pokemon.id},${itemId(s, end)},${s.ability?.id ?? ''},${stats.map((k) => calculateStat({ base: s.pokemon.baseStats[k], stat: k, sp: s.sp[k] ?? 0, nature: s.nature })).join(',')}`).join('|');
    addLink(a, b, {
      deals, takes, listedOnly: POWER_BY_SPEED.has(m.moveEntry.id), itemA: (state) => itemId(nowA(state), 0), itemB: (state) => itemId(nowB(state), 1), kind: 'hit', unsure: Boolean(unsure),
      forA: (state) => { const defender = nowB(state); return hitReading({ ...given, as: nowA, sides: (s) => ({ attacker: nowA(s), defender }) }); },
      forB: (state) => { const attacker = nowA(state); return hitReading({ ...given, as: nowB, sides: (s) => ({ attacker, defender: nowB(s) }) }); },
    }, { kind: 'hit', unsure: Boolean(unsure), said: { by: a, to: b, move: m.move, amount: observed, from: hp.from, left: hp.to, ko, crit: Boolean(hp.crit) } });
  }

  function unreadHitBefore(m, hp) {
    const target = `${hp.side}.${hp.slot}`;
    return turnMoves.some((x) => x !== m && x.side === m.side && !x.read
      && x.moveEntry && x.moveEntry.category !== 'Status'
      && (!(x.targets ?? []).length || x.targets.includes(target)));
  }

  // One hit read from the log, to be tested against any set of the opposing Pokémon. sides(state): both sides of the
  // hit with that set in it; as(state): the set in the form it had then; sturdy: the ability, for a target that may have it. fit(state): whether it explains the reading; measure and judge: the same in two halves.
  function hitReading({ as, sides, move, f, moveOptions, observed, ko, unit, from, holder, crit: wasCrit, sturdy = null, cache = null, keyOf = null }) {
    // A Sash that may have changed hands by this hit says nothing either way.
    const sashKnown = !itemUnknown.has(holder);
    const calc = (state, critical, ability = null) => {
      const { attacker, defender: target } = sides(state);
      const defender = ability ? { ...target, ability } : target;
      const id = cache && `${critical}|${keyOf(attacker, defender)}`;
      if (cache?.has(id)) return cache.get(id);
      const r = calculateDamage({ attacker: attacker.pokemon, defender: defender.pokemon, move, attackerState: attacker, defenderState: defender, field: f, critical, moveOptions });
      cache?.set(id, r);
      return r;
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
    // How often a hit that explains the reading comes out as it did: the share of the damage rolls that do. A hit that
    // was endured is as likely as it is to be that large, which is not worked out: 1.
    const chance = (r, m, hp) => {
      if ((m.endures || m.may) && left1) return 1;
      const rolls = Array.isArray(r.rolls) && r.rolls.length ? r.rolls : null;
      return rolls ? rolls.filter((d) => inRange(range({ min: d, max: d }, hp))).length / rolls.length || 1 / rolls.length : 1;
    };
    return {
      listedOnly: POWER_BY_SPEED.has(move.id),
      as,
      fit(state) {
        const first = calc(state, Boolean(wasCrit));
        if (!first.supported) return { ok: null, reason: first.reason ?? 'unsupported' };
        const normal = roll(first, state, Boolean(wasCrit));
        if (explains(normal, first.defenderHp)) return { ok: true, range: range(normal, first.defenderHp), p: chance(first, normal, first.defenderHp) };
        if (!wasCrit) {
          const second = calc(state, true);
          const crit = second.supported ? roll(second, state, true) : null;
          if (crit && explains(crit, second.defenderHp)) return { ok: true, crit: true, range: range(crit, second.defenderHp), p: CRIT * chance(second, crit, second.defenderHp) };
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
      // For a target set that is not known (joint-sets.mjs): how large the hit is, and whether one between two sizes explains it.
      size: (m) => m.max / (unit === 'pct' ? m.defenderHp : 1),
      between: (low, high) => ['', 'crit'].some((k) => {
        if (!(`${k}min` in low) || !(`${k}min` in high)) return false;
        const [a, b] = [low, high].map((m) => range({ min: m[`${k}min`], max: m[`${k}max`] }, m.defenderHp));
        if (ko && low[`${k}endures`] && high[`${k}endures`]) return false;
        return inRange([Math.min(a[0], b[0]), Math.max(a[1], b[1])]);
      }),
      // Whether a hit is endured depends on whether it would have knocked the target out.
      hpMatters: (state) => unit === 'pct' && (sturdy !== null || state.item?.id === 'focussash' || state.ability?.id === 'sturdy'),
    };
  }

  function summarizeFits(t, fits) {
    // Of the sets no ability rule has taken away so far.
    const rules = t.checks.filter((c) => c.kind === 'ability');
    const stands = new Set(t.candidates.filter((c, i) => rules.every((r) => r.fits[i].ok)).map((c) => c.id));
    const known = fits.filter((f) => f.ok !== null && stands.has(f.id));
    if (!known.length) return 'not calculable';
    const all = t.candidates.reduce((a, c) => a + (stands.has(c.id) ? c.share : 0), 0) || 1;
    const share = known.filter((f) => f.ok).reduce((a, f) => a + (t.candidates.find((c) => c.id === f.id)?.share ?? 0), 0) / all;
    const top = t.candidates.find((c) => stands.has(c.id));
    const topFit = fits.find((f) => f.id === top.id);
    const topText = topFit?.ok === null ? '' : `; the most used set (${spreadLabel(top.spread)} @ ${top.item}) ${topFit.ok ? (topFit.crit ? 'fits only with a crit' : 'fits') : 'does not fit'}${topFit.range ? ` (${topFit.crit ? 'crit ' : ''}${fmtRange(topFit.range, topFit)})` : ''}`;
    return `${Math.round(share * 100)}% of listed sets fit${topText}`;
  }

  // The natures it can have, by ladder use: the sheet's, when there is one.
  function naturesOf(t, form = t.form) {
    return t.nature ? [{ name: t.nature, weight: 100 }] : (usageOf(ctx, form).usage?.natures ?? []).map((n) => ({ name: n.name, weight: n.usagePercent }));
  }

  // Every legal spread, not only the listed ones, against the readings that count: which stat points are possible.
  // A limit is only as good as its reading, so unsure ones set none, and neither do those in `without`.
  // forms: the forms to try, likeliest first; the answer is that of the first one some legal spread fits (`form`).
  function searchAll(t, without = new Set(), forms = t.forms) {
    const counted = t.checks.filter((c) => !c.assumed && !c.unsure && !without.has(c));
    const tests = counted.map((c) => readings.get(c)).filter(Boolean);
    let first = null;
    for (const form of forms) {
      const mine = t.candidates.filter((c) => c.form === form.name);
      // Each item with each ability the sets have (where the ability is open) is one thing to solve the readings for.
      const items = new Map();
      for (const c of mine) if (!items.has(variantOf(c))) items.set(variantOf(c), { name: variantOf(c), state: c.state, item: c.item, ability: c.ability });
      // An item or an ability one rule takes away for every spread (two different moves with a Choice item) is out here too.
      const ruledOut = new Set(counted.filter(isRule).flatMap((c) => t.candidates.filter((x, i) => !c.fits[i].ok).map(variantOf)));
      // Items alone, with one of them left: nothing to solve. With none left it holds an item nobody lists, and what
      // that does to a hit or to its Speed is not known: nothing can be said of its stat points.
      if (![...items.keys()].some((name) => !ruledOut.has(name)) || !tests.length) return null;
      const found = { ...searchSpreads({ items: [...items.values()].filter((i) => !ruledOut.has(i.name)), natures: naturesOf(t, form), fixed: Boolean(t.nature), readings: tests }), form: form.name };
      if (t.open) found.items = [...new Set(found.items.map((name) => items.get(name).item))];
      if (found.natures.length) return found;
      first ??= found;
    }
    return first;
  }

  // No legal spread explains every sure reading: the fewest of them to leave out so that one does. One reading whose
  // absence alone mends it is the odd one out; when leaving out either of several does, nothing says which is wrong.
  // What a Pokémon's own play says of its item is no reading that can be misread this way, and is never left out.
  // Answers { odd: Set of checks, state: 'aside' | 'disputed', search } or null when no one or two of them do it.
  function oddOnesOut(t) {
    const sure = t.checks.filter((c) => !c.assumed && !c.unsure && readings.has(c));
    const mends = (...left) => { const found = searchAll(t, new Set(left)); return !found || found.natures.length > 0; };
    let sets = sure.filter((c) => mends(c)).map((c) => [c]);
    if (!sets.length && sure.length <= MAX_PAIRED) for (const [i, a] of sure.entries()) for (const b of sure.slice(i + 1)) if (mends(a, b)) sets.push([a, b]);
    if (!sets.length) return null;
    const odd = new Set(sets.flat());
    return { odd, state: sets.length === 1 ? 'aside' : 'disputed', search: searchAll(t, odd) };
  }

  // One opposing Pokémon whose readings stand by themselves (your sets are known). In this order:
  // 1. A listed set that explains every sure reading: the listed sets are weighed (below).
  // 2. None does, but a legal spread explains them: its set is not a listed one (`unlisted`), and the readings are
  //    believed. Only readings the search could work with count here: one it cannot use (Gyro Ball) proves nothing.
  // 3. No legal spread does either: a reading is wrong, or something happened that the log does not have. The fewest
  //    readings whose absence mends it are named (oddOnesOut) and left out. When that finds none (three wrong ones, or
  //    two among many), the listed sets are weighed all the same, so that what they miss is named.
  // Weighing: the sets that miss the fewest sure readings fit, and among those the ones that miss the fewest unsure
  // ones, so an unsure reading never rules against a sure one. A reading none of the sets that fit explains is set
  // aside, one only some explain is disputed. chance: ladder use times how often each reading comes out as it did.
  function soloVerdict(t) {
    const counted = t.checks.filter((c) => !c.assumed);
    const misses = (c, i) => c.fits[i]?.ok === false;
    const least = (checks) => Math.min(...t.candidates.map((_, i) => checks.filter((c) => misses(c, i)).length));
    const state = new Map(counted.map((c) => [c, 'used']));
    let search = searchAll(t);
    const contradicts = () => Boolean(search && !search.natures.length);
    if (contradicts()) {
      const found = oddOnesOut(t);
      if (found) { search = found.search; for (const c of found.odd) state.set(c, found.state); }
    }
    // The sure readings that stand, and of those the ones a legal spread was shown to explain (or an item rule, which
    // no spread changes).
    const sureLeft = () => counted.filter((c) => !c.unsure && state.get(c) === 'used');
    const shown = () => sureLeft().filter((c) => !readings.has(c) || (search && !search.unused.includes(readings.get(c))));
    const unlisted = !contradicts() && least(shown()) > 0;
    const left = () => counted.filter((c) => state.get(c) === 'used');
    const missed = (i, checks) => checks.filter((c) => misses(c, i)).length;
    let fits = t.candidates.map(() => false);
    // What its own play says of its item rules a set out whatever else is read: such a rule is never weighed.
    const rules = counted.filter(isRule);
    const allowed = t.candidates.map((_, i) => !rules.some((c) => misses(c, i)));
    if (!unlisted && allowed.some(Boolean)) {
      const costs = t.candidates.map((_, i) => allowed[i] ? [missed(i, left().filter((c) => !c.unsure)), missed(i, left().filter((c) => c.unsure))] : [Infinity, Infinity]);
      const fewest = Math.min(...costs.map((c) => c[0])), best = [fewest, Math.min(...costs.filter((c) => c[0] === fewest).map((c) => c[1]))];
      fits = costs.map((c) => c[0] === best[0] && c[1] === best[1]);
      // What the best explanations leave unexplained.
      if (best[0] + best[1] > 0) for (const c of left().filter((x) => !isRule(x))) {
        const held = t.candidates.filter((_, i) => fits[i] && !misses(c, i)).length;
        if (!held) state.set(c, 'aside'); else if (held < fits.filter(Boolean).length) state.set(c, 'disputed');
      }
      // A sure reading set aside here limits no stat either.
      const aside = new Set(counted.filter((c) => !c.unsure && state.get(c) !== 'used'));
      if (best[0] > 0 && aside.size) search = searchAll(t, aside);
    }
    const used = left();
    const weigh = (c, i) => c.weight * used.reduce((p, check) => p * (misses(check, i) ? 1 : check.fits[i]?.p ?? 1), 1);
    const scored = t.candidates.map((c, i) => ({ ...c, prior: c.share, weight: weigh(c, i), misses: missed(i, counted), crits: used.filter((check) => check.fits[i]?.crit).length }));
    const total = scored.reduce((n, c, i) => n + (fits[i] ? c.weight : 0), 0) || 1;
    for (const [i, c] of scored.entries()) c.share = fits[i] ? c.weight / total : 0;
    const fitting = scored.filter((c, i) => fits[i]).sort((a, b) => b.share - a.share);
    // The search goes by the form the listed sets point to.
    const forms = formsBy(t, fitting);
    if (search?.natures.length && forms.length && search.form !== forms[0].name) {
      const again = searchAll(t, new Set(counted.filter((c) => !c.unsure && state.get(c) !== 'used')), [...new Set([t.forms.find((f) => f.name === forms[0].name), ...t.forms])]);
      if (again?.natures.length) search = again;
    }
    const checks = t.checks.map((c) => (state.has(c) ? Object.assign(c, { state: state.get(c) }) : c));
    if (t.open) return bySet(t, { scored, fits, checks, search, forms, unlisted });
    return {
      abilities: null,
      species: t.species, form: formName(t, forms, search), forms, base: t.base, choices: t.choices, picked: t.picked, named: t.forms.length === 1, unlisted, listedShare: listedShare(t), setAside: checks.some((c) => c.state && c.state !== 'used'), sheet: t.sheet, search, candidates: t.candidates, checks, total: scored.length, fitting,
      share: scored.reduce((n, c, i) => n + (fits[i] ? c.prior : 0), 0),
      best: [...scored].sort((a, b) => a.misses - b.misses || b.weight - a.weight).slice(0, 5), ruledOut: scored.filter((c, i) => !fits[i]).sort((a, b) => b.prior - a.prior).slice(0, 3),
    };
  }

  // The verdict of a Pokémon whose sets were tested with each ability it can have. A listed set stays what it is on
  // the page, a spread with an item: it fits when it does with some ability, and its chance is the sum over them.
  // abilities: [{ name, share }] the chance of each ability it can have, 0 for one that is ruled out; share is null
  // where no listed set fits and the ability is not ruled out.
  function bySet(t, { scored, fits, checks, search, forms, unlisted }) {
    const sets = new Map();
    for (const [i, c] of scored.entries()) { if (!sets.has(c.set)) sets.set(c.set, []); sets.get(c.set).push(i); }
    const sum = (list, k) => list.reduce((n, i) => n + scored[i][k], 0);
    const merged = [...sets].map(([set, all]) => {
      const fit = all.filter((i) => fits[i]), of = fit.length ? fit : all;
      const top = [...of].sort((a, b) => scored[b].weight - scored[a].weight)[0];
      const { ability, set: _, ...rest } = scored[top];
      return {
        ...rest, id: set, fit: fit.length > 0, weight: sum(of, 'weight'), share: sum(fit, 'share'), prior: sum(all, 'prior'), misses: Math.min(...of.map((i) => scored[i].misses)), crits: Math.min(...of.map((i) => scored[i].crits)),
        abilities: fit.map((i) => ({ name: scored[i].ability, share: scored[i].share })).sort((a, b) => b.share - a.share),
      };
    });
    // A reading against a set: one that none of its abilities explains.
    const order = [...sets.values()];
    const pick = (list) => list.find((f) => f.ok && !f.crit) ?? list.find((f) => f.ok) ?? list.find((f) => f.ok === null) ?? list[0];
    // Only with an ability no rule has taken away; such a rule itself is against the sets it leaves without one.
    const rules = checks.filter((c) => c.kind === 'ability' && c.state !== 'aside');
    const stands = scored.map((_, i) => rules.every((r) => r.fits[i].ok));
    const fold = (c, all) => { const left = all.filter((i) => stands[i]); return pick((c.kind === 'ability' || !left.length ? all : left).map((i) => c.fits[i])); };
    const names = [...new Set(t.candidates.map((c) => c.ability))];
    const fitting = merged.filter((c) => c.fit).sort((a, b) => b.share - a.share);
    const gone = new Set(checks.filter((c) => c.kind === 'ability' && c.state !== 'aside').flatMap((c) => t.candidates.filter((x, i) => !c.fits[i].ok).map((x) => x.ability)));
    // out: a rule forbids it, which is proof. An ability whose sets miss a reading has no chance left among the listed
    // sets, but a spread or an item nobody lists may still explain it: that is not out.
    const abilities = names.map((name) => {
      const out = gone.has(name);
      return { name, out, share: out ? 0 : fitting.length ? scored.reduce((n, c, i) => n + (fits[i] && c.ability === name ? c.share : 0), 0) : null };
    }).sort((a, b) => (b.share ?? 0) - (a.share ?? 0));
    return {
      species: t.species, form: formName(t, forms, search), forms, base: t.base, choices: t.choices, picked: t.picked, named: t.forms.length === 1, unlisted, listedShare: listedShare(t), setAside: checks.some((c) => c.state && c.state !== 'used'), sheet: t.sheet, search,
      candidates: merged.map(({ fit, abilities: _, ...c }) => ({ ...c, share: c.prior, weight: c.prior })).sort((a, b) => b.share - a.share),
      checks: checks.map((c) => ({ ...c, fits: order.map((all, k) => ({ ...fold(c, all), id: merged[k].id })) })),
      total: merged.length, fitting, abilities,
      share: scored.reduce((n, c, i) => n + (fits[i] ? c.prior : 0), 0),
      best: [...merged].sort((a, b) => a.misses - b.misses || b.weight - a.weight).slice(0, 5), ruledOut: merged.filter((c) => !c.fit).sort((a, b) => b.prior - a.prior).slice(0, 3),
    };
  }

  // How much of the ladder's use of this Pokémon the listed spreads are (0 to 1): the rest plays a spread nobody lists,
  // which only the search over every legal spread can find. Null where the ladder lists none.
  function listedShare(t) {
    if (t.exact) return null;
    const played = t.forms.reduce((n, f) => n + (f.champions?.usageCount || 1), 0);
    let sum = 0;
    for (const f of t.forms) {
      const spreads = (usageOf(ctx, f).usage?.spreads ?? []).slice(0, MAX_SPREADS);
      if (!spreads.length) return null;
      sum += Math.min(100, spreads.reduce((n, x) => n + x.usagePercent, 0)) / 100 * (f.champions?.usageCount || 1) / played;
    }
    return sum;
  }

  // The forms the fitting sets are of, with the chance of each: [{ name, share }], likeliest first.
  function formsBy(t, fitting) {
    const sums = new Map();
    for (const c of fitting) sums.set(c.form, (sums.get(c.form) ?? 0) + c.share);
    return [...sums].map(([name, share]) => ({ name, share })).sort((a, b) => b.share - a.share);
  }
  // The name of its form, where what was seen settles it; otherwise the name the log has.
  function formName(t, forms, search) {
    if (t.forms.length === 1) return t.form.name;
    if (forms.length === 1) return forms[0].name;
    return !forms.length && search?.natures.length ? search.form : t.species;
  }

  // A broadcast's Pokémon, both sides worked out together. chance: of each set, by ladder use among the ways to
  // explain everything; a set fits when it is part of one.
  function jointVerdicts() {
    const all = [...units.values()].filter((t) => t.checks.length);
    const asUnit = (t) => ({
      candidates: t.candidates, exact: t.exact, fixed: Boolean(t.nature), natures: naturesOf(t),
      rules: t.checks.filter((c) => c.kind === 'item').map((c) => ({ ok: c.fits.map((f) => f.ok) })),
    });
    const given = all.map(asUnit);
    const asked = links.map((l) => ({ ...l, a: all.indexOf(l.a), b: all.indexOf(l.b) }));
    const listedSets = jointListed(given, asked);
    // An unsure reading limits no stat, and neither does one the listed sets set aside or dispute. The ranges can't tell
    // by themselves that two readings go against each other: solved one side at a time, some range is mostly left.
    const sure = asked.filter((l) => !l.unsure);
    const holds = (boxesNow) => boxesNow.every((box) => box.natures.length);
    let possible = asked.filter((l, k) => !l.unsure && !['aside', 'disputed'].includes(listedSets.links[k]));
    // A Pokémon whose form the log does not tell is searched in the form its listed sets point to.
    const pointed = all.map((t, x) => (t.forms.length < 2 ? null : formsBy(t, t.candidates.map((c, i) => ({ ...c, share: listedSets.units[x].chance[i] })).filter((c, i) => listedSets.units[x].fits[i]))[0]?.name ?? t.form.name));
    const searched = given.map((u, x) => {
      if (!pointed[x]) return u;
      const keep = u.candidates.map((c) => c.form === pointed[x]);
      return { ...u, candidates: u.candidates.filter((c, i) => keep[i]), natures: naturesOf(all[x], all[x].forms.find((f) => f.name === pointed[x])), rules: u.rules.map((r) => ({ ok: r.ok.filter((ok, i) => keep[i]) })) };
    });
    let boxes = jointSearch(searched, possible);
    // What is left goes with a listed set, but maybe not with the item rules, which the ranges take as certain.
    while (!holds(boxes)) {
      const [was, none] = [possible.length, boxes.map((box) => !box.natures.length)];
      possible = possible.filter((l) => !none[l.a] && !none[l.b]);
      if (possible.length === was) break;
      boxes = jointSearch(searched, possible);
    }
    boxes = boxes.map((box, x) => ({ ...box, skipped: box.skipped + sure.filter((l) => (l.a === x || l.b === x) && !possible.includes(l)).length }));
    links.forEach((l, k) => {
      l.check.state = listedSets.links[k];
      l.check.possible = l.unsure || possible.includes(asked[k]);
    });
    return all.map((t, x) => {
      const { fits, chance } = listedSets.units[x];
      const scored = t.candidates.map((c, i) => ({ ...c, share: chance[i], misses: fits[i] ? 0 : 1, crits: 0 }));
      const fitting = scored.filter((c, i) => fits[i]).sort((a, b) => b.share - a.share);
      const checks = t.checks.map((c) => {
        if (c.kind === 'item') return c;
        const k = links.findIndex((l) => l.check === c), l = asked[k], n = given[l.a].candidates.length;
        // This Pokémon's sets that go with some set of the other one that is still possible.
        const goes = (i) => listedSets.units[l.a === x ? l.b : l.a].fits.some((ok, j) => ok && listedSets.pairs[k][l.a === x ? i + n * j : j + n * i]);
        return { ...c, assumed: false, fits: t.candidates.map((cand, i) => ({ id: cand.id, ok: goes(i) })) };
      });
      const forms = formsBy(t, fitting);
      return { unit: t, side: t.side, species: t.species, form: formName(t, forms, { ...boxes[x], form: pointed[x] }), forms, base: t.base, choices: t.choices, picked: t.picked, named: t.forms.length === 1, listedShare: listedShare(t), exact: t.exact, sheet: t.sheet, search: checks.length ? boxes[x] : null, candidates: t.candidates, checks, total: scored.length, fitting, share: fitting.length / scored.length, setAside: checks.some((c) => c.state === 'aside'), best: scored.slice(0, 5), ruledOut: scored.filter((c) => c.misses).slice(0, 3) };
    });
  }

  // ---------- verdicts per opposing Pokémon ----------
  const verdicts = joint ? jointVerdicts() : [...units.values()].filter((t) => t.checks.length).map(soloVerdict);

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
  return { match, joint, games: matches.length > 1 ? matches.map((m, i) => m.game ?? i + 1) : null, own: [...own.values()], verdicts, turnNotes, notes, unidentified: [...unknown.values()], readBlind };
}

function fmtRange([lo, hi], f) {
  const pct = f && !Number.isInteger(lo);
  return pct ? `${lo.toFixed(1)}–${hi.toFixed(1)}%` : `${lo}–${hi}`;
}

// ---------- Markdown ----------

// "item, ability and nature"
const listed = (xs, word = 'and') => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} ${word} ${xs.at(-1)}` : xs[0]);

// How a broadcast's side is named: its player, or where it stands on the screen.
export const sideName = (review, side) => review.match.players?.[side] ?? (side === 'you' ? 'the near side' : 'the far side');

// One reading of a broadcast in words.
function linkText(review, c) {
  const who = (t) => `${sideName(review, t.side)}'s ${t.species}`;
  const turn = `${review.games ? `G${review.games[c.game]} ` : ''}T${c.turn}`;
  const d = c.said;
  const text = c.kind === 'item' ? c.text
    : c.kind === 'speed' ? `${who(d.first)} (${d.moves[0]}) moved before ${who(d.second)} (${d.moves[1]})${d.trickRoom ? ' in Trick Room' : ''}`
    : `${who(d.by)}: ${d.move} did ${d.amount}% to ${who(d.to)} (${d.from}%→${d.left}%${d.ko ? ', KO' : ''}${d.crit ? ', crit' : ''})`;
  const why = c.unsure ? ' (HP reading unsure)' : '';
  return `${turn}: ${text}${why}${{ aside: ', set aside: it goes with no listed sets the other readings allow', disputed: ', disagrees with another reading: no listed sets explain both', skipped: ', not used: too much to work out' }[c.state] ?? ''}`;
}

function formatBroadcast(review) {
  const lines = [`# Match review: ${sideName(review, 'you')} and ${sideName(review, 'opp')}`, ''];
  if (review.games) lines.push(`Games ${review.games.join(', ')} of one match, read together: the sets stay the same.`, '');
  lines.push('Neither player\'s stat points are shown, so both sides are worked out together. % is the chance of a listed set, by ladder use, among those that explain the most readings.', '');
  if (review.verdicts.some((v) => v.checks.some((c) => ['aside', 'disputed'].includes(c.state)))) lines.push('No listed sets explain every reading: one may be misread, or a set is not a listed one. The readings it is about are marked below.', '');
  for (const side of ['you', 'opp']) {
    lines.push(`## Sets of ${sideName(review, side)}`, '');
    const mine = review.verdicts.filter((v) => v.side === side);
    if (!mine.length) lines.push('No Speed or damage readings to check.', '');
    for (const v of mine) {
      lines.push(`### ${v.species}${v.form === v.species ? '' : ` (${v.form})`}`, '');
      if (v.exact) { lines.push('Your pasted set.', ''); continue; }
      if (v.sheet.length) lines.push(`${listed(v.sheet)} from the open team sheet.`, '');
      lines.push(`${v.fitting.length} of ${v.total} listed sets fit. Most likely:`, '');
      for (const c of v.fitting.slice(0, 5)) lines.push(`- ${spreadLabel(c.spread)} @ ${c.item} (${(c.share * 100).toFixed(1)}%)`);
      const any = anySpread(v.search);
      if (any) lines.push('', any);
      lines.push('', 'Based on:', '', ...v.checks.map((c) => `- ${linkText(review, c)}`), '');
    }
  }
  if (review.turnNotes.size) lines.push('## Not checked', '', ...[...review.turnNotes].flatMap(([turn, notes]) => notes.map((n) => `- ${turn}: ${n}`)), '');
  return lines.join('\n');
}

export function formatReview(review) {
  if (review.joint) return formatBroadcast(review);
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
      lines.push(`${v.fitting.length} of ${v.total} listed sets fit ${v.setAside ? 'every reading that is not set aside below' : 'everything seen'} (${Math.round(v.share * 100)}% of usage weight). Most likely, by ladder use and how often each reading comes out as it did:`, '');
      for (const c of v.fitting.slice(0, 5)) lines.push(`- ${v.forms.length > 1 ? `${c.form}, ` : ''}${spreadLabel(c.spread)} @ ${c.item} (${(c.share * 100).toFixed(1)}%${c.ncp ? `, NCP "${c.ncp}"` : ''}${c.crits ? ', needs a crit' : ''})`);
      if (v.forms.length > 1) lines.push('', `The log does not say which form it is: ${v.forms.map((f) => `${f.name} ${Math.round(f.share * 100)}%`).join(', ')}.`);
    } else {
      lines.push(`No listed set fits every reading${v.unlisted && v.search?.natures.length ? ', but a legal spread does: its set is not a listed one' : ''}. Closest:`, '');
      for (const c of v.best.slice(0, 3)) lines.push(`- ${spreadLabel(c.spread)} @ ${c.item} (misses ${c.misses})`);
    }
    const ability = abilityLine(v);
    if (ability && counted) lines.push('', ability);
    const any = anySpread(v.search);
    if (any) lines.push('', any);
    if (v.listedShare != null && v.listedShare < 0.995 && counted) lines.push('', `The listed spreads are ${Math.round(v.listedShare * 100)}% of what the ladder plays for it; the rest is some other spread, which only "Any spread" covers.`);
    if (v.fitting.length && v.ruledOut.length) {
      lines.push('', `Ruled out: ${v.ruledOut.map((c) => `${spreadLabel(c.spread)} @ ${c.item} (${((c.prior ?? c.share) * 100).toFixed(1)}% of usage weight)`).join('; ')}.`);
    }
    lines.push('', 'Based on:', '');
    for (const c of v.checks) lines.push(`- T${c.turn}: ${c.text}${c.assumed ? ' (not counted: your set is assumed)' : ''}${SET_ASIDE[c.state] ?? ''}`);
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

// Why a reading of your own match was not counted.
const SET_ASIDE = {
  aside: ' (set aside: nothing that explains the other readings explains this one; it may be misread, or something happened that the log does not have)',
  disputed: ' (disagrees with another reading: nothing explains both, and nothing says which is wrong)',
};

const STAT_NAMES = { hp: 'HP', atk: 'Atk', def: 'Def', spa: 'SpA', spd: 'SpD', spe: 'Spe' };

// The ability of a Pokémon that did not show it, in one line: what it can still be, and what the match ruled out.
function abilityLine(v) {
  if (!v.abilities) return '';
  const left = v.abilities.filter((a) => !a.out), out = v.abilities.filter((a) => a.out);
  const gone = out.length ? ` Ruled out: ${out.map((a) => a.name).join(', ')}.` : '';
  if (left.length === 1) return `Ability: ${left[0].name}.${gone}`;
  if (left.some((a) => a.share == null)) return out.length ? `Ability: ${listed(left.map((a) => a.name), 'or')}.${gone}` : '';
  const listedOnly = left.filter((a) => a.share === 0);
  const none = listedOnly.length ? ` No listed set with ${listed(listedOnly.map((a) => a.name), 'or')} fits.` : '';
  return `Ability, by ladder use and what was seen: ${left.filter((a) => a.share > 0).map((a) => `${a.name} ${a.share < 0.005 ? 'under 1' : Math.round(a.share * 100)}%`).join(', ')}.${none}${gone}`;
}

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

// The games of one broadcast match, for the game at `index`: a best-of-three keeps its teams and stat points, so its
// games are read together. Neighbours belong together when a player's name or a team sheet says so, nothing (a name, a
// sheet) says otherwise, and no side would have had more than six Pokémon. Answers their indexes.
export function sameMatch(ctx, games, index) {
  const info = games.map((g) => {
    const match = g.find((e) => e.type === 'match') ?? {};
    const used = { you: new Set(), opp: new Set() };
    const add = (side, name) => { const entry = typeof name === 'string' ? ctx.pokemonLookup.get(normalizeId(name)) : null; if (entry) used[side].add(normalizeId(entry.baseSpecies ?? entry.name)); };
    for (const e of g) {
      if (e.type === 'turn') for (const side of ['you', 'opp']) for (const x of Object.values(e.active?.[side] ?? {})) add(side, x?.species);
      else if (used[e.side]) for (const name of [e.species, e.in, e.out]) add(e.side, name);
    }
    return { match, used, winner: g.find((e) => e.type === 'end')?.winner, broadcast: isBroadcast(match, g) };
  });
  // A best-of-three is over once a player has won two games. The log numbers a recording's games, not a match's.
  const over = (all) => all.length === 3 || ['you', 'opp'].some((side) => all.filter((g) => g.winner === side).length === 2);
  const joins = (all, next) => {
    if (over(all)) return false;
    let evidence = false;
    for (const side of ['you', 'opp']) {
      if (new Set([...all, next].flatMap((g) => [...g.used[side]])).size > 6) return false;
      const sheet = side === 'you' ? 'yourTeam' : 'oppSheet';
      let named = false;
      // The team first: a team sheet and the battle text can name one player differently ("LIAM" there, "Liam" here).
      for (const of of [(g) => g.match[sheet], (g) => g.match.players?.[side]?.toLowerCase()]) {
        if (named) break;
        const known = all.map(of).filter(Boolean), it = of(next);
        if (!it || !known.length) continue;
        if (known.some((x) => x !== it)) return false;
        evidence = named = true;
      }
      // Nobody says who plays this side: the same player brings some of the same Pokémon again.
      if (!named && [...next.used[side]].filter((x) => all.some((g) => g.used[side].has(x))).length < 2) return false;
    }
    return evidence;
  };
  // From the first game on, so that each game of a match answers the same games.
  let from = 0;
  for (let i = 1; i <= index; i++) if (!info[i].broadcast || !info[i - 1].broadcast || !joins(info.slice(from, i), info[i])) from = i;
  let to = index;
  while (to < info.length - 1 && info[to].broadcast && info[to + 1].broadcast && joins(info.slice(from, to + 1), info[to + 1])) to++;
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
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
  const events = readFileSync(logPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.type); // a saved battle's reading has no types
  const teamPath = opt('--team');
  const ctx = loadContext();
  const teamPaste = teamPath ? readFileSync(teamPath, 'utf8') : '';
  const single = splitMatches(events), games = [];
  for (let i = 0; i < single.length;) {
    const together = sameMatch(ctx, single, i);
    games.push(together.flatMap((k) => single[k]));
    i = together.at(-1) + 1;
  }
  const reviews = games.map((g) => reviewLog(ctx, g, { teamPaste }));
  const md = reviews.map((r, i) => {
    const text = formatReview(r);
    return games.length > 1 ? text.replace(/^# Match review/, `# Match ${i + 1} review`) : text;
  }).join('\n');
  if (outPath) writeFileSync(outPath, md);
  else process.stdout.write(md);
  const jsonPath = opt('--json');
  if (jsonPath) {
    const slim = (review) => ({ ...review, turnNotes: Object.fromEntries(review.turnNotes), own: review.own.map(({ state, ...o }) => o), verdicts: review.verdicts.map((v) => ({ ...v, fitting: v.fitting.map(({ state, ...c }) => c), best: v.best.map(({ state, ...c }) => c), ruledOut: v.ruledOut.map(({ state, ...c }) => c), candidates: undefined, unit: undefined, checks: v.checks.map(({ said, ...c }) => ({ ...c, said: said?.by ? { ...said, by: said.by.species, to: said.to.species } : said?.first ? { ...said, first: said.first.species, second: said.second.species } : said })) })) });
    writeFileSync(jsonPath, JSON.stringify(reviews.length > 1 ? reviews.map(slim) : slim(reviews[0]), null, 1));
  }
}
