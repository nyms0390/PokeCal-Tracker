// What happened before a hit, as the review hands it to PokéCal's engine (review-history.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BATTLE_EFFECTS } from 'pokecal/src/ui/battle-effects.js';
import { MOVE_EFFECTS } from 'pokecal/src/engine/move-effects.js';
import { AFTER_A_FAILURE, CONDITION_LEFT_OUT, FOLLOWED, FROM_THE_STATE, LEFT_OUT, followsCondition } from '../review-history.mjs';
import { loadContext, reviewLog } from '../review.mjs';

const ctx = loadContext();
const event = (e) => ({ conf: 'sure', ...e });

test('every battle effect PokéCal knows is followed by the review, or left out with a reason', () => {
  const unknown = BATTLE_EFFECTS.map((e) => e.id).filter((id) => !FOLLOWED.has(id) && !LEFT_OUT[id]);
  assert.deepEqual(unknown, []);
  assert.deepEqual(Object.keys(LEFT_OUT).filter((id) => FOLLOWED.has(id)), []);
});

test('every move whose power goes by what happened is followed, read from the state, or left out with a reason', () => {
  const conditional = Object.entries(MOVE_EFFECTS).filter(([, effect]) => effect.condition).map(([id]) => id);
  assert.ok(conditional.length > 10);
  const unknown = conditional.filter((id) => !followsCondition(id) && !FROM_THE_STATE.has(id) && !AFTER_A_FAILURE.has(id) && !CONDITION_LEFT_OUT[id]);
  assert.deepEqual(unknown, []);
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
  // How many listed sets the knock-out goes with: most with the Charge, none without.
  const explained = (log, ability = 'Electromorphosis') => reviewLog(ctx, log, { teamPaste: BELLIBOLT(ability) }).verdicts.find((v) => v.species === 'Kingambit').checks.at(-1).fits.filter((f) => f.ok).length;
  assert.ok(explained(chargeLog()) > 30);
  assert.equal(explained(chargeLog(), 'Static'), 0);
  assert.equal(explained(chargeLog({ hit: false })), 0);
  assert.equal(explained(chargeLog({ to: 58 })), 0); // the attack missed: the log has it with no HP lost
  assert.equal(explained(chargeLog({ before: ['Eerie Impulse'] })), 0); // an Electric move used it up
  assert.equal(explained(chargeLog({ leaves: true })), 0);
  assert.ok(explained(chargeLog({ hit: false, before: ['Charge'] }), 'Static') > 30);
});

// Your Weavile hits Garchomp: the largest hit the review reckons for the most used listed set.
const WEAVILE = (move) => `Weavile @ Black Glasses\nAbility: Pressure\nSPs: 32 Atk / 32 Spe\nJolly Nature\n- ${move}\n\nPolitoed @ Sitrus Berry\nAbility: Drizzle\nSPs: 32 HP / 22 SpA\nModest Nature\n- Water Gun\n`;
function largest(move, before = [], lead = {}) {
  const log = [
    event({ type: 'match', players: { you: 'me', opp: 'them' }, yourTeam: '' }),
    event({ type: 'turn', n: 1, field: {}, active: { you: { left: { species: 'Politoed', hp: { cur: 197, max: 197 } }, right: { species: 'Weavile', hp: { cur: 145, max: 145 } } }, opp: { left: { species: 'Garchomp', hp: { pct: 100 } }, right: { species: 'Milotic', hp: { pct: 100 } } }, ...lead } }),
    ...before,
    event({ type: 'move', side: 'you', slot: 'right', species: 'Weavile', move, targets: ['opp.left'] }),
    // A hit so small that nothing explains it, so that the range given is the plain one, not a critical hit's.
    event({ type: 'hp', side: 'opp', slot: 'left', species: 'Garchomp', from: 100, to: 99, unit: 'pct', cause: 'move' }),
  ];
  const r = reviewLog(ctx, log, { teamPaste: WEAVILE(move) });
  const check = r.verdicts.find((v) => v.species === 'Garchomp')?.checks.findLast((c) => c.kind === 'defense' && c.said.move === move);
  return { high: check?.fits[0].range[1] ?? null, notes: [...r.turnNotes.values()].flat().join('\n') };
}
const waterGun = [
  event({ type: 'move', side: 'you', slot: 'left', species: 'Politoed', move: 'Water Gun', targets: ['opp.left'] }),
  event({ type: 'hp', side: 'opp', slot: 'left', species: 'Garchomp', from: 100, to: 95, unit: 'pct', cause: 'move' }),
];

