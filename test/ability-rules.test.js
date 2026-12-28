// What a match says of an opposing Pokémon's ability: each ability it can have is tested as part of its sets, so a hit
// or a move order only one of them explains settles it, and what happened in front of an ability that forbids it
// rules that ability out. Only things read happening count; each rule is silent where the log leaves a doubt.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculateDamage } from 'pokecal/src/engine/damage.js';
import { createField } from 'pokecal/src/engine/field.js';
import { sideState } from 'pokecal/src/data/strategy-tools.js';
import { formatReview, loadContext, opponentCandidates, reviewLog } from '../review.mjs';
import { reviewView } from '../ui/review-view.mjs';

const ctx = loadContext();
const SETS = {
  Politoed: 'Politoed @ Sitrus Berry\nAbility: Drizzle\nSPs: 32 HP / 12 Def / 22 SpA\nModest Nature\n- Protect\n',
  Dragapult: 'Dragapult @ Leftovers\nAbility: Clear Body\nSPs: 2 HP / 32 SpA / 32 Spe\nTimid Nature\n- Shadow Ball\n',
  Kingambit: 'Kingambit @ Black Glasses\nAbility: Defiant\nSPs: 32 HP / 32 Atk / 2 SpD\nAdamant Nature\n- Sucker Punch\n',
  Incineroar: 'Incineroar @ Sitrus Berry\nAbility: Intimidate\nSPs: 32 HP / 16 Def / 18 SpD\nCareful Nature\n- Fake Out\n',
  Tinkaton: 'Tinkaton @ Leftovers\nAbility: Mold Breaker\nSPs: 32 HP / 32 Atk / 2 Spe\nJolly Nature\n- Gigaton Hammer\n',
};
const TEAM = Object.values(SETS).join('\n');
const event = (e) => ({ conf: 'sure', ...e });
const match = (more = {}) => event({ type: 'match', players: { you: 'me', opp: 'them' }, yourTeam: '', ...more });
const mon = (species, pct = 100, more = {}) => ({ species, hp: { pct }, ...more });
// A choose screen: your left Pokémon, their left one, and partners where given.
const turn = (n, you, opp, { partner = null, oppPartner = null, field = {} } = {}) => event({
  type: 'turn', n, field,
  active: {
    you: { left: { species: you, hp: { cur: 200, max: 200 } }, ...(partner ? { right: { species: partner, hp: { cur: 200, max: 200 } } } : {}) },
    opp: { left: typeof opp === 'string' ? mon(opp) : opp, ...(oppPartner ? { right: typeof oppPartner === 'string' ? mon(oppPartner) : oppPartner } : {}) },
  },
});
const mine = (species, move, more = {}) => event({ type: 'move', side: 'you', slot: 'left', species, move, targets: ['opp.left'], ...more });
const theirs = (species, move, more = {}) => event({ type: 'move', side: 'opp', slot: 'left', species, move, targets: ['you.left'], ...more });
const hurt = (species, from, to, more = {}) => event({ type: 'hp', side: 'opp', slot: 'left', species, from, to, unit: 'pct', cause: 'move', ...more });
const drop = (species, stages, more = {}) => event({ type: 'stat', side: 'opp', slot: 'left', species, stages, ...more });
const verdict = (log, species) => reviewLog(ctx, log, { teamPaste: TEAM }).verdicts.find((v) => v.species === species);
const text = (log) => formatReview(reviewLog(ctx, log, { teamPaste: TEAM }));
// The chance of each ability after the match, by name; 0 for one that is ruled out.
const chances = (v) => Object.fromEntries(v.abilities.map((a) => [a.name, a.share == null ? null : Math.round(a.share * 1e9) / 1e9]));
// The abilities the match rules out.
const out = (v) => (v?.abilities ?? []).filter((a) => a.out).map((a) => a.name).sort();

