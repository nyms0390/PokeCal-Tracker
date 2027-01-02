#!/usr/bin/env node
// Match review: reads a turn log (docs/design.md "Turn log format") and checks it with PokéCal's engine. For each
// opposing Pokémon it tests every listed Smogon spread and NCP set against what happened: who moved first, the damage
// it dealt, and the damage it took. The result is a Markdown review plus, with --json, the raw checks.
//
// The battle itself is followed by the game loop (battle-loop.mjs): one state that the log drives. The review keeps
// none of its own. It is a set of rules the loop calls where something can be judged (a move, a hit, a stat that
// fell, a turn's end), each of which reads the loop's state and writes a reading of a set. The readings are weighed
// in review-verdicts.mjs, the sets come from review-sets.mjs and the report is written by review-text.mjs.
//
// Usage: node review.mjs <turn-log.jsonl> [review.md] [--team <paste file>] [--json <out.json>]
//
// --team is your team as a Showdown paste (PokéCal Teams export). Without it, each of your
// Pokémon gets the most used listed spread whose HP matches the max HP the game showed, and
// the review says so.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { sideState } from 'pokecal/src/data/strategy-tools.js';
import { calculateDamage } from 'pokecal/src/engine/damage.js';
import { effectivePriority } from 'pokecal/src/engine/battle-order.js';
import { finalSpeed } from 'pokecal/src/engine/speed.js';
import { calculateStat } from 'pokecal/src/engine/stats.js';
import { normalizeId } from 'pokecal/src/identifiers.js';
import { Battle, CHANGES_TARGET_ITEM, END_OF_TURN, sizeFits, slotKey, STATUS } from './battle-loop.mjs';
import { isBroadcast } from './broadcast.mjs';
import { AFTER_A_FAILURE, historyOptions, mayHaveFailed, openEffect, unknownTypes } from './review-history.mjs';
import { entryOf, formInGame, formsOf, isMega, loadContext, maxHp, megaStone, opponentCandidates, ownState, parseTeamPaste, pasteBlocks, sheetSets, teamNicknames, withSpecies } from './review-sets.mjs';
import { an, formatReview, listed, SEEN } from './review-text.mjs';
import { hitReading, POWER_BY_SPEED, verdictsOf } from './review-verdicts.mjs';
import { SP_MAX, STAT_KEYS } from './spread-search.mjs';
import { takenItems } from './team-items.mjs';

export { abilityShares, formsOf, loadContext, megaStone, opponentCandidates, parseTeamPaste, sheetSets, teamNicknames } from './review-sets.mjs';
export { formatReview, sideName } from './review-text.mjs';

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
const STAT_WORDS = { atk: 'Attack', def: 'Defense', spa: 'Sp. Atk', spd: 'Sp. Def', spe: 'Speed' };
// ---- an item, from HP that was read and from how long what its holder set lasted ----
const ROCKS = { rain: 'Damp Rock', sun: 'Heat Rock', sand: 'Smooth Rock', snow: 'Icy Rock' };
const WEATHER_WORD = { rain: 'rain', sun: 'sun', sand: 'sandstorm', snow: 'snow' };
const LASTS = [5, 8]; // turns, without and with the item that makes it last
// Abilities that turn a move into HP for the Pokémon hit by it.
const HEALED_BY_A_MOVE = ['dryskin', 'waterabsorb', 'voltabsorb', 'eartheater'];
// A Pokémon that pays HP for its own move, beyond recoil: what it has left after says nothing of what it ate.
const COSTS_HP = new Set(['substitute', 'bellydrum', 'curse', 'clangoroussoul', 'filletaway', 'shedtail', 'mindblown', 'steelbeam', 'chloroblast', 'painsplit', 'explosion', 'selfdestruct', 'mistyexplosion', 'memento', 'finalgambit', 'healingwish', 'lunardance']);
// Abilities with which a Life Orb costs nothing, or that heal a tenth back at the end of a turn.
const NO_ORB_LOSS = ['sheerforce', 'magicguard', 'klutz', ...HEALED_BY_A_MOVE, 'poisonheal'];
const ITEM_MOVES = new Set(['trick', 'switcheroo', 'thief', 'covet', 'bestow']);
const NEVER_IDLE = new Set(['focussash', 'focusband', 'choicescarf', 'ironball', 'machobrace', 'quickpowder']);
const POWER_BY_HP = new Set(['eruption', 'waterspout', 'dragonenergy', 'flail', 'reversal']);
const ASSUMED_NOTE = ' (uses an assumed set for your Pokémon, so it does not count)';

// ---------- who is in the battle ----------

// The log with what it says of the two teams: the match line, your sets (a paste, the game's own team sheet, or the
// most used spread that has the HP the game showed) and what the sheets fixed.
function teamsOf(ctx, log, teamPaste) {
  // A nickname the reader could not place is still text in the log: the paste says whose it is.
  const nicknames = teamNicknames(ctx, teamPaste);
  const events = withSpecies(log, 'you', nicknames);
  const matches = events.filter((e) => e.type === 'match');
  // Games of one match read together (sameMatch) hold one match line each; what one of them lacks another may have.
  const match = matches.length < 2 ? matches[0] ?? {} : { ...matches[0], ...Object.fromEntries(['yourTeam', 'oppSheet'].map((k) => [k, matches.map((m) => m[k]).find(Boolean) ?? ''])), players: Object.fromEntries(['you', 'opp'].map((k) => [k, matches.map((m) => m.players?.[k]).find(Boolean) ?? null])) };
  const pasteSets = parseTeamPaste(ctx, teamPaste);
  // Your team as the game's own team sheet showed it (parse.mjs, own-team.mjs): sets with their stat points are as
  // exact as --team, which still wins.
  const screenSets = parseTeamPaste(ctx, pasteBlocks(match.yourTeam ?? '').filter((b) => /^SPs:/m.test(b)).join('\n\n'));
  // The team preview's items, or your open team sheet (item, ability, nature).
  const sheets = { you: sheetSets(ctx, match.yourTeam), opp: sheetSets(ctx, match.oppSheet) };
  const observedMaxHp = new Map();
  for (const e of events) {
    if (e.type !== 'turn') continue;
    for (const slot of Object.values(e.active?.you ?? {})) {
      const id = entryOf(ctx, slot.species)?.id;
      if (id && slot.hp?.max) observedMaxHp.set(id, slot.hp.max);
    }
  }
  // Your sets: worked out once, and listed in the review (`own`) from the first time a reading needed one.
  const built = new Map(), own = new Map();
  const ownFor = (species, quietly = false) => {
    const entry = entryOf(ctx, species);
    if (!entry) return null;
    if (!built.has(entry.id)) {
      const base = entryOf(ctx, entry.baseSpecies) ?? entry;
      const given = pasteSets.get(entry.id) ?? pasteSets.get(base.id);
      const screen = given ? null : screenSets.get(entry.id) ?? screenSets.get(base.id);
      const paste = given ?? screen;
      const sheet = sheets.you.get(entry.id) ?? sheets.you.get(base.id) ?? {};
      const set = ownState(ctx, base.name, {
        paste,
        observedMaxHp: observedMaxHp.get(base.id) ?? observedMaxHp.get(entry.id),
        // A Mega form's ability is its own, not the one the sheet shows for the base form.
        item: sheet.item ?? null, ability: isMega(entry) ? undefined : sheet.ability, nature: sheet.nature,
      });
      if (entry.id !== base.id) set.state = { ...set.state, pokemon: entry };
      // An open team sheet (not a team preview, which gives only items) fixed these, unless --team gave the set.
      const fromSheet = paste || !(sheet.ability || sheet.nature) ? []
        : [sheet.item && 'item', !isMega(entry) && sheet.ability && 'ability', sheet.nature && 'nature'].filter(Boolean);
      built.set(entry.id, { species: entry.name, ...set, sheet: fromSheet, ...(screen ? { screen: true } : {}) });
    }
    if (!quietly && !own.has(entry.id)) own.set(entry.id, built.get(entry.id));
    return built.get(entry.id);
  };
  return { events, matches, match, nicknames, pasteSets, screenSets, sheets, observedMaxHp, own, ownFor, joint: isBroadcast(match, events) };
}