test('Assurance is twice as strong on a target that was hurt earlier in the turn', () => {
  const [plain, after] = [largest('Assurance').high, largest('Assurance', waterGun).high];
  assert.ok(after > plain * 1.9 && after < plain * 2.1, `${plain} then ${after}`);
  // A move that goes by nothing of the sort is the same either way.
  assert.equal(largest('Night Slash', waterGun).high, largest('Night Slash').high);
});

test('Payback is twice as strong only on a target that has moved, whatever the Speeds are', () => {
  const moved = [event({ type: 'move', side: 'opp', slot: 'left', species: 'Garchomp', move: 'Protect', targets: [] })];
  const [before, after] = [largest('Payback').high, largest('Payback', moved).high];
  assert.ok(after > before * 1.9 && after < before * 2.1, `${before} then ${after}`);
  // Weavile is the faster one: the engine left to itself would take the target as not yet moved in both.
  assert.equal(largest('Night Slash', moved).high, largest('Night Slash').high);
});

test('a move whose power goes by whether the last one failed is not counted after an attack with no hit read', () => {
  const missed = [event({ type: 'move', side: 'you', slot: 'right', species: 'Weavile', move: 'Ice Punch', targets: ['opp.right'] })];
  const next = event({ type: 'turn', n: 2, field: {}, active: { you: { left: { species: 'Politoed', hp: { cur: 197, max: 197 } }, right: { species: 'Weavile', hp: { cur: 145, max: 145 } } }, opp: { left: { species: 'Garchomp', hp: { pct: 100 } }, right: { species: 'Milotic', hp: { pct: 100 } } } } });
  const open = largest('Stomping Tantrum', [...missed, next]);
  assert.equal(open.high, null);
  assert.match(open.notes, /Stomping Tantrum on Garchomp: not checked, its power goes by whether the move before it failed/);
  assert.ok(largest('Stomping Tantrum').high > 0);
});

test('Supreme Overlord counts the allies that had fainted when Kingambit came in', () => {
  const KINGAMBIT = 'Kingambit @ Black Glasses\nAbility: Supreme Overlord\nSPs: 32 HP / 32 Atk\nAdamant Nature\n- Sucker Punch\n';
  const high = (fallen) => {
    const log = [
      event({ type: 'match', players: { you: 'me', opp: 'them' }, yourTeam: '' }),
      event({ type: 'turn', n: 1, field: {}, active: { you: { left: { species: 'Politoed', hp: { cur: 197, max: 197 } }, right: { species: 'Weavile', hp: { cur: 145, max: 145 } } }, opp: { left: { species: 'Garchomp', hp: { pct: 100 } } } } }),
      ...['Politoed', 'Weavile'].slice(0, fallen).map((species, i) => event({ type: 'faint', side: 'you', slot: i ? 'right' : 'left', species })),
      event({ type: 'switch', side: 'you', slot: 'left', out: fallen ? null : 'Politoed', in: 'Kingambit' }),
      event({ type: 'turn', n: 2, field: {}, active: { you: { left: { species: 'Kingambit', hp: { cur: 207, max: 207 } } }, opp: { left: { species: 'Garchomp', hp: { pct: 100 } } } } }),
      event({ type: 'move', side: 'you', slot: 'left', species: 'Kingambit', move: 'Sucker Punch', targets: ['opp.left'] }),
      event({ type: 'hp', side: 'opp', slot: 'left', species: 'Garchomp', from: 100, to: 99, unit: 'pct', cause: 'move' }),
    ];
    return reviewLog(ctx, log, { teamPaste: KINGAMBIT }).verdicts.find((v) => v.species === 'Garchomp').checks.find((c) => c.kind === 'defense').fits[0].range[1];
  };
  const [none, two] = [high(0), high(2)];
  assert.ok(two > none * 1.15 && two < none * 1.25, `${none} then ${two}`);
});