// What the game would show after your Pokémon's move on a set, from full HP: the middle damage roll.
function shownAfter(attacker, move, target, at = 8) {
  const own = sideState(ctx, null, { set: SETS[attacker] });
  const defender = { ...target, currentHpFraction: 1 };
  const r = calculateDamage({ attacker: own.pokemon, defender: defender.pokemon, move: ctx.moveLookup.get(move.toLowerCase().replace(/\W/g, '')), attackerState: own, defenderState: defender, field: createField({ format: 'doubles' }), critical: false, moveOptions: { singleTarget: true } });
  return Math.max(0, Math.round((r.defenderHp - r.rolls[at]) / r.defenderHp * 100));
}
const withAbility = (species, ability) => opponentCandidates(ctx, species, { ability })[0].state;

// ---------- each ability is part of the tested sets ----------

test('a Pokémon whose ability was not shown is tested with each ability it can have, by ladder use', () => {
  const sets = opponentCandidates(ctx, 'Dragonite', { abilities: true });
  assert.deepEqual([...new Set(sets.map((c) => c.ability))].sort(), ['Inner Focus', 'Multiscale']);
  const share = (name) => sets.filter((c) => c.ability === name).reduce((n, c) => n + c.share, 0);
  const used = Object.fromEntries(ctx.pokemonLookup.get('dragonite').champions.usage.abilities.map((a) => [a.name, a.usagePercent / 100]));
  assert.ok(Math.abs(share('Inner Focus') - used['Inner Focus']) < 1e-9);
  assert.ok(Math.abs(share('Multiscale') - used.Multiscale) < 1e-9);
  // One that was shown is the only one; so is the only one a Pokémon can have.
  assert.ok(opponentCandidates(ctx, 'Dragonite', { abilities: true, ability: 'Multiscale' }).every((c) => c.state.ability.name === 'Multiscale' && !c.ability));
  assert.ok(opponentCandidates(ctx, 'Rotom-Wash', { abilities: true }).every((c) => !c.ability));
});

test('a hit only one ability explains leaves the other no chance among the listed sets: Multiscale halves a hit at full HP', () => {
  const plain = shownAfter('Politoed', 'Ice Beam', withAbility('Dragonite', 'Inner Focus'));
  const halved = shownAfter('Politoed', 'Ice Beam', withAbility('Dragonite', 'Multiscale'));
  assert.ok(100 - halved < (100 - plain) * 0.6, 'the two abilities take clearly different hits');
  const log = (to) => [match(), turn(1, 'Politoed', 'Dragonite'), mine('Politoed', 'Ice Beam'), hurt('Dragonite', 100, to)];
  assert.deepEqual(chances(verdict(log(plain), 'Dragonite')), { 'Inner Focus': 1, Multiscale: 0 });
  assert.deepEqual(chances(verdict(log(halved), 'Dragonite')), { 'Inner Focus': 0, Multiscale: 1 });
  // That is no proof: a spread or an item nobody lists (a Yache Berry) may explain the hit with the other ability.
  assert.deepEqual(out(verdict(log(halved), 'Dragonite')), []);
  assert.match(text(log(halved)), /Ability, by ladder use and what was seen: Multiscale 100%\. No listed set with Inner Focus fits\.\n/);
  assert.doesNotMatch(text(log(halved)), /Ruled out: Inner Focus/);
});

test('an ability that was shown is the only one tested, and nothing is said of the others', () => {
  const plain = shownAfter('Politoed', 'Ice Beam', withAbility('Dragonite', 'Inner Focus'));
  const log = [match(), turn(1, 'Politoed', 'Dragonite'), event({ type: 'reveal', side: 'opp', species: 'Dragonite', ability: 'Inner Focus' }), mine('Politoed', 'Ice Beam'), hurt('Dragonite', 100, plain)];
  const v = verdict(log, 'Dragonite');
  assert.equal(v.abilities, null);
  assert.ok(v.fitting.length > 0);
  assert.doesNotMatch(text(log), /Ability:/);
});

