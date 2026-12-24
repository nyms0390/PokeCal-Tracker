// The battle tracker's review step: turn-log readings checked against listed opponent sets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatReview, loadContext, opponentCandidates, reviewLog, splitMatches } from '../review.mjs';

const ctx = loadContext();
const POLITOED = 'Politoed @ Sitrus Berry\nAbility: Drizzle\nSPs: 32 HP / 12 Def / 22 SpA\nModest Nature\n- Protect\n';
const event = (e) => ({ conf: 'sure', ...e });

function waterSpoutLog({ shellSmash }) {
  return [
    event({ type: 'match', players: { you: 'me', opp: 'them' }, yourTeam: 'Politoed @ Sitrus Berry' }),
    event({ type: 'turn', n: 2, field: { weather: 'rain' }, active: {
      you: { left: { species: 'Politoed', hp: { cur: 197, max: 197 } } },
      opp: { left: { species: 'Blastoise', hp: { pct: 100 } } },
    } }),
    ...(shellSmash ? [event({ type: 'stat', side: 'opp', slot: 'left', species: 'Blastoise', stages: { def: -1, spd: -1, atk: 2, spa: 2, spe: 2 } })] : []),
    event({ type: 'mega', side: 'opp', slot: 'left', species: 'Blastoise', form: 'Blastoise-Mega' }),
    event({ type: 'move', side: 'opp', slot: 'left', species: 'Blastoise-Mega', move: 'Water Spout', targets: ['you.left', 'you.right'] }),
    event({ type: 'hp', side: 'you', slot: 'left', species: 'Politoed', from: 197, to: 22, unit: 'hp', cause: 'move', effect: 'resisted' }),
  ];
}

test('opponent candidates cover every listed spread with the revealed item', () => {
  const candidates = opponentCandidates(ctx, 'Sneasler', { item: 'White Herb' });
  assert.ok(candidates.length >= 5);
  assert.ok(candidates.every((c) => c.item === 'White Herb'));
  assert.ok(Math.abs(candidates.reduce((a, c) => a + c.share, 0) - 1) < 1e-9);
});

test('stat stages carry over Mega Evolution, so a +2 Water Spout fits the listed sets', () => {
  const review = reviewLog(ctx, waterSpoutLog({ shellSmash: true }), { teamPaste: POLITOED });
  const blastoise = review.verdicts.find((v) => v.species === 'Blastoise');
  assert.ok(blastoise.fitting.length > 0);
  assert.equal(blastoise.checks[0].assumed, false);
});

test('without the boost the same hit fits no listed set', () => {
  const review = reviewLog(ctx, waterSpoutLog({ shellSmash: false }), { teamPaste: POLITOED });
  const blastoise = review.verdicts.find((v) => v.species === 'Blastoise');
  assert.equal(blastoise.fitting.length, 0);
  assert.match(formatReview(review), /No listed set fits every reading/);
});

test('readings that depend on an assumed set of yours are shown but not counted', () => {
  const review = reviewLog(ctx, waterSpoutLog({ shellSmash: false }));
  const blastoise = review.verdicts.find((v) => v.species === 'Blastoise');
  assert.equal(blastoise.checks[0].assumed, true);
  assert.equal(blastoise.fitting.length, blastoise.total);
  assert.match(formatReview(review), /Pass `--team`/);
});