// The loop over this log, told what the review knows of the catalog and the sets.
function loopOf(ctx, teams) {
  const { sheets, ownFor, observedMaxHp, joint } = teams;
  const pasted = (side, species, quietly) => (side === 'you' && ownFor(species, quietly)?.source === 'paste' ? ownFor(species, quietly) : null);
  const battle = new Battle(teams.events, {
    entryOf: (species) => entryOf(ctx, species),
    moveOf: (name) => ctx.moveLookup.get(normalizeId(name)),
    isMega,
    sheetAbility: (side, entry) => sheets[side].get(entry.id)?.ability,
    // A set that was given whole names its ability and its item; '' where it has none.
    setAbility: (side, species, quietly) => { const o = pasted(side, species, quietly); return o ? o.state.ability?.id ?? '' : undefined; },
    setItem: (side, species, quietly) => { const o = pasted(side, species, quietly); return o ? o.state.item?.name ?? '' : sheets[side].get(entryOf(ctx, species)?.id)?.item ?? undefined; },
    fullHp: (species) => observedMaxHp.get(battle.baseId(species)),
    oppPreview: teams.match.oppPreview,
    joint,
  });
  return battle;
}

// The loop over a turn log, ready to be played: the checker of battle-loop.mjs starts it this way.
export function battleOf(ctx, log, { teamPaste = '' } = {}) { return loopOf(ctx, teamsOf(ctx, log, teamPaste)); }