test('with nothing that tells the abilities apart each keeps its ladder share, and the sets are counted as before', () => {
  const log = [match(), turn(1, 'Dragapult', 'Dragonite'), mine('Dragapult', 'Protect'), theirs('Dragonite', 'Protect')];
  const v = verdict(log, 'Dragonite');
  const used = Object.fromEntries(ctx.pokemonLookup.get('dragonite').champions.usage.abilities.map((a) => [a.name, a.usagePercent / 100]));
  assert.ok(Math.abs(chances(v).Multiscale - used.Multiscale) < 1e-9);
  // The listed sets are spread and item, as on the page: an ability does not make two of one.
  const listed = opponentCandidates(ctx, 'Dragonite').length;
  assert.equal(v.total, listed);
  assert.equal(v.candidates.length, listed);
  assert.equal(new Set(v.fitting.map((c) => `${c.spread} @ ${c.item}`)).size, v.fitting.length);
  assert.ok(Math.abs(v.fitting.reduce((n, c) => n + c.share, 0) - 1) < 1e-9);
});

// ---------- move order ----------

test('a status move that came after a move of plain priority rules out Prankster', () => {
  // The owner's case of 2026-12-26: "Whimsicott's Tailwind do not have priority".
  const log = [match(), turn(1, 'Dragapult', 'Whimsicott'), mine('Dragapult', 'Shadow Ball'), theirs('Whimsicott', 'Tailwind', { targets: [] })];
  const v = verdict(log, 'Whimsicott');
  assert.deepEqual(out(v), ['Prankster']);
  assert.ok(v.fitting.length > 0);
  assert.match(text(log), /Ruled out: Prankster\./);
});

test('the order of priorities needs none of your stat points: it counts where your own set is only assumed', () => {
  // The match itself, live 2026-12-23: his team was known by its items only.
  const log = [match({ yourTeam: 'Dragapult @ Leftovers\n\nPolitoed @ Sitrus Berry' }), turn(1, 'Dragapult', 'Whimsicott'), mine('Dragapult', 'Shadow Ball'), theirs('Whimsicott', 'Tailwind', { targets: [] })];
  const review = reviewLog(ctx, log, {});
  const v = review.verdicts.find((x) => x.species === 'Whimsicott');
  assert.deepEqual(out(v), ['Prankster']);
  assert.match(formatReview(review), /Whimsicott's Tailwind came after your Dragapult's Shadow Ball, so its ability is not Prankster/);
  // The Speed the same order asks for still waits for your set.
  assert.ok(v.checks.some((c) => c.kind === 'speed' && c.assumed));
});

test('a status move that came before a faster Pokémon\'s move says nothing against Prankster, and rules out the others', () => {
  const log = [match(), turn(1, 'Dragapult', 'Whimsicott'), theirs('Whimsicott', 'Tailwind', { targets: [] }), mine('Dragapult', 'Shadow Ball')];
  const v = verdict(log, 'Whimsicott');
  // Dragapult outruns every Whimsicott that holds no Choice Scarf, and that one cannot use Tailwind and then stay in.
  assert.equal(chances(v).Prankster > 0.9, true);
  assert.ok(v.fitting.every((c) => c.abilities.every((a) => a.name === 'Prankster' || c.item === 'Choice Scarf')));
});

test('a status move before a priority move proves Prankster; an attack before it does not come from the ability', () => {
  const before = [match(), turn(1, 'Kingambit', 'Whimsicott'), theirs('Whimsicott', 'Tailwind', { targets: [] }), mine('Kingambit', 'Sucker Punch')];
  assert.deepEqual(out(verdict(before, 'Whimsicott')), ['Chlorophyll', 'Infiltrator']);
  // Moonblast is no status move: Prankster does nothing for it, so no ability explains it and none is ruled out.
  const attack = [match(), turn(1, 'Kingambit', 'Whimsicott'), mine('Kingambit', 'Sucker Punch'), theirs('Whimsicott', 'Moonblast')];
  assert.equal(verdict(attack, 'Whimsicott'), undefined);
});