test('move order checks Speed only between moves of the same known priority', () => {
  const log = [
    event({ type: 'match', yourTeam: 'Politoed @ Sitrus Berry' }),
    event({ type: 'turn', n: 1, field: {}, active: {
      you: { left: { species: 'Politoed', hp: { cur: 197, max: 197 } } },
      opp: { left: { species: 'Garchomp', hp: { pct: 100 } }, right: { species: 'Maushold', hp: { pct: 100 } } },
    } }),
    event({ type: 'move', side: 'opp', slot: 'right', species: 'Maushold', move: 'Follow Me', targets: [] }),
    event({ type: 'move', side: 'you', slot: 'left', species: 'Politoed', move: 'Ice Beam', targets: ['opp.left'] }),
    event({ type: 'move', side: 'opp', slot: 'left', species: 'Garchomp', move: 'Earthquake', targets: ['you.left', 'opp.right'] }),
  ];
  const review = reviewLog(ctx, log, { teamPaste: POLITOED });
  const garchomp = review.verdicts.find((v) => v.species === 'Garchomp');
  assert.equal(garchomp.checks.length, 1);
  assert.equal(garchomp.checks[0].kind, 'speed');
  // Politoed (no Speed SP) outsped Garchomp: only sets slower than it fit, and none are listed.
  assert.equal(garchomp.fitting.length, 0);
  assert.equal(review.verdicts.some((v) => v.species === 'Maushold'), false);
});