// The Pokémon whose sets are worked out, by "side:id": the opponent's, and on a broadcast both sides'. Each with the
// listed sets it can have (candidates) and the readings of it (checks).
function unitsOf(ctx, teams, battle, chosen) {
  const { sheets, pasteSets, screenSets, joint } = teams;
  const units = new Map();
  const unitFor = (side, species) => {
    const entry = entryOf(ctx, species);
    if (!entry) return null;
    const mega = battle.megaOf.get(battle.ref(side, species)) ?? null;
    const id = `${side}:${mega ? battle.baseId(species) : entry.id}`;
    if (!units.has(id)) {
      const base = entryOf(ctx, entry.baseSpecies) ?? entry;
      const reveal = battle.reveals.get(`${side}:${entry.id}`) ?? battle.reveals.get(`${side}:${base.id}`) ?? {};
      // The sheet shows the form the Pokémon starts in: a Mega form keeps its nature, and has an ability and an item of
      // its own. Other forms (Rotom-Wash, Indeedee-F) are on the sheet as themselves.
      const shown = sheets[side].get(entry.id) ?? sheets[side].get(base.id) ?? {};
      const sheet = mega ? { nature: shown.nature } : shown;
      const item = mega ? megaStone(ctx, mega.name) : sheet.item ?? reveal.item ?? null;
      const ability = shown.ability ?? reveal.ability ?? null; // of the form it starts in
      // The forms its plain name can stand for, and the one somebody chose among them. The sheet names the form.
      // Otherwise every form the name can stand for that can have the ability it showed.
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
  // What the form on the field changes in the candidate sets: a Pokémon that Mega Evolves in this game is read before
  // that too, with the stats and ability it had then. A candidate set carries its own form otherwise.
  const formState = (t, species) => {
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
  // A candidate set as its Pokémon stood on a board: its form, stages, item, status, HP.
  const nowOf = (t, species, board, more = {}) => {
    const form = formState(t, species);
    const share = board.hp.get(battle.ref(t.side, species));
    const hp = share == null ? {} : { currentHpFraction: Math.min(1, Math.max(share, 1) / 100) };
    return (state) => ({ ...battle.stateFor(board, t.side, species, { ...state, ...form }), ...hp, ...more });
  };
  return { units, unitFor, formState, maybeSturdy, nowOf };
}

// ---------- the rules ----------
// Each group below is given the review being written (r: the catalog, the teams, the loop, the units and where the
// readings and notes go) and answers the rules it adds to the loop's walk.

// What was seen happening that an ability forbids: the Pokémon has none of those abilities.
function abilityRules(r) {
  const { ctx, battle, unitFor, joint } = r;
  // `seen` happened to an opposing Pokémon, which the abilities `ids` would have stopped. Said once per rule. Like an
  // item rule it is never weighed against the readings.
  const forbids = (species, rule, ids, seen) => {
    if (joint || !battle.abilityStands('opp', species)) return;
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
      r.addNote(`${text}, but ${!t.open ? `it ${t.ability ? 'was shown to have' : 'can only have'} ${t.candidates[0].state.ability?.name}` : 'that leaves it no ability'}: something is likely misread, so this is not counted`);
      t.misread.add(rule);
      return;
    }
    t.checks.push({ turn: battle.turn, game: battle.game, at: battle.at, kind: 'ability', rule, text, said: { abilities: named }, fits, assumed: false });
    r.addNote(text);
  };
  r.forbids = forbids;
  return {
    // A status the choose screen shows, taken in the turn that just ended.
    status(a) {
      if (!STATUS_WORD[a.status] || !entryOf(ctx, a.species)) return;
      forbids(a.species, `status-${a.status}`, [...KEEPS_OFF[a.status], ...KEEPS_ALL_OFF], `${a.species} is ${STATUS_WORD[a.status]}`);
    },
    // A stat of theirs that fell: to Intimidate, when one of yours that can have it came in and no move was made
    // since; or to your move, when that move lowers just these stats. A Pokémon's own move, or a stat the move does
    // not lower, says nothing.
    statChanged(e) {
      if (e.side !== 'opp' || e.conf === 'unsure' || !entryOf(ctx, e.species)) return;
      const fell = Object.entries(e.stages ?? {});
      if (!fell.length || fell.some(([, n]) => !(n < 0))) return;
      const words = listed(fell.map(([k]) => STAT_WORDS[k] ?? k));
      const stops = [...KEEPS_STATS, ...fell.flatMap(([k]) => KEEPS_STAT[k] ?? [])];
      if (fell.length === 1 && e.stages.atk === -1 && battle.entered.some(([side, sp]) => side === 'you' && battle.canHave('you', sp, ['intimidate']))) {
        forbids(e.species, 'intimidate', [...stops, ...NOT_INTIMIDATED], `${e.species}'s Attack fell to Intimidate`);
        return;
      }
      const m = battle.lastMove, move = m?.moveEntry;
      if (!move || m.side !== 'you' || m.conf === 'unsure' || battle.entered.length || move.target === 'self' || battle.mayBreak(m.species)) return;
      const lowers = move.category === 'Status' ? move.boosts : move.secondary?.chance === 100 ? move.secondary.boosts : null;
      if (!lowers || fell.length !== Object.keys(lowers).length || fell.some(([k, n]) => lowers[k] !== n)) return;
      if (m.targets?.length && !/^all/.test(move.target ?? '') && !m.targets.includes(slotKey('opp', e.slot))) return;
      forbids(e.species, `drop-${fell.map(([k]) => k).join('-')}`, stops, `${e.species}'s ${words} fell to ${m.move}`);
    },
  };
}

// What was read rules an item out for every spread: from the moves a Pokémon picked, from how long what it set
// lasted, and from HP that did not change by the next choose screen.
function itemRules(r) {
  const { battle, unitFor, joint, ownFor } = r;
  // `impossible(item)` says which items the reading rules out. Said once per rule, never weighed.
  // shown: how to name the item it was shown to hold, where that speaks against the rule.
  const itemRule = (side, species, rule, text, impossible, said, shown = () => 'one', step = battle.at) => {
    const t = unitFor(side, species);
    if (!t || t.checks.some((c) => c.rule === rule)) return; // said once: it does not change
    const fits = t.candidates.map((c) => ({ id: c.id, ok: !impossible(c.item) }));
    if (fits.every((f) => f.ok)) return;
    // An item that was shown stands: then something was misread, which says nothing of the spread.
    if (t.itemKnown) {
      if (!t.misread.has(rule)) r.addNote(`${text}, but it was shown to hold ${shown(t.candidates[0].item)}: one of these is likely misread, so this is not counted`);
      t.misread.add(rule);
      return;
    }
    t.checks.push({ turn: battle.turn, game: battle.game, at: step, kind: 'item', rule, text, said, fits, assumed: false });
    r.addNote(`${text}: ${r.summarizeFits(t, fits)}`);
  };
  // The item that makes it last eight turns instead of five.
  const extender = (what, value) => (what === 'weather' ? ROCKS[value] : what === 'terrain' ? 'Terrain Extender' : 'Light Clay');
  const lastingWord = (what, value) => (what === 'weather' ? WEATHER_WORD[value] ?? value : what === 'terrain' ? `${value[0].toUpperCase()}${value.slice(1)} Terrain` : value);
  // What this turn's hits may still say of an item, judged at the next choose screen: who dealt damage, who was left
  // below half, whom your contact move touched.
  const facts = new WeakMap();
  const factsOf = (record) => { if (!facts.has(record)) facts.set(record, { dealt: new Map(), left: new Map(), touched: [] }); return facts.get(record); };

  return {
    // What picking this move says of the item: a Choice item allows one move until its holder leaves the field, and
    // an Assault Vest no status move.
    picks(m, move, before) {
      const says = (rule, text, impossible, said) => itemRule(m.side, m.species, rule, text, impossible, said);
      if (before && before.id !== move.id) says('choice', `${m.species} used ${before.name} and ${move.name} without leaving the field, so it holds no Choice item`, (item) => /^Choice /.test(item), { moves: [before.name, move.name] });
      if (move.category === 'Status') says('vest', `${m.species} used ${move.name}, a status move, so it holds no Assault Vest`, (item) => item === 'Assault Vest', { moves: [move.name] });
    },

    // `total` turns is how long what a Pokémon set was seen to last: five rules the item out, eight proves it.
    lasted(rec, total) {
      const item = extender(rec.what, rec.value);
      if (!item || !LASTS.includes(total) || !rec.known || (rec.side !== 'opp' && !joint)) return;
      // Its item may be doing nothing, or the Pokémon the log names may be a Zoroark shown as it.
      if (battle.roomed || battle.mayDisguise(rec.side)) return;
      const long = total === LASTS[1];
      const text = `The ${lastingWord(rec.what, rec.value)} ${rec.species} set lasted ${total} turns, so it holds ${long ? an(item) : `no ${item}`}`;
      itemRule(rec.side, rec.species, `lasts-${rec.what}`, text, (held) => (held === item) !== long, { what: rec.what, value: rec.value, turns: total, item, holds: long }, an);
    },

    // A hit as the turn's HP rules need it.
    hit(m, hp) {
      const record = battle.record;
      if (joint || !record || !m.moveEntry || m.moveEntry.category === 'Status' || m.conf === 'unsure' || hp.conf === 'unsure' || hp.src === 'inferred' || hp.effect === 'immune') return;
      if (hp.from == null || hp.to == null || !(hp.from > hp.to)) return;
      const q = factsOf(record), at = battle.at;
      const attacker = battle.ref(m.side, m.species), target = battle.ref(hp.side, hp.species);
      if (m.side === 'opp' && hp.side === 'you' && !q.dealt.has(attacker)) q.dealt.set(attacker, m);
      if (m.side !== 'you' || hp.side !== 'opp') return;
      const takes = CHANGES_TARGET_ITEM.has(m.moveEntry.id);
      if (hp.from > 75 && hp.to > 0 && hp.to <= 49 && !takes && battle.lowAt.get(target) === at && !battle.itemUnknown.has(target) && !m.board.itemMoved.has(target)) q.left.set(target, { at, to: hp.to, move: m.move });
      else q.left.delete(target);
      // Contact that the helmet answers: not through Long Reach, Protective Pads or a Punching Glove, nor felt with Magic Guard.
      const own = ownFor(m.species), held = normalizeId(own?.state.item?.name ?? '');
      const padded = held === 'protectivepads' || (held === 'punchingglove' && m.moveEntry.flags?.punch);
      // Your own item decides it too: so only with your set pasted and its item still its own; a Shell Bell gives HP back.
      const mine = battle.ref('you', m.species), sure = own?.source === 'paste' && !battle.itemUnknown.has(mine) && !m.board.itemMoved.has(mine) && held !== 'shellbell';
      if (sure && m.moveEntry.flags?.contact && !takes && !m.moveEntry.drain && !padded && !battle.canHave('you', m.species, ['longreach', 'magicguard']) && !battle.itemUnknown.has(target) && !battle.megaOf.has(target) && !battle.mayDisguise('opp')) {
        q.touched.push({ species: m.species, move: m.move, target: hp.species, at });
      }
    },

    // The turn that just ended, with the choose screen after it: HP that did not change is two readings, and where
    // nothing else touched the Pokémon between them it shows that its item did nothing.
    turnEnds(record, next) {
      if (joint) return;
      const q = factsOf(record);
      // An ability that was changed or switched off (Skill Swap, Entrainment, Gastro Acid): the abilities these rules
      // look for (Magic Guard, Long Reach, Unnerve) may stand where the catalog does not put them.
      if (battle.abilityOdd || battle.abilityUnknown.size) return;
      const grassy = [record.field.terrain, next.field?.terrain].includes('grassy');
      const shown = (screen, side, species) => Object.values(screen?.[side] ?? {}).find((a) => a && battle.baseId(a.species) === battle.baseId(species));
      const cameIn = (side) => battle.cameIn.some(([s]) => s === side);
      for (const a of Object.values(record.active.opp ?? {})) {
        if (!a || !r.entryOf(a.species)) continue;
        const id = battle.ref('opp', a.species), after = shown(next.active, 'opp', a.species);
        if (!after || record.swapped.has(id) || battle.megaOf.has(id) || battle.itemUnknown.has(id) || battle.consumed.has(id) || battle.mayDisguise('opp')) continue;
        const read = record.hp.get(id) ?? [];
        const now = after.hp?.pct ?? null;
        if (now == null) continue;
        const sure = (x) => x.e.conf !== 'unsure' && x.e.src !== 'inferred' && x.e.to != null;
        // Life Orb: its move did damage, and from the last HP read before that move to the next choose screen nothing changed.
        const dealt = q.dealt.get(id);
        if (dealt && !grassy && !battle.seeded && !battle.roomed && !cameIn('opp') && !battle.wished.has('opp') && !record.heals.has('opp') && !dealt.moveEntry.drain && !battle.canHave('opp', a.species, NO_ORB_LOSS)) {
          const before = read.filter((x) => x.at < dealt.at), later = read.filter((x) => x.at > dealt.at);
          const from = before.length ? (sure(before.at(-1)) ? before.at(-1).e.to : null) : a.hp?.pct ?? null;
          if (from != null && !later.length && from === now && now > 0) {
            itemRule('opp', a.species, 'lifeorb', `${a.species} dealt damage with ${dealt.move} and its HP stayed at ${now}%, so it holds no Life Orb`, (item) => item === 'Life Orb', { move: dealt.move, hp: now }, an, dealt.at);
          }
        }
        // Sitrus Berry: a hit took it from above half to below, and it has no more on the next choose screen.
        const hit = q.left.get(id);
        const yours = [...Object.values(record.active.you ?? {}), ...Object.values(next.active?.you ?? {}), ...battle.cameIn.filter(([side]) => side === 'you').map(([, species]) => ({ species }))];
        if (hit && battle.counted && !battle.seeded && !battle.roomed && !battle.noBerry && !battle.worn && battle.lowAt.get(id) === hit.at && !STATUS[after.status] && !['sand'].includes(next.field?.weather) && !yours.some((x) => x && battle.canHave('you', x.species, ['unnerve'])) && !battle.canHave('opp', a.species, ['klutz'])) {
          const later = read.filter((x) => x.at > hit.at);
          // An attack after the hit may have reached it, and a move of its own may have cost it HP, with the line unread.
          const paid = record.moves.some((m) => m.at > hit.at && (!m.moveEntry || m.moveEntry.category !== 'Status' || COSTS_HP.has(m.moveEntry.id)));
          if (!later.length && !paid && Math.abs(now - hit.to) <= 1) {
            itemRule('opp', a.species, 'sitrus', `${a.species} was left at ${hit.to}% by ${hit.move} and is at ${now}% on the next choose screen, so it holds no Sitrus Berry`, (item) => item === 'Sitrus Berry', { move: hit.move, left: hit.to, hp: now }, an, hit.at);
          }
        }
      }
      // Rocky Helmet: your contact move hit it, and your Pokémon has the HP it had, with nothing else read for it.
      for (const touch of q.touched) {
        const me = shown(record.active, 'you', touch.species), after = shown(next.active, 'you', touch.species);
        const id = battle.ref('you', touch.species);
        if (!me || !after || record.swapped.has(id) || (record.hp.get(id) ?? []).length || grassy || battle.seeded || battle.roomed || cameIn('you') || battle.wished.has('you') || record.heals.has('you') || battle.canHave('you', touch.species, HEALED_BY_A_MOVE) || battle.canHave('opp', touch.target, ['klutz'])) continue;
        if (me.hp?.cur == null || me.hp.cur !== after.hp?.cur) continue;
        itemRule('opp', touch.target, 'helmet', `your ${touch.species}'s ${touch.move} made contact with ${touch.target} and ${touch.species} lost no HP, so it holds no Rocky Helmet`, (item) => item === 'Rocky Helmet', { move: touch.move, other: touch.species }, an, touch.at);
      }
    },
  };
}

// Who moved first: a reading of the Speed of their Pokémon against yours, or on a broadcast of two sets against
// each other. A priority that an ability gives and the order contradicts rules that ability out.
function orderReadings(r) {
  const { ctx, battle, unitFor, joint, ownFor, nowOf, formState } = r;
  // Priority that depends on the field or an ability is not knowable from the log alone, so those pairs are skipped
  // rather than guessed.
  const priorityKnown = (m) => {
    const move = m.moveEntry;
    if (!move) return false;
    if (move.id === 'grassyglide') return false;
    const abilities = (entryOf(ctx, m.species)?.abilities ?? []).map(normalizeId);
    if (abilities.includes('prankster') && move.category === 'Status') return false;
    if (abilities.includes('triage') && move.flags?.heal) return false;
    if (abilities.includes('galewings') && move.type === 'Flying') return false;
    return true;
  };
  // A Flying move of a Pokémon that can have Gale Wings, with its HP unread: the ability works at full HP only.
  const galeOpen = (m) => m.moveEntry?.type === 'Flying' && battle.canHave(m.side, m.species, ['galewings']) && m.board.hp.get(battle.ref(m.side, m.species)) == null;
  // The move's name was read for sure, or a line after it names the move as what changed the field.
  const moveSure = (m) => {
    if (m.conf !== 'unsure') return true;
    for (const e of battle.events.slice(m.at + 1)) {
      if (['move', 'turn', 'match', 'end'].includes(e.type)) return false;
      if (e.type === 'field' && e.by?.side === m.side && normalizeId(e.by.move) === normalizeId(m.move)) return true;
    }
    return false;
  };
  Object.assign(r, { priorityKnown, galeOpen });

  // On a broadcast: the first is the faster one, or the slower one in Trick Room; a tie goes either way.
  // seen: for what is no move ({ by, at }): then nothing jumps ahead, and the reading stands at that line.
  const linkOrder = (first, second, board, f, trickRoom, seen = null) => {
    const a = unitFor(first.side, first.species), b = unitFor(second.side, second.species);
    if (!a || !b) return;
    const [nowA, nowB] = [nowOf(a, first.species, board), nowOf(b, second.species, board)];
    // One that may have jumped ahead is as fast as it has to be.
    const speed = (now, state) => { const s = now(state); return !seen && now === nowA && jumpsAhead(s) ? (trickRoom ? -1e6 : 1e6) : finalSpeed(s, f); };
    // The item, if it changes the Speed.
    const speedItem = (now, state) => (speed(now, state) === speed(now, { ...state, item: null }) ? '' : state.item?.id ?? '');
    const holds = (x, y) => x === y || (x > y) !== trickRoom;
    const against = (now, other, order) => {
      const judge = (m) => order(m.speed, other);
      const measure = (state) => ({ speed: speed(now, state) });
      return { as: now, measure, judge, size: () => other, between: () => false, fit: (state) => ({ ok: judge(measure(state)) }) };
    };
    r.addLink(a, b, {
      kind: 'speed', unsure: false, itemA: (state) => speedItem(nowA, state), itemB: (state) => speedItem(nowB, state),
      forA: (state) => { const y = speed(nowB, state); return against(nowA, y, holds); },
      forB: (state) => { const x = speed(nowA, state); return against(nowB, x, (y, other) => holds(other, y)); },
    }, { kind: 'speed', unsure: false, said: { first: a, second: b, ...(seen ? { seen: seen.by } : { moves: [first.move, second.move] }), trickRoom }, ...(seen ? { at: seen.at } : {}) });
  };

  // Abilities that change the Speed with something the log may not show: where a Pokémon can have one and its
  // ability is not known, what else goes in Speed order says nothing.
  const SPEED_ABILITIES = ['swiftswim', 'chlorophyll', 'sandrush', 'slushrush', 'surgesurfer', 'quickfeet', 'unburden', 'slowstart'];
  const speedOpen = (side, species, t) => !t?.open && battle.canHave(side, species, SPEED_ABILITIES) && !(battle.abilityOn(side, species) && battle.abilityStands(side, species));
  // What the end of a turn does to each Active Pokémon in Speed order, as the log names it. One effect is compared
  // with itself only: Showdown's rules put Grassy Terrain and Leftovers at one step and each other effect at its own.
  const EFFECTS = [
    { by: 'terrain', is: (e, board) => e.cause === 'terrain' && board.field.terrain === 'grassy' && !(e.to < e.from) },
    { by: 'leftovers', is: (e) => e.cause === 'item' && normalizeId(e.item ?? '') === 'leftovers' },
    { by: 'sand', is: (e) => e.cause === 'weather' && e.weather === 'sand' },
    { by: 'burn', is: (e) => e.cause === 'status' && e.status === 'brn' && !(e.to > e.from) },
    { by: 'poison', is: (e) => e.cause === 'status' && ['psn', 'tox'].includes(e.status) && !(e.to > e.from) },
  ];
  // Grassy Terrain's heal has the game's plain "HP was restored" text, which a Wish, Aqua Ring, Ingrain or a healing
  // move prints too: the line counts only where none of those can be it, and where a read size is a sixteenth.
  const GRASSY_ROW = END_OF_TURN.find((row) => row.id === 'grassy-terrain');
  const grassyHeal = (record, e) => {
    if (battle.wished.has(e.side) || record.heals.has(e.side) || ['aquaring', 'ingrain'].some((id) => battle.used.has(id))) return false;
    if (e.from == null || e.to == null) return true;
    const max = e.unit === 'hp' ? battle.know.fullHp(e.species) : 100;
    return max ? sizeFits(GRASSY_ROW, e, max, e.unit) : false;
  };
  // Two Pokémon did something that goes in Speed order and by nothing else (no priority, no Quick Claw): the first
  // is the faster, or the slower in Trick Room. first, second: { side, species, at }; by: a key of SEEN.
  const wentFirst = (first, second, board, by) => {
    if (first.side === second.side && !joint) return;
    const m = { board };
    if ([first, second].some((x) => r.unsettled(m, x.side, x.species, 'spe'))) return;
    if ([first, second].some((x) => battle.canHave(x.side, x.species, ['unburden']) && board.consumed.has(battle.ref(x.side, x.species)))) return;
    const trickRoom = Boolean(board.field.trickRoom);
    const f = battle.fieldFor(board);
    if (joint) {
      if ([first, second].some((x) => speedOpen(x.side, x.species, unitFor(x.side, x.species)))) return;
      linkOrder(first, second, board, f, trickRoom, { by, at: second.at });
      return;
    }
    const mine = first.side === 'you' ? first : second, theirs = first.side === 'opp' ? first : second;
    const o = ownFor(mine.species), t = unitFor('opp', theirs.species);
    if (!o || !t || speedOpen('opp', theirs.species, t)) return;
    const mySpeed = finalSpeed(battle.stateFor(board, 'you', mine.species, o.state), f);
    const oppFirst = first.side === 'opp';
    const now = nowOf(t, theirs.species, board);
    const measure = (state) => ({ speed: finalSpeed(now(state), f), ahead: 0 });
    const judge = ({ speed }) => speed === mySpeed || (speed > mySpeed) !== trickRoom === oppFirst;
    const fits = t.candidates.map((c) => {
      const { speed } = measure(c.state), tie = speed === mySpeed;
      return { id: c.id, ok: judge({ speed }), tie, speed, ...(tie ? { p: 0.5 } : {}) };
    });
    const text = `${theirs.species} ${SEEN[by]} ${oppFirst ? 'before' : 'after'} your ${mine.species} (Speed ${mySpeed}${trickRoom ? ', Trick Room' : ''})`;
    const assumed = o.source !== 'paste';
    const check = { turn: battle.turn, game: battle.game, at: second.at, kind: 'speed', text, said: { other: mine.species, before: oppFirst, trickRoom, seen: by }, fits, assumed };
    t.checks.push(check);
    r.readings.set(check, { measure, judge, as: (state) => ({ ...state, ...formState(t, theirs.species) }) });
    r.addNote(`${text}: ${r.summarizeFits(t, fits)}${assumed ? ASSUMED_NOTE : ''}`);
  };

  return {
    // Two Mega Evolutions in one turn: the faster goes first, by the Speed each had before it. A line read after a
    // move of that turn was read late, and says nothing.
    megaOrder(first, second) {
      if (first.late || second.late || first.shifted) return;
      wentFirst({ side: first.side, species: first.pre, at: first.at }, { side: second.side, species: second.pre, at: second.at }, first.board, 'mega');
    },

    // The turn's end: each effect comes to the Active Pokémon in Speed order (EFFECTS). Only lines read for sure after
    // the turn's last move count, with the board as it stood at the first of them: what came after (a Speed Boost, a
    // replacement's weather) did not order them. Nothing is said where Trick Room or a Tailwind on that board is not
    // on the next choose screen: one that ran out at this turn's end may or may not have counted.
    turnEnds(record, next) {
      if (battle.abilityOdd) return;
      const last = record.moves.at(-1)?.at ?? record.at, seen = new Map();
      for (const lines of record.hp.values()) {
        for (const x of lines) {
          const by = x.at > last && x.e.conf === 'sure' && x.e.src !== 'inferred' && EFFECTS.find((f) => f.is(x.e, x.board))?.by;
          if (!by || (by === 'terrain' && !grassyHeal(record, x.e))) continue;
          if (!seen.has(by)) seen.set(by, []);
          if (!seen.get(by).some((h) => h.side === x.e.side && h.species === x.e.species)) seen.get(by).push({ side: x.e.side, species: x.e.species, at: x.at, board: x.board });
        }
      }
      const all = [...seen.values()].flat().sort((a, b) => a.at - b.at);
      if (!all.length) return;
      const { board } = all[0], now = board.field, then = next.field ?? {};
      if (Boolean(now.trickRoom) !== Boolean(then.trickRoom) || ['you', 'opp'].some((side) => Boolean(now.tailwind?.[side]) !== Boolean(then.tailwind?.[side]))) return;
      for (const [by, lines] of seen) {
        lines.sort((a, b) => a.at - b.at);
        for (const [i, first] of lines.entries()) for (const second of lines.slice(i + 1)) wentFirst(first, second, board, by);
      }
    },

    order(first, second) {
      if (first.side === second.side && !joint) return; // your own two say nothing of the opponent
      if (battle.bent) return;
      if (joint && (!priorityKnown(first) || !priorityKnown(second) || first.priority !== second.priority)) return;
      if ([first, second].some((m) => r.unsettled(first, m.side, m.species, 'spe'))) return;
      // The order is settled when the first of the two moves: what that move does (Icy Wind, Tailwind) comes after.
      const board = first.board;
      const trickRoom = Boolean(board.field.trickRoom);
      const f = battle.fieldFor(board);
      if (joint) { linkOrder(first, second, board, f, trickRoom); return; }
      const mine = first.side === 'you' ? first : second;
      const theirs = first.side === 'opp' ? first : second;
      const o = ownFor(mine.species);
      const t = unitFor('opp', theirs.species);
      if (!o || !t) return;
      if (!mine.moveEntry || !theirs.moveEntry || [mine, theirs].some((m) => m.moveEntry.id === 'grassyglide')) return;
      // A move whose priority goes by the ability (Prankster, Gale Wings) is read with each set's own ability, where
      // the log leaves no doubt of the ability or the move; your own, where your set is known.
      if (!priorityKnown(mine) && o.source !== 'paste') return;
      if (!priorityKnown(theirs) && !(battle.abilityStands('opp', theirs.species) && !t.mega && moveSure(theirs))) return;
      if (galeOpen(mine) || galeOpen(theirs)) return;
      const myShare = board.hp.get(battle.ref('you', mine.species));
      const myState = { ...battle.stateFor(board, 'you', mine.species, o.state), ...(myShare == null ? {} : { currentHpFraction: Math.min(1, myShare / 100) }) }, mySpeed = finalSpeed(myState, f);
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
      if (wrong.length && wrong.length < t.candidates.length && !priorityKnown(theirs) && !battle.called.has(battle.ref('opp', theirs.species)) && !theirs.moveEntry.flags?.dance) {
        const ids = [...new Set(wrong.map((c) => normalizeId(c.state.ability?.name)))];
        const mark = myPriority > 0 ? `, a move of priority +${myPriority}` : '';
        r.forbids(theirs.species, `order-${ids.join('-')}`, ids, `${theirs.species}'s ${theirs.move} came ${oppFirst ? 'before' : 'after'} your ${mine.species}'s ${mine.move}${mark}`);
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
      const check = { turn: battle.turn, game: battle.game, at: battle.at, kind: 'speed', text, said: { other: mine.species, before: oppFirst, trickRoom }, fits, assumed };
      t.checks.push(check);
      r.readings.set(check, { measure, judge, as: (state) => ({ ...state, ...formState(t, theirs.species) }) });
      r.addNote(`${text}: ${r.summarizeFits(t, fits)}${assumed ? ASSUMED_NOTE : ''}`);
    },
  };
}

// A hit: a reading of the set that dealt it or took it, by its size. On a broadcast a question about both sets.
function hitReadings(r) {
  const { ctx, battle, unitFor, joint, ownFor, nowOf, maybeSturdy } = r;
  const whose = (side) => (side === 'opp' ? '' : 'your ');
  // A status the next choose screen shows on either side, taken some time this turn, that would change this hit.
  const statusOpen = (m, hp) => {
    const [a, b] = [battle.ref(m.side, m.species), battle.ref(hp.side, hp.species)].map((id) => battle.coming.get(id));
    if (!a && !b) return '';
    const as = (side, species, status) => {
      const entry = formInGame(ctx, entryOf(ctx, species)), shown = battle.abilityOn(side, species);
      return { ...sideState(ctx, entry.name, shown ? { ability: shown } : {}), status: status ?? m.board.statuses.get(battle.ref(side, species)) ?? '' };
    };
    const size = (x, y) => { const res = calculateDamage({ attacker: x.pokemon, defender: y.pokemon, move: m.moveEntry, attackerState: x, defenderState: y, field: battle.fieldFor(m.board, m, hp), critical: false, moveOptions: {} }); return `${res.minDamage}/${res.maxDamage}`; };
    if (!entryOf(ctx, m.species) || !entryOf(ctx, hp.species)) return '';
    return size(as(m.side, m.species), as(hp.side, hp.species)) === size(as(m.side, m.species, a), as(hp.side, hp.species, b)) ? '' : 'a status that changes it was taken some time this turn';
  };
  // Why the size of this hit cannot be worked out, or '': something about one of the two is open at this move.
  const open = (m, hp) => r.unsettled(m, m.side, m.species) || r.unsettled(m, hp.side, hp.species) || statusOpen(m, hp)
    || (POWER_BY_HP.has(m.moveEntry.id) && m.board.hp.get(battle.ref(m.side, m.species)) === null ? 'its own HP was not read' : '')
    || (r.galeOpen(m) && [...m.board.active].some(([slot, sp]) => slot.startsWith(`${hp.side}.`) && battle.canHave(hp.side, sp, STOPS_PRIORITY)) ? 'its own HP was not read, so whether Gale Wings gave the move priority is not known' : '')
    || (openEffect(m.board.past, battle.ref(hp.side, hp.species)) || ['burnup', 'doubleshock'].includes(openEffect(m.board.past, battle.ref(m.side, m.species))) ? 'no hit of a move it used before was read, and what that move leaves on it goes by whether it hit' : '')
    || (AFTER_A_FAILURE.has(m.moveEntry.id) && mayHaveFailed(m.board.past, battle.ref(m.side, m.species)) ? 'its power goes by whether the move before it failed' : '');

  const linkHit = (m, hp, board, f, moveOptions, unsure) => {
    const a = unitFor(m.side, m.species), b = unitFor(hp.side, hp.species);
    if (!a || !b) return;
    const ko = hp.to === 0, observed = hp.from - hp.to;
    const sturdy = maybeSturdy(b, hp.species);
    const nowA = nowOf(a, m.species, board);
    const nowB = nowOf(b, hp.species, board, { ...(sturdy ? { ability: sturdy.other } : {}), currentHpFraction: Math.min(1, Math.max(hp.from, 1) / 100) });
    const holder = battle.ref(hp.side, hp.species);
    const given = { move: m.moveEntry, f, moveOptions, observed, ko, unit: 'pct', from: hp.from, holder, sashKnown: !battle.itemUnknown.has(holder), crit: hp.crit, sturdy: sturdy?.sturdy };
    // The hit only depends on some stats of each side; the same final values give the same hit, so it is worked out once.
    const size = (x, y) => { const res = calculateDamage({ attacker: x.pokemon, defender: y.pokemon, move: m.moveEntry, attackerState: x, defenderState: y, field: f, critical: false, moveOptions }); return res.supported ? `${res.minDamage}/${res.maxDamage}` : ''; };
    const [x0, y0] = [nowA(a.candidates[0].state), nowB(b.candidates[0].state)];
    const at = (state, sp) => ({ ...state, sp: { ...Object.fromEntries(STAT_KEYS.map((k) => [k, 0])), ...sp } });
    // One set of each form either Pokémon can be: forms differ in types and stats, so each is looked at by itself.
    const ofEachForm = (t, now) => t.forms.map((form) => now((t.candidates.find((c) => c.form === form.name) ?? t.candidates[0]).state));
    const [xs, ys] = [ofEachForm(a, nowA), ofEachForm(b, nowB)];
    const oneForm = xs.length === 1 && ys.length === 1;
    const moves = (test) => STAT_KEYS.filter((k) => (k === 'spe' && POWER_BY_SPEED.has(m.moveEntry.id)) || xs.some((x) => ys.some((y) => test(x, y, { [k]: SP_MAX }) !== size(at(x), at(y)))));
    const deals = moves((x, y, sp) => size(at(x, sp), at(y))), takes = ['hp', ...moves((x, y, sp) => size(at(x), at(y, sp))).filter((k) => k !== 'hp')];
    // An item that does nothing to the hardest hit there can be, from the most to the least trained, does nothing to any:
    // items multiply a hit. Those count as no item. The ones that work only at some sizes or Speeds are kept apart.
    const hard = { ...at(x0, Object.fromEntries(deals.map((k) => [k, SP_MAX]))), nature: deals.includes('spa') ? 'Modest' : deals.includes('def') ? 'Impish' : 'Adamant' };
    const soft = { ...at(y0), nature: takes.includes('spd') ? 'Naughty' : 'Lonely' };
    const does = (x, y) => { const res = calculateDamage({ attacker: x.pokemon, defender: y.pokemon, move: m.moveEntry, attackerState: x, defenderState: y, field: f, critical: true, moveOptions }); return res.supported ? `${res.minDamage}/${res.maxDamage}` : ''; };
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
    r.addLink(a, b, {
      deals, takes, listedOnly: POWER_BY_SPEED.has(m.moveEntry.id), itemA: (state) => itemId(nowA(state), 0), itemB: (state) => itemId(nowB(state), 1), kind: 'hit', unsure: Boolean(unsure),
      forA: (state) => { const defender = nowB(state); return hitReading({ ...given, as: nowA, sides: (s) => ({ attacker: nowA(s), defender }) }); },
      forB: (state) => { const attacker = nowA(state); return hitReading({ ...given, as: nowB, sides: (s) => ({ attacker, defender: nowB(s) }) }); },
    }, { kind: 'hit', unsure: Boolean(unsure), said: { by: a, to: b, move: m.move, amount: observed, from: hp.from, left: hp.to, ko, crit: Boolean(hp.crit) } });
  };

  return {
    // unchecked: what the loop says of the hit (battle-loop.mjs): null for none to size, or why its size says nothing.
    hit(m, hp, unchecked) {
      if (unchecked === null) return;
      const hit = `${whose(m.side)}${m.species}'s ${m.move}`, target = `${hp.side === 'you' ? 'your ' : ''}${hp.species}`;
      if (unchecked === 'ko-unread') { r.addNote(`${hit} KO'd ${target}: not checked, an earlier hit this turn had no HP reading`); return; }
      if (unchecked === 'endured') { r.addNote(`${hit} left ${target} at 1: not checked, it used Endure`); return; }
      const why = open(m, hp);
      if (why) { r.addNote(`${hit} on ${target}: not checked, ${why}`); return; }
      // A spread move is weaker when it has more than one target, also one it missed or that protected itself.
      const board = m.board;
      const others = [...board.active.keys()].filter((slot) => slot !== slotKey(m.side, m.slot) && (m.moveEntry.target === 'allAdjacent' || !slot.startsWith(`${m.side}.`)));
      const moveOptions = {
        ...(Math.max((m.targets ?? []).length, others.length) <= 1 ? { singleTarget: true } : {}), hitsReceived: m.hitsReceived,
        ...historyOptions(board.past, m.moveEntry, battle.ref(m.side, m.species), battle.ref(hp.side, hp.species), m.fallen),
      };
      const f = battle.fieldFor(board, m, hp);
      const unsure = hp.conf === 'unsure' || hp.src === 'inferred' ? ' (HP reading unsure)' : '';
      if (joint) { linkHit(m, hp, board, f, moveOptions, unsure); return; }
      const theirs = m.side === 'opp' ? m.species : hp.species, yours = m.side === 'opp' ? hp.species : m.species;
      const t = unitFor('opp', theirs);
      const o = ownFor(yours);
      if (!t || !o) return;
      const observed = hp.from - hp.to, ko = hp.to === 0;
      const assumed = o.source !== 'paste';
      const read = (kind, text, reading) => {
        const fits = t.candidates.map((c) => ({ id: c.id, ...reading.fit(c.state) }));
        const check = { turn: battle.turn, game: battle.game, at: battle.at, kind, text, said: { move: m.move, other: yours, amount: observed, ko, crit: Boolean(hp.crit) }, fits, unsure: Boolean(unsure), assumed };
        t.checks.push(check);
        r.readings.set(check, reading);
        r.addNote(`${text}: ${r.summarizeFits(t, fits)}${assumed ? ASSUMED_NOTE : ''}`);
        return fits;
      };
      if (m.side === 'opp') {
        // Their hit on yours, in HP: what it says of their attacker.
        const defender = battle.stateFor(board, 'you', hp.species, o.state);
        defender.currentHpFraction = Math.min(1, Math.max(hp.from, 1) / maxHp(defender));
        const now = nowOf(t, m.species, board);
        const holder = `you:${battle.baseId(hp.species)}`;
        read('attack', `${m.species}'s ${m.move} did ${observed} HP to your ${hp.species} (${hp.from}→${hp.to}${ko ? ', KO' : ''}${hp.crit ? ', crit' : ''})${unsure}`,
          hitReading({ sashKnown: !battle.itemUnknown.has(holder), as: now, sides: (state) => ({ attacker: now(state), defender }), move: m.moveEntry, f, moveOptions, observed, ko, unit: 'hp', from: hp.from, holder, crit: hp.crit }));
        return;
      }
      // Your hit on theirs, in percent: what it says of their target.
      const attacker = battle.stateFor(board, 'you', m.species, o.state);
      if (board.hp.get(battle.ref('you', m.species)) != null) attacker.currentHpFraction = Math.max(board.hp.get(battle.ref('you', m.species)), 1) / 100;
      const sturdy = maybeSturdy(t, hp.species);
      const now = nowOf(t, hp.species, board, { ...(sturdy ? { ability: sturdy.other } : {}), currentHpFraction: Math.min(1, Math.max(hp.from, 1) / 100) });
      const holder = `opp:${battle.baseId(hp.species)}`;
      const fits = read('defense', `your ${m.species}'s ${m.move} did ${observed}% to ${hp.species} (${hp.from}%→${hp.to}%${ko ? ', KO' : ''}${hp.crit ? ', crit' : ''})${unsure}`,
        hitReading({ sashKnown: !battle.itemUnknown.has(holder), as: now, sides: (state) => ({ attacker, defender: now(state) }), move: m.moveEntry, f, moveOptions, observed, ko, unit: 'pct', from: hp.from, holder, crit: hp.crit, sturdy: sturdy?.sturdy }));
      // What the hit itself shows of the ability: only where some set explains its size as this move's, so that a hit
      // of another move whose line was missed proves nothing.
      if (unsure || !(observed > 0) || m.conf === 'unsure' || !fits.some((x) => x.ok) || battle.mayBreak(m.species)) return;
      if (hp.crit) r.forbids(hp.species, 'crit', NO_CRITS, `${hp.species} took a critical hit`);
      // Your move's priority is known: it does not go by an ability your set is only assumed to have.
      if (m.moveEntry.id !== 'grassyglide' && (r.priorityKnown(m) || (o.source === 'paste' && !r.galeOpen(m))) && effectivePriority(m.moveEntry, attacker, f) > 0) {
        for (const [slot, species] of board.active) if (slot.startsWith('opp.')) r.forbids(species, 'priority', STOPS_PRIORITY, `your ${m.species}'s ${m.move}, a priority move, hit ${hp.species}${battle.baseId(species) === battle.baseId(hp.species) ? '' : `, ${species}'s partner`}`);
      }
    },
  };
}

// ---------- the review ----------

// forms: a form somebody chose for a Pokémon whose name does not tell it, { 'opp:Indeedee': 'Indeedee-F' } (side, then
// the species' plain name). It is the only form tried, whatever the log names.
// setsOf(side, species), in what it returns: the listed sets a Pokémon starts from (candidates), also one without a verdict.
// takenFrom(side, species): the items its teammates surely hold, which it cannot have.
export function reviewLog(ctx, log, { teamPaste = '', forms: chosen = {} } = {}) {
  const teams = teamsOf(ctx, log, teamPaste);
  const { events, matches, match, joint, own, ownFor } = teams;
  const battle = loopOf(ctx, teams);
  const { units, unitFor, formState, maybeSturdy, nowOf } = unitsOf(ctx, teams, battle, chosen);
  const readings = new Map(); // check -> how to test it against any stat points (spread-search.mjs)
  const links = []; // on a broadcast: each reading as a question about two sets (joint-sets.mjs)
  const notes = [];
  const turnNotes = new Map();
  // What each of a side's Pokémon was shown to hold: its Mega Stone, its team sheet, the game's own text.
  const held = (side) => {
    const by = new Map(), add = (species, item) => { const e = entryOf(ctx, species), base = e && (entryOf(ctx, e.baseSpecies) ?? e).name; if (base && item && !by.has(base)) by.set(base, item); };
    for (const [id, mega] of battle.megaOf) if (id.startsWith(`${side}:`)) add(mega.name, megaStone(ctx, mega.name));
    for (const s of teams.sheets[side].values()) add(s.form, s.item);
    // An item shown after one may have changed hands can be another's.
    let moved = false;
    for (const e of events) {
      if (e.type === 'match') moved = false;
      else if (e.type === 'move' && ITEM_MOVES.has(normalizeId(e.move))) moved = true;
      else if (e.type === 'reveal' && e.side === side && e.item && !moved) add(e.species, e.item);
    }
    for (const t of units.values()) if (t.side === side && t.exact) add(t.base, t.candidates[0].item);
    by.forEach((item, base) => { if (item === 'none') by.delete(base); });
    return [...by].map(([base, item]) => ({ base, species: base, item }));
  };
  const { summarizeFits, soloVerdicts, jointVerdicts } = verdictsOf({ ctx, units, readings, links, held });
  const turnName = () => (matches.length > 1 ? `G${matches[battle.game]?.game ?? battle.game + 1} T${battle.turn}` : battle.turn);
  const r = {
    ctx, teams, battle, joint, ownFor, unitFor, formState, maybeSturdy, nowOf, readings, summarizeFits,
    entryOf: (species) => entryOf(ctx, species),
    // What could not be checked, and what a rule found, under the turn it was read in.
    addNote(text) {
      if (!turnNotes.has(turnName())) turnNotes.set(turnName(), []);
      turnNotes.get(turnName()).push(text);
    },
    // A broadcast's reading: one check that both Pokémon carry.
    addLink(a, b, link, check) {
      const both = { turn: battle.turn, game: battle.game, at: battle.at, ...check };
      links.push({ ...link, a, b, check: both });
      for (const t of [a, b]) t.checks.push(both);
    },
    // Why a reading of this Pokémon can't be worked out at this move, or '': something about it changed that turn and
    // the log does not say when, or what it holds now. stat: 'spe' for its Speed.
    unsettled(m, side, species, stat) {
      const id = battle.ref(side, species);
      if (m.board.itemMoved.has(id) && !m.board.consumed.has(id)) return 'its item may have changed hands';
      if (stat !== 'spe' && unknownTypes(m.board.past, id)) return 'it took another Pokémon\'s types';
      if (stat === 'spe' && battle.coming.get(id) === 'paralysis') return 'it was paralyzed some time this turn';
      return '';
    },
  };
  const ability = abilityRules(r), item = itemRules(r), order = orderReadings(r), hits = hitReadings(r);
  battle.play({
    ...ability, order: order.order, megaOrder: order.megaOrder,
    picks: item.picks, lasted: item.lasted,
    turnEnds(record, next) { item.turnEnds(record, next); order.turnEnds(record, next); },
    hit(m, hp, unchecked) { item.hit(m, hp); hits.hit(m, hp, unchecked); },
    replayFound: (e, fainted) => r.addNote(`from ${e.species}'s ${e.move} on: not checked, it ${fainted ? 'had fainted' : 'had moved already'}, so this is a replay or another turn`),
  });

  const verdicts = joint ? jointVerdicts() : soloVerdicts([...units.values()].filter((t) => t.checks.length));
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
  const readBlind = [...teams.nicknames].filter(([nick]) => log.some((e) => e.species === nick || e.in === nick || e.out === nick)).map(([nickname, species]) => ({ nickname, species }));
  // The items a Pokémon nothing was read of cannot have: those its teammates surely hold.
  const takenFrom = (side, species) => {
    const base = unitFor(side, species)?.base;
    return new Set([...held(side).filter((h) => h.base !== base).map((h) => h.item),
      ...takenItems([new Map(), ...verdicts.filter((v) => v.items && (v.side ?? 'opp') === side && v.base !== base).map((v) => new Map(v.items.map((i) => [i.name, i.share])))])[0].keys()]);
  };
  return { match, joint, takenFrom, games: matches.length > 1 ? matches.map((m, i) => m.game ?? i + 1) : null, own: [...own.values()], verdicts, turnNotes, notes, unidentified: [...unknown.values()], readBlind, setsOf: unitFor };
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