test('the order says nothing of Prankster where the log leaves a doubt', () => {
  const after = (...between) => [match(), turn(1, 'Dragapult', 'Whimsicott', { partner: 'Politoed', oppPartner: 'Dragonite' }), ...between, mine('Dragapult', 'Shadow Ball'), theirs('Whimsicott', 'Tailwind', { targets: [] })];
  const silent = (log) => { const v = verdict(log, 'Whimsicott'); return !v || out(v).length === 0; };
  assert.ok(!silent(after()), 'the plain case does rule it out');
  // Its ability may have been swapped or put out.
  assert.ok(silent(after(event({ type: 'move', side: 'opp', slot: 'right', species: 'Dragonite', move: 'Skill Swap', targets: ['opp.left'] }))));
  assert.ok(silent(after(event({ type: 'move', side: 'you', slot: 'right', species: 'Politoed', move: 'Gastro Acid', targets: ['opp.left'] }))));
  // After You and Quash move a Pokémon out of its turn.
  assert.ok(silent(after(event({ type: 'move', side: 'you', slot: 'right', species: 'Politoed', move: 'Quash', targets: ['opp.left'] }))));
  // The move's name was not read for sure, and no line after it confirms it.
  const unsure = [match(), turn(1, 'Dragapult', 'Whimsicott'), mine('Dragapult', 'Shadow Ball'), theirs('Whimsicott', 'Tailwind', { targets: [], conf: 'unsure' })];
  assert.ok(silent(unsure));
  // The Tailwind that then blew is that line.
  const confirmed = [...unsure, event({ type: 'field', what: 'tailwind', side: 'opp', on: true, by: { side: 'opp', species: 'Whimsicott', move: 'Tailwind' } })];
  assert.deepEqual(out(verdict(confirmed, 'Whimsicott')), ['Prankster']);
});

test('Gale Wings: a Flying move at full HP ahead of a faster Pokémon needs it; below full HP it is plain Speed', () => {
  // No listed Talonflame outruns this Dragapult.
  const log = (pct, move = 'Brave Bird') => [match(), turn(1, 'Dragapult', mon('Talonflame', pct)), theirs('Talonflame', move), mine('Dragapult', 'Shadow Ball')];
  const full = verdict(log(100), 'Talonflame');
  // No listed Flame Body set is that fast; a Choice Scarf nobody lists would be, so that is a chance of 0 and no proof.
  assert.equal(chances(full)['Flame Body'], 0);
  assert.deepEqual(out(full), []);
  assert.equal(full.fitting.length, full.total);
  assert.equal(full.checks[0].state, 'used');
  // Below full HP the ability does nothing: no set explains the order, and the ability is not what is ruled out.
  const below = verdict(log(60), 'Talonflame');
  assert.equal(below.checks[0].state, 'aside');
  assert.deepEqual(out(below), []);
  // A move that is not Flying gets nothing from it either.
  assert.equal(verdict(log(100, 'Flare Blitz'), 'Talonflame').checks[0].state, 'aside');
  // With its HP unread nothing says whether the ability was working.
  assert.equal(verdict(log(null), 'Talonflame'), undefined);
});

// ---------- something happened that the ability forbids ----------