test('the live match with the real team narrows Kingambit to fast sets and rules out max-Attack Life Orb Garchomp', async () => {
  const { readFileSync } = await import('node:fs');
  const dir = new URL('../fixtures/live-1/', import.meta.url);
  const events = readFileSync(new URL('turn-log.jsonl', dir), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const review = reviewLog(ctx, events, { teamPaste: readFileSync(new URL('team.txt', dir), 'utf8') });
  assert.ok(review.own.every((o) => o.source === 'paste' && !o.note));
  const kingambit = review.verdicts.find((v) => v.species === 'Kingambit');
  assert.ok(kingambit.fitting.length > 0);
  assert.ok(kingambit.fitting.every((c) => c.state.sp.spe === 32));
  const garchomp = review.verdicts.find((v) => v.species === 'Garchomp');
  assert.equal(garchomp.fitting[0].item, 'Choice Scarf');
  assert.ok(garchomp.ruledOut.some((c) => c.item === 'Life Orb'));
});

test("a session log is reviewed one match at a time", () => {
  const events = [{ type: "match", game: 1 }, { type: "turn", n: 1 }, { type: "end" }, { type: "match", game: 2 }, { type: "turn", n: 1 }];
  assert.deepEqual(splitMatches(events).map((g) => g.length), [3, 2]);
});

test('live-2 with the real team: Trick Room flips the Speed checks, and an unread earlier hit skips the KO check', async () => {
  const { readFileSync } = await import('node:fs');
  const dir = new URL('../fixtures/live-2/', import.meta.url);
  const events = readFileSync(new URL('turn-log.jsonl', dir), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const teamPaste = readFileSync(new URL('team.txt', dir), 'utf8');
  const [first, second] = splitMatches(events).map((match) => reviewLog(ctx, match, { teamPaste }));
  // Match 1: Double-Edge (target not read) then Shadow Ball KO'd Malamar, so 191 is not Shadow Ball's damage.
  assert.equal(first.verdicts.length, 0);
  assert.ok([...first.turnNotes.values()].flat().some((n) => /not checked/.test(n)));
  // Match 2: under Trick Room Arcanine-Hisui moving after Grapploct (Speed 62) means it is faster.
  const arcanine = second.verdicts.find((v) => v.species === 'Arcanine-Hisui');
  assert.ok(arcanine.fitting.length > 0);
  assert.ok(arcanine.fitting.every((c) => c.state.nature === 'Jolly'));
});

// Garchomp's moves against a Politoed whose set is known, with what happened in between.
const chompTurn = (n, ...events) => [
  event({ type: 'turn', n, field: {}, active: {
    you: { left: { species: 'Politoed', hp: { cur: 197, max: 197 } } },
    opp: { left: { species: 'Garchomp', hp: { pct: 100 } } },
  } }),
  ...events,
];
const chompMove = (move, targets = ['you.left']) => event({ type: 'move', side: 'opp', slot: 'left', species: 'Garchomp', move, targets });
const itemsOf = (log) => new Set(reviewLog(ctx, [event({ type: 'match' }), ...log], { teamPaste: POLITOED }).verdicts.find((v) => v.species === 'Garchomp')?.fitting.map((c) => c.item) ?? []);
const listedItems = new Set(opponentCandidates(ctx, 'Garchomp').map((c) => c.item));

test('two different moves without leaving the field rule out the Choice items', () => {
  assert.ok(listedItems.has('Choice Scarf') && listedItems.has('Life Orb'));
  const log = [...chompTurn(1, chompMove('Earthquake')), ...chompTurn(2, chompMove('Dragon Claw')), ...chompTurn(3, chompMove('Earthquake'))];
  const { checks } = reviewLog(ctx, log, { teamPaste: POLITOED }).verdicts[0];
  assert.equal(checks.filter((c) => c.kind === 'item').length, 1); // said once
  const items = itemsOf(log);
  assert.ok(items.has('Life Orb'));
  assert.ok(![...items].some((i) => i.startsWith('Choice')));
});

test('a Choice item stays possible when the Pokémon left in between, repeats its move, or its item changed hands', () => {
  const out = [event({ type: 'switch', side: 'opp', slot: 'left', out: 'Garchomp', in: 'Maushold' }), event({ type: 'switch', side: 'opp', slot: 'left', out: 'Maushold', in: 'Garchomp' })];
  const trick = event({ type: 'move', side: 'you', slot: 'left', species: 'Politoed', move: 'Trick', targets: ['opp.left'] });
  const logs = [
    [...chompTurn(1, chompMove('Earthquake')), ...chompTurn(2, ...out, chompMove('Dragon Claw'))],
    [...chompTurn(1, chompMove('Earthquake')), ...chompTurn(2, chompMove('Earthquake'))],
    [...chompTurn(1, chompMove('Earthquake'), trick), ...chompTurn(2, chompMove('Dragon Claw'))],
  ];
  for (const log of logs) {
    const review = reviewLog(ctx, [event({ type: 'match' }), ...log], { teamPaste: POLITOED });
    assert.ok(!(review.verdicts.find((v) => v.species === 'Garchomp')?.checks ?? []).some((c) => c.kind === 'item'));
  }
});

test('a status move rules out the Assault Vest', () => {
  assert.ok(listedItems.has('Assault Vest'));
  const items = itemsOf(chompTurn(1, chompMove('Swords Dance', [])));
  assert.ok(items.has('Life Orb') && items.has('Choice Scarf'));
  assert.ok(!items.has('Assault Vest'));
});

// Politoed's move takes a Pokémon from 100% to `to`: the reading's fits per listed set.
const hitFrom100 = (species, move, to, { weather, first = [] } = {}) => reviewLog(ctx, [
  event({ type: 'match' }),
  event({ type: 'turn', n: 1, field: weather ? { weather } : {}, active: {
    you: { left: { species: 'Politoed', hp: { cur: 197, max: 197 } } }, opp: { left: { species, hp: { pct: 100 } } },
  } }),
  ...first,
  event({ type: 'move', side: 'you', slot: 'left', species: 'Politoed', move, targets: ['opp.left'] }),
  event({ type: 'hp', side: 'opp', slot: 'left', species, from: 100, to, unit: 'pct', cause: 'move' }),
], { teamPaste: POLITOED }).verdicts[0]?.fitting;
const itemSet = (fitting) => new Set(fitting.map((c) => c.item));

test('Focus Sash: a KO from full HP rules it out, and a hit that leaves 1% can be explained by it', () => {
  // A Hydro Pump in rain does far more than Arcanine-Hisui's HP.
  const items = (to) => itemSet(hitFrom100('Arcanine-Hisui', 'Hydro Pump', to, { weather: 'rain' }));
  assert.ok(items(0).size > 0 && !items(0).has('Focus Sash'));
  assert.deepEqual([...items(1)], ['Focus Sash']);
});

test('Focus Sash: the same holds where only a crit reaches the KO', () => {
  assert.ok(!itemSet(hitFrom100('Zoroark-Hisui', 'Surf', 0)).has('Focus Sash'));
  const left1 = hitFrom100('Arcanine-Hisui', 'Focus Blast', 1);
  assert.deepEqual([...itemSet(left1)], ['Focus Sash']);
  assert.ok(left1.every((c) => c.crits === 1));
});

test('a hit on a Pokémon whose item was Tricked away before it is not checked: what it holds now is not known', () => {
  const trick = event({ type: 'move', side: 'you', slot: 'left', species: 'Politoed', move: 'Trick', targets: ['opp.left'] });
  assert.equal(hitFrom100('Arcanine-Hisui', 'Hydro Pump', 0, { weather: 'rain', first: [trick] }), undefined);
});

// How many item readings Weavile's moves give: one list of moves a turn.
const weavilePicks = (turns, conf = 'sure') => {
  const log = turns.flatMap((moves, i) => [
    event({ type: 'turn', n: i + 1, field: {}, active: { you: { left: { species: 'Politoed', hp: { cur: 197, max: 197 } } }, opp: { left: { species: 'Weavile', hp: { pct: 100 } } } } }),
    ...moves.map((move) => event({ type: 'move', side: 'opp', slot: 'left', species: 'Weavile', move, targets: ['you.left'], conf })),
  ]);
  return (reviewLog(ctx, [event({ type: 'match' }), ...log], { teamPaste: POLITOED }).verdicts[0]?.checks ?? []).filter((c) => c.kind === 'item').map((c) => c.said.moves);
};

test("the opponent's own Knock Off leaves its item known, an unsure move says nothing", () => {
  assert.deepEqual(weavilePicks([['Knock Off'], ['Icicle Crash']]), [['Knock Off', 'Icicle Crash']]);
  assert.deepEqual(weavilePicks([['Knock Off'], ['Icicle Crash']], 'unsure'), []);
});

test('a move that Sleep Talk used was not picked, but Sleep Talk and the next turn\'s move were', () => {
  const choice = (turns) => weavilePicks(turns).filter((m) => m.length === 2);
  assert.deepEqual(choice([['Sleep Talk', 'Icicle Crash'], ['Sleep Talk', 'Knock Off']]), []);
  assert.deepEqual(choice([['Sleep Talk', 'Icicle Crash'], ['Knock Off']]), [['Sleep Talk', 'Knock Off']]);
});

test("Trick with no target read leaves the user's partner's item unknown too", () => {
  const turn = (n) => event({ type: 'turn', n, field: {}, active: { you: { left: { species: 'Politoed', hp: { cur: 197, max: 197 } } }, opp: { left: { species: 'Garchomp', hp: { pct: 100 } }, right: { species: 'Gothitelle', hp: { pct: 100 } } } } });
  const trick = event({ type: 'move', side: 'opp', slot: 'right', species: 'Gothitelle', move: 'Trick', targets: [] });
  const rules = (...between) => (reviewLog(ctx, [event({ type: 'match' }), turn(1), chompMove('Earthquake'), ...between, turn(2), chompMove('Dragon Claw')], { teamPaste: POLITOED })
    .verdicts.find((v) => v.species === 'Garchomp')?.checks ?? []).filter((c) => c.rule === 'choice').length;
  assert.equal(rules(), 1);
  assert.equal(rules(trick), 0);
});

test('a move the shown item does not allow is taken as misread, not as a set nobody has', () => {
  const sheet = event({ type: 'match', oppSheet: 'Garchomp @ Choice Band\nAbility: Rough Skin\nAdamant Nature\n- Earthquake' });
  const r = reviewLog(ctx, [sheet, ...chompTurn(1, chompMove('Earthquake')), ...chompTurn(2, chompMove('Dragon Claw'))], { teamPaste: POLITOED });
  assert.ok(!r.verdicts.some((v) => v.checks.some((c) => c.kind === 'item')));
  assert.match(formatReview(r), /likely misread/);
});

// The same reading for a target that may have Sturdy, or whose sheet says which ability it has.
const magnezone = (to, ability = null) => reviewLog(ctx, [
  event({ type: 'match', ...(ability ? { oppSheet: `Magnezone @ Leftovers\nAbility: ${ability}\n- Thunderbolt` } : {}) }),
  event({ type: 'turn', n: 1, field: { weather: 'sun' }, active: { you: { left: { species: 'Charizard', hp: { cur: 153, max: 153 } } }, opp: { left: { species: 'Magnezone', hp: { pct: 100 } } } } }),
  event({ type: 'move', side: 'you', slot: 'left', species: 'Charizard', move: 'Overheat', targets: ['opp.left'] }),
  event({ type: 'hp', side: 'opp', slot: 'left', species: 'Magnezone', from: 100, to, unit: 'pct', cause: 'move' }),
], { teamPaste: 'Charizard @ Life Orb\nAbility: Blaze\nSPs: 32 SpA\nModest Nature\n- Overheat\n' }).verdicts[0];

test('Sturdy counts against a KO only where the ability is known, and explains a hit that leaves 1%', () => {
  const ko = magnezone(0);
  assert.equal(ko.fitting.length, ko.total);
  assert.equal(ko.search.crit, false);
  assert.ok(magnezone(1).fitting.length > 0);
  assert.equal(magnezone(0, 'Sturdy').fitting.length, 0);
  assert.equal(magnezone(1, 'Magnet Pull').fitting.length, 0);
  assert.ok(magnezone(0, 'Magnet Pull').fitting.length > 0);
});

// Your Kingambit hits Alakazam from 100% to `to`.
const GAMBIT = 'Kingambit @ Black Glasses\nAbility: Defiant\nSPs: 32 Atk\nAdamant Nature\n- Knock Off\n';
const alakazam = (move, to, ...first) => reviewLog(ctx, [
  event({ type: 'match' }),
  event({ type: 'turn', n: 1, field: {}, active: { you: { left: { species: 'Kingambit', hp: { cur: 175, max: 175 } } }, opp: { left: { species: 'Alakazam', hp: { pct: 100 } } } } }),
  ...first,
  event({ type: 'move', side: 'you', slot: 'left', species: 'Kingambit', move, targets: ['opp.left'] }),
  event({ type: 'hp', side: 'opp', slot: 'left', species: 'Alakazam', from: 100, to, unit: 'pct', cause: 'move' }),
], { teamPaste: GAMBIT }).verdicts[0];

test('Knock Off meets the item it takes: a Focus Sash still holds against it', () => {
  assert.deepEqual([...itemSet(alakazam('Knock Off', 1).fitting)], ['Focus Sash']);
  const ko = itemSet(alakazam('Knock Off', 0).fitting);
  assert.ok(ko.size > 0 && !ko.has('Focus Sash'));
});

test('a hit that Endure left at 1% says nothing of the set', () => {
  const endure = event({ type: 'move', side: 'opp', slot: 'left', species: 'Alakazam', move: 'Endure', targets: [] });
  assert.ok(!(alakazam('Knock Off', 1, endure)?.checks ?? []).some((c) => c.kind === 'defense'));
});

test('before and after Mega Evolution it is one Pokémon: one verdict, one set with the stone', () => {
  const turn = (n, species) => event({ type: 'turn', n, field: {}, active: { you: { left: { species: 'Politoed', hp: { cur: 197, max: 197 } } }, opp: { left: { species, hp: { pct: 100 } } } } });
  const hit = (species, from, to) => [
    event({ type: 'move', side: 'you', slot: 'left', species: 'Politoed', move: 'Ice Beam', targets: ['opp.left'] }),
    event({ type: 'hp', side: 'opp', slot: 'left', species, from, to, unit: 'pct', cause: 'move' }),
  ];
  const before = [turn(1, 'Glimmora'), ...hit('Glimmora', 100, 74)];
  const after = [turn(2, 'Glimmora'), event({ type: 'mega', side: 'opp', slot: 'left', species: 'Glimmora', form: 'Glimmora-Mega' }), ...hit('Glimmora-Mega', 74, 55)];
  const verdicts = (log) => reviewLog(ctx, [event({ type: 'match' }), ...log], { teamPaste: POLITOED }).verdicts;
  const both = verdicts([...before, ...after]);
  assert.deepEqual(both.map((v) => [v.species, v.form, v.checks.length]), [['Glimmora', 'Glimmora-Mega', 2]]);
  assert.ok(both[0].candidates.every((c) => c.item === 'Glimmoranite'));
  // The hit before it is worked out with the base form: the same damage as for one that never Mega Evolves.
  const [alone] = verdicts(before);
  const ranges = (v) => new Map(v.candidates.map((c, i) => [c.spread, v.checks[0].fits[i].range, c.item]).filter(([, , item]) => item !== 'Assault Vest'));
  const [a, b] = [ranges(alone), ranges(both[0])];
  const shared = [...b.keys()].filter((k) => a.has(k));
  assert.ok(shared.length > 0);
  for (const k of shared) assert.deepEqual(b.get(k), a.get(k));
});

test('when only an unsure reading fits no listed set, it is set aside', () => {
  const v = reviewLog(ctx, [event({ type: 'match' }), ...chompTurn(1,
    event({ type: 'move', side: 'you', slot: 'left', species: 'Politoed', move: 'Water Gun', targets: ['opp.left'] }),
    event({ type: 'hp', side: 'opp', slot: 'left', species: 'Garchomp', from: 100, to: 20, unit: 'pct', cause: 'move', conf: 'unsure' }))], { teamPaste: POLITOED }).verdicts[0];
  assert.equal(v.setAside, true);
  assert.equal(v.fitting.length, v.total);
});

test('each reading names the line of the log it was made on', () => {
  const log = waterSpoutLog({ shellSmash: true });
  const [check] = reviewLog(ctx, log, { teamPaste: POLITOED }).verdicts[0].checks;
  assert.equal(log[check.at].type, 'hp');
});

test('your Pokémon with unread HP is not taken for one about to faint: Blaze does not count', () => {
  const at = { species: 'Charizard', hp: { cur: 155, max: 155 } };
  const log = (between) => [{ type: 'match', profile: 'player-zh', players: {}, yourTeam: '' }, { type: 'turn', n: 1, field: {}, active: { you: { left: at }, opp: { left: { species: 'Incineroar', hp: { pct: 100 } } } } }, ...between,
    { type: 'move', side: 'you', slot: 'left', species: 'Charizard', move: 'Flamethrower', targets: ['opp.left'], conf: 'sure' }, { type: 'hp', side: 'opp', slot: 'left', species: 'Incineroar', from: 100, to: 72, unit: 'pct', cause: 'move', conf: 'sure' }];
  const teamPaste = 'Charizard @ Charcoal\nAbility: Blaze\nLevel: 50\nSPs: 2 HP / 32 SpA / 32 Spe\nModest Nature';
  const fits = (between) => reviewLog(ctx, log(between), { teamPaste }).verdicts[0].checks.map((c) => c.fits.filter((f) => f.ok).length);
  const full = fits([]);
  assert.equal(full.length, 1);
  assert.deepEqual(fits([{ type: 'hp', side: 'you', slot: 'left', species: 'Charizard', from: null, to: null, unit: 'hp', cause: 'item', conf: 'sure' }]), full);
});

test("your own Quick Claw may have made it move first, so that says nothing of the opponent's Speed", () => {
  const log = [{ type: 'match', profile: 'player-zh', players: {}, yourTeam: '' }, { type: 'turn', n: 1, field: {}, active: { you: { left: { species: 'Torkoal', hp: { cur: 177, max: 177 } } }, opp: { left: { species: 'Sneasler', hp: { pct: 100 } } } } },
    { type: 'move', side: 'you', slot: 'left', species: 'Torkoal', move: 'Heat Wave', targets: ['opp.left'], conf: 'sure' }, { type: 'move', side: 'opp', slot: 'left', species: 'Sneasler', move: 'Dire Claw', targets: ['you.left'], conf: 'sure' }];
  const checks = (item) => reviewLog(ctx, log, { teamPaste: `Torkoal @ ${item}\nAbility: Drought\nLevel: 50\nSPs: 32 HP\nQuiet Nature` }).verdicts.flatMap((v) => v.checks.filter((c) => c.kind === 'speed')).length;
  assert.deepEqual([checks('Charcoal'), checks('Quick Claw')], [1, 0]);
});

// The owner's iPad match of 2026-12-24: Parabolic Charge took 90% from Kingambit after Bellibolt had been hit.
function chargeLog({ hit = true, to = 16, before = [], leaves = false } = {}) {
  const active = { you: { left: { species: 'Oranguru', hp: { cur: 88, max: 197 } }, right: { species: 'Bellibolt', hp: { cur: 58, max: 208 } } }, opp: { left: { species: 'Kingambit', hp: { pct: 90 } }, right: { species: 'Armarouge', hp: { pct: 64 } } } };
  return [
    event({ type: 'match', players: { you: 'me', opp: 'them' }, yourTeam: '' }),
    event({ type: 'turn', n: 1, field: {}, active }),
    ...(hit ? [
      event({ type: 'move', side: 'opp', slot: 'right', species: 'Armarouge', move: 'Heat Wave', targets: ['you.right'] }),
      event({ type: 'hp', side: 'you', slot: 'right', species: 'Bellibolt', from: 58, to, unit: 'hp', cause: 'move' }),
    ] : []),
    ...before.map((move) => event({ type: 'move', side: 'you', slot: 'right', species: 'Bellibolt', move, targets: [] })),
    ...(leaves ? [event({ type: 'switch', side: 'you', slot: 'right', out: 'Bellibolt', in: 'Metagross' }), event({ type: 'switch', side: 'you', slot: 'right', out: 'Metagross', in: 'Bellibolt' })] : []),
    event({ type: 'stat', side: 'you', slot: 'right', species: 'Bellibolt', stages: { spa: 2 } }),
    event({ type: 'move', side: 'you', slot: 'right', species: 'Bellibolt', move: 'Parabolic Charge', targets: ['opp.left', 'opp.right'] }),
    event({ type: 'hp', side: 'opp', slot: 'left', species: 'Kingambit', from: 90, to: 0, unit: 'pct', cause: 'move' }),
  ];
}
const BELLIBOLT = (ability) => `Bellibolt @ Weakness Policy\nAbility: ${ability}\nSPs: 24 HP / 27 SpA / 7 SpD / 8 Spe\nModest Nature\n- Parabolic Charge\n`;

test('Charge doubles the next Electric move of a Bellibolt that was hit, once, while it stays in', () => {
  const fitting = (log, ability = 'Electromorphosis') => reviewLog(ctx, log, { teamPaste: BELLIBOLT(ability) }).verdicts.find((v) => v.species === 'Kingambit').fitting.length;
  assert.ok(fitting(chargeLog()) > 0);
  assert.equal(fitting(chargeLog(), 'Static'), 0);
  assert.equal(fitting(chargeLog({ hit: false })), 0);
  assert.equal(fitting(chargeLog({ to: 58 })), 0); // the attack missed: the log has it with no HP lost
  assert.equal(fitting(chargeLog({ before: ['Eerie Impulse'] })), 0);
  assert.equal(fitting(chargeLog({ leaves: true })), 0);
  assert.ok(fitting(chargeLog({ hit: false, before: ['Charge'] }), 'Static') > 0);
});