test('Intimidate lowered its Attack: not Inner Focus, nor any other ability that stops it', () => {
  const lead = [match(), turn(1, 'Incineroar', 'Dragonite')];
  const log = [...lead, drop('Dragonite', { atk: -1 }), mine('Incineroar', 'Fake Out'), theirs('Dragonite', 'Extreme Speed')];
  const v = verdict(log, 'Dragonite');
  assert.deepEqual(out(v), ['Inner Focus']);
  assert.equal(chances(v).Multiscale, 1);
  assert.match(text(log), /Dragonite's Attack fell to Intimidate, so its ability is not Inner Focus/);
  // A drop after a move was made is not known to be Intimidate's.
  const later = [...lead, mine('Incineroar', 'Fake Out'), drop('Dragonite', { atk: -1 }), theirs('Dragonite', 'Extreme Speed')];
  assert.equal(verdict(later, 'Dragonite'), undefined);
  // Nobody on your side can have Intimidate.
  const none = [match(), turn(1, 'Politoed', 'Dragonite'), drop('Dragonite', { atk: -1 }), mine('Politoed', 'Protect'), theirs('Dragonite', 'Extreme Speed')];
  assert.deepEqual(out(verdict(none, 'Dragonite')), []);
});

test("your move lowered its stat: not Clear Body; its own move's drop, or another stat's, says nothing", () => {
  const icy = [match(), turn(1, 'Politoed', 'Dragapult'), mine('Politoed', 'Icy Wind'), hurt('Dragapult', 100, 80, { conf: 'unsure' }), drop('Dragapult', { spe: -1 })];
  assert.deepEqual(out(verdict(icy, 'Dragapult')), ['Clear Body']);
  assert.match(text(icy), /Dragapult's Speed fell to Icy Wind, so its ability is not Clear Body/);
  const own = [match(), turn(1, 'Politoed', 'Dragapult'), mine('Politoed', 'Protect'), theirs('Dragapult', 'Draco Meteor'), drop('Dragapult', { spa: -2 })];
  assert.deepEqual(out(verdict(own, 'Dragapult')), []);
  const other = [match(), turn(1, 'Politoed', 'Dragapult'), mine('Politoed', 'Icy Wind'), drop('Dragapult', { atk: -1 }), theirs('Dragapult', 'Protect')];
  assert.deepEqual(out(verdict(other, 'Dragapult')), []);
  // Mold Breaker goes through Clear Body.
  const broken = [match(), turn(1, 'Tinkaton', 'Dragapult'), mine('Tinkaton', 'Icy Wind'), drop('Dragapult', { spe: -1 }), theirs('Dragapult', 'Protect')];
  assert.deepEqual(out(verdict(broken, 'Dragapult')), []);
});

test('a status the choose screen shows rules out the ability that keeps it off', () => {
  // Dondozo is on the first screen without the status: it has to be seen coming.
  const log = (status) => [match(), turn(1, 'Politoed', 'Dragonite', { oppPartner: 'Dondozo' }), mine('Politoed', 'Protect'), theirs('Dondozo', 'Protect', { slot: 'right' }),
    turn(2, 'Politoed', 'Dragonite', { oppPartner: mon('Dondozo', 100, status ? { status } : {}) }), mine('Politoed', 'Protect'), theirs('Dondozo', 'Protect', { slot: 'right' })];
  assert.deepEqual(out(verdict(log('brn'), 'Dondozo')), ['Water Veil']);
  assert.match(text(log('brn')), /Dondozo is burned, so its ability is not Water Veil/);
  assert.deepEqual(out(verdict(log('par'), 'Dondozo')), []);
  assert.deepEqual(out(verdict(log(null), 'Dondozo')), []);
});

test('a status that is not new, or that came past the ability, says nothing of it', () => {
  const idle = [mine('Politoed', 'Protect'), theirs('Dondozo', 'Protect', { slot: 'right' })];
  const screen = (n, status, you = 'Politoed') => turn(n, you, 'Dragonite', { oppPartner: mon('Dondozo', 100, status ? { status } : {}) });
  const named = (log) => out(verdict(log, 'Dondozo'));
  assert.deepEqual(named([match(), screen(1), ...idle, screen(2, 'brn'), ...idle]), ['Water Veil']);
  // Its ability was switched off when the burn came: Gastro Acid in that turn, and the burn stays after a switch.
  const acid = [match(), screen(1), mine('Politoed', 'Gastro Acid', { targets: ['opp.right'] }), screen(2, 'brn'), ...idle,
    event({ type: 'switch', side: 'opp', slot: 'right', out: 'Dondozo', in: 'Pelipper' }), turn(3, 'Politoed', 'Dragonite', { oppPartner: 'Pelipper' }), mine('Politoed', 'Protect'),
    event({ type: 'switch', side: 'opp', slot: 'right', out: 'Pelipper', in: 'Dondozo' }), screen(4, 'brn'), ...idle];
  assert.deepEqual(named(acid), []);
  // Your Mold Breaker Pokémon was on the field that turn: its Will-O-Wisp goes through Water Veil.
  assert.deepEqual(named([match(), screen(1, null, 'Tinkaton'), mine('Tinkaton', 'Will-O-Wisp', { targets: ['opp.right'] }), screen(2, 'brn', 'Tinkaton'), ...idle]), []);
  // The same where it was knocked out in that turn and another of yours stands there on the next screen.
  assert.deepEqual(named([match(), screen(1, null, 'Tinkaton'), mine('Tinkaton', 'Will-O-Wisp', { targets: ['opp.right'] }), event({ type: 'faint', side: 'you', slot: 'left', species: 'Tinkaton' }), screen(2, 'brn'), ...idle]), []);
  // It left the field in the turn the burn may have come, or a turn is missing from the log: what happened is not known.
  const away = [match(), screen(1), event({ type: 'switch', side: 'opp', slot: 'right', out: 'Dondozo', in: 'Pelipper' }), turn(2, 'Politoed', 'Dragonite', { oppPartner: 'Pelipper' }), mine('Politoed', 'Protect'),
    event({ type: 'switch', side: 'opp', slot: 'right', out: 'Pelipper', in: 'Dondozo' }), screen(3, 'brn'), ...idle];
  assert.deepEqual(named(away), []);
  assert.deepEqual(named([match(), screen(1), ...idle, screen(3, 'brn'), ...idle]), []);
  assert.deepEqual(named([match(), screen(4, 'brn'), ...idle]), []);
});

test('a critical hit it took rules out Battle Armor, but only where the hit is that move\'s', () => {
  const armor = withAbility('Falinks', 'Defiant');
  const own = sideState(ctx, null, { set: SETS.Dragapult });
  const r = calculateDamage({ attacker: own.pokemon, defender: armor.pokemon, move: ctx.moveLookup.get('shadowball'), attackerState: own, defenderState: { ...armor, currentHpFraction: 1 }, field: createField({ format: 'doubles' }), critical: true, moveOptions: { singleTarget: true } });
  const to = Math.round((r.defenderHp - r.rolls[8]) / r.defenderHp * 100);
  const log = (left, more) => [match(), turn(1, 'Dragapult', 'Falinks'), mine('Dragapult', 'Shadow Ball'), hurt('Falinks', 100, left, more)];
  assert.deepEqual(out(verdict(log(to, { crit: true }), 'Falinks')), ['Battle Armor']);
  const rule = (v) => v.checks.some((c) => c.kind === 'ability');
  assert.ok(rule(verdict(log(to, { crit: true }), 'Falinks')));
  assert.ok(!rule(verdict(log(to, { crit: true, conf: 'unsure' }), 'Falinks')), 'an unsure reading is no proof');
  // A hit no set explains as this move's may be another move's, whose line was missed.
  assert.ok(!rule(verdict(log(99, { crit: true }), 'Falinks')));
  assert.deepEqual(out(verdict(log(99, { crit: true }), 'Falinks')), []);
});

test('your priority move hit it: neither it nor its partner has Armor Tail or Queenly Majesty', () => {
  const tsareena = opponentCandidates(ctx, 'Tsareena', { ability: 'Leaf Guard' })[0].state;
  const to = shownAfter('Kingambit', 'Sucker Punch', tsareena);
  const hit = [match(), turn(1, 'Kingambit', 'Tsareena', { oppPartner: 'Farigiraf' }), mine('Kingambit', 'Sucker Punch'), hurt('Tsareena', 100, to), theirs('Farigiraf', 'Protect', { slot: 'right' })];
  assert.deepEqual(out(verdict(hit, 'Tsareena')), ['Queenly Majesty']);
  assert.deepEqual(out(verdict(hit, 'Farigiraf')), ['Armor Tail']);
  // A move of plain priority goes through both.
  const plain = shownAfter('Kingambit', 'Iron Head', tsareena);
  const slow = [match(), turn(1, 'Kingambit', 'Tsareena', { oppPartner: 'Farigiraf' }), mine('Kingambit', 'Iron Head'), hurt('Tsareena', 100, plain), theirs('Farigiraf', 'Protect', { slot: 'right' })];
  assert.deepEqual(out(verdict(slow, 'Tsareena')), []);
});

test('what is ruled out stays out of the search over every legal spread, and an ability rule is never weighed', () => {
  // A second reading that only the ruled-out ability explains does not bring it back.
  const halved = shownAfter('Politoed', 'Ice Beam', withAbility('Dragonite', 'Multiscale'));
  const log = [match(), turn(1, 'Incineroar', 'Dragonite', { partner: 'Politoed' }), drop('Dragonite', { atk: -1 }),
    event({ type: 'move', side: 'you', slot: 'right', species: 'Politoed', move: 'Ice Beam', targets: ['opp.left'] }), hurt('Dragonite', 100, halved)];
  const v = verdict(log, 'Dragonite');
  assert.deepEqual(out(v), ['Inner Focus']);
  assert.ok(v.fitting.length > 0);
});

test('an ability that was shown stands: what speaks against it is taken as misread and not counted', () => {
  const log = [match(), turn(1, 'Incineroar', 'Dragonite'), event({ type: 'reveal', side: 'opp', species: 'Dragonite', ability: 'Inner Focus' }), drop('Dragonite', { atk: -1 }), mine('Incineroar', 'Fake Out'), theirs('Dragonite', 'Protect')];
  const review = reviewLog(ctx, log, { teamPaste: TEAM });
  assert.ok(!review.verdicts.some((v) => v.species === 'Dragonite' && v.checks.some((c) => c.kind === 'ability')));
  assert.match(formatReview(review), /Dragonite's Attack fell to Intimidate.*but it was shown to have Inner Focus.*not counted/);
});

test('with a Zoroark on their team no ability is ruled out by what a Pokémon was seen doing', () => {
  const lines = [turn(1, 'Incineroar', 'Dragonite'), drop('Dragonite', { atk: -1 }), mine('Incineroar', 'Fake Out'), theirs('Dragonite', 'Protect')];
  assert.deepEqual(out(verdict([match(), ...lines], 'Dragonite')), ['Inner Focus']);
  const v = verdict([match({ oppPreview: ['Dragonite', 'Zoroark-Hisui', 'Whimsicott'] }), ...lines], 'Dragonite');
  assert.ok(!v || out(v).length === 0);
});

test('the page shows what it showed before: sets are spread and item, and an ability rule is no reading on a card', () => {
  const log = [match(), turn(1, 'Incineroar', 'Dragonite'), drop('Dragonite', { atk: -1 }), mine('Incineroar', 'Fake Out'), theirs('Dragonite', 'Extreme Speed')];
  const review = reviewLog(ctx, log, { teamPaste: TEAM });
  const card = reviewView(ctx, review, log).cards.find((c) => c.species === 'Dragonite');
  assert.equal(card.total, opponentCandidates(ctx, 'Dragonite').length);
  assert.equal(card.fits, card.total);
  assert.deepEqual(card.readings, []);
  assert.equal(card.state, 'open');
});

test("your move's priority is not taken from an ability your set is only assumed to have", () => {
  // A Talonflame known by its item alone is assumed to have Gale Wings; with Flame Body its Brave Bird has no priority.
  const farigiraf = opponentCandidates(ctx, 'Farigiraf', { ability: 'Cud Chew' })[0].state;
  const own = opponentCandidates(ctx, 'Talonflame', { item: 'Sharp Beak' })[0].state;
  const r = calculateDamage({ attacker: own.pokemon, defender: farigiraf.pokemon, move: ctx.moveLookup.get('bravebird'), attackerState: { ...own, currentHpFraction: 1 }, defenderState: { ...farigiraf, currentHpFraction: 1 }, field: createField({ format: 'doubles' }), critical: false, moveOptions: { singleTarget: true } });
  const to = Math.max(0, Math.round((r.defenderHp - r.rolls[8]) / r.defenderHp * 100));
  const log = [match({ yourTeam: 'Talonflame @ Sharp Beak' }), turn(1, 'Talonflame', 'Farigiraf'), mine('Talonflame', 'Brave Bird'), hurt('Farigiraf', 100, to)];
  const v = reviewLog(ctx, log, {}).verdicts.find((x) => x.species === 'Farigiraf');
  assert.deepEqual(out(v), []);
  assert.ok(!v.checks.some((c) => c.kind === 'ability'));
});

test('a set left without an ability is not counted as explaining a reading, on the page or in the notes', () => {
  // Inner Focus is ruled out, and the hit is one only Inner Focus sets explain: no listed set fits, and the reading says so.
  const plain = shownAfter('Politoed', 'Ice Beam', withAbility('Dragonite', 'Inner Focus'));
  const log = [match(), turn(1, 'Incineroar', 'Dragonite', { partner: 'Politoed' }), drop('Dragonite', { atk: -1 }),
    event({ type: 'move', side: 'you', slot: 'right', species: 'Politoed', move: 'Ice Beam', targets: ['opp.left'] }), hurt('Dragonite', 100, plain)];
  const review = reviewLog(ctx, log, { teamPaste: TEAM });
  const v = review.verdicts.find((x) => x.species === 'Dragonite');
  const hit = v.checks.find((c) => c.kind === 'defense');
  // Each set that does not fit misses a reading or is left without an ability.
  const fitting = new Set(v.fitting.map((c) => c.id));
  for (const [k, c] of v.candidates.entries()) if (!fitting.has(c.id)) assert.ok(v.checks.some((check) => check.fits.find((f) => f.id === c.id).ok === false), `${c.id} (${k})`);
  const multiscale = shownAfter('Politoed', 'Ice Beam', withAbility('Dragonite', 'Multiscale'));
  assert.ok(Math.abs(multiscale - plain) > 5);
  assert.ok(hit.fits.filter((f) => f.ok).length <= v.fitting.length);
  assert.doesNotMatch([...review.turnNotes.values()].flat().find((n) => /Ice Beam did/.test(n)), /the most used set \([^)]*\) fits/);
});

test('a Pokémon tested as two forms: while both forms fit, no ability of either is ruled out', () => {
  const log = [match(), turn(1, 'Dragapult', 'Arcanine'), mine('Dragapult', 'Protect'), theirs('Arcanine', 'Protect')];
  const v = verdict(log, 'Arcanine');
  assert.ok(new Set(v.fitting.map((c) => c.form)).size > 1);
  assert.deepEqual(out(v), []);
  // Its Protect rules out the sets with an Assault Vest, which the review also says; the line on abilities names none.
  const abilities = text(log).split('\n').filter((l) => l.startsWith('Ability, '));
  assert.equal(abilities.length, 1);
  assert.doesNotMatch(abilities[0], /Ruled out/);
});

test('Gale Wings of your own: with your HP unread your Flying move is not known to have had priority', () => {
  const own = 'Talonflame @ Sharp Beak\nAbility: Gale Wings\nSPs: 2 HP / 32 Atk / 32 Spe\nJolly Nature\n- Brave Bird\n';
  const target = opponentCandidates(ctx, 'Farigiraf', { ability: 'Cud Chew' })[0].state;
  const me = sideState(ctx, null, { set: own });
  const r = calculateDamage({ attacker: me.pokemon, defender: target.pokemon, move: ctx.moveLookup.get('bravebird'), attackerState: { ...me, currentHpFraction: 0.5 }, defenderState: { ...target, currentHpFraction: 1 }, field: createField({ format: 'doubles' }), critical: false, moveOptions: { singleTarget: true } });
  const to = Math.max(0, Math.round((r.defenderHp - r.rolls[8]) / r.defenderHp * 100));
  const log = (left) => [match(), turn(1, 'Talonflame', 'Farigiraf'), theirs('Farigiraf', 'Psychic'), event({ type: 'hp', side: 'you', slot: 'left', species: 'Talonflame', from: 200, to: left, unit: 'hp', cause: 'move' }), mine('Talonflame', 'Brave Bird'), hurt('Farigiraf', 100, to)];
  const rules = (l) => reviewLog(ctx, l, { teamPaste: own }).verdicts.find((v) => v.species === 'Farigiraf')?.checks.filter((c) => c.kind === 'ability').length ?? 0;
  assert.equal(rules(log(null)), 0, 'HP unread');
  assert.equal(rules(log(100)), 0, 'below full HP');
  // At full HP it is a priority move, and it hit.
  const full = [match(), turn(1, 'Talonflame', 'Farigiraf'), mine('Talonflame', 'Brave Bird'), hurt('Farigiraf', 100, to)];
  assert.equal(rules(full), 1);
});

test('Intimidate works as its Pokémon comes in: a drop at the start of a later turn is not known to be its', () => {
  const log = [match(), turn(1, 'Incineroar', 'Dragonite'), mine('Incineroar', 'Protect'), theirs('Dragonite', 'Protect'), turn(2, 'Incineroar', 'Dragonite'), drop('Dragonite', { atk: -1 }), mine('Incineroar', 'Protect'), theirs('Dragonite', 'Protect')];
  assert.deepEqual(out(verdict(log, 'Dragonite')), []);
});
