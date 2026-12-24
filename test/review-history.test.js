// What happened before a hit, as the review hands it to PokéCal's engine (review-history.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BATTLE_EFFECTS } from 'pokecal/src/ui/battle-effects.js';
import { MOVE_EFFECTS } from 'pokecal/src/engine/move-effects.js';
import { AFTER_A_FAILURE, CONDITION_LEFT_OUT, FOLLOWED, FROM_THE_STATE, LEFT_OUT, followsCondition } from '../review-history.mjs';
import * as historyModule from '../review-history.mjs';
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

// ---------- every effect that is followed, one by one ----------
// Politoed and Weavile against one Pokémon and a Milotic. `reckoned` gives the largest plain hit the review works out
// for the last use of a move: of yours on the opponent's most used listed set (in %), or of theirs on you (in HP).
const TEAM = (ability = 'Pressure') => `Weavile @ Black Glasses\nAbility: ${ability}\nSPs: 32 Atk / 32 Spe\nJolly Nature\n- Night Slash\n\nPolitoed @ Sitrus Berry\nAbility: Drizzle\nSPs: 32 HP / 22 SpA\nModest Nature\n- Water Gun\n`;
const field = (n, foe) => event({ type: 'turn', n, field: {}, active: { you: { left: { species: 'Politoed', hp: { cur: 197, max: 197 } }, right: { species: 'Weavile', hp: { cur: 145, max: 145 } } }, opp: { left: { species: foe, hp: { pct: 100 } }, right: { species: 'Milotic', hp: { pct: 100 } } } } });
const SLOT = { Politoed: 'left', Weavile: 'right' };
const yours = (species, move, target = 'opp.left') => event({ type: 'move', side: 'you', slot: SLOT[species], species, move, targets: target ? [target] : [] });
const foes = (species, move, target = 'you.left') => event({ type: 'move', side: 'opp', slot: 'left', species, move, targets: target ? [target] : [] });
// A hit so small that nothing explains it, so that the range given is the plain one, not a critical hit's.
const onFoe = (species, more = {}) => event({ type: 'hp', side: 'opp', slot: 'left', species, from: 100, to: 99, unit: 'pct', cause: 'move', ...more });
const onYou = (species, more = {}) => event({ type: 'hp', side: 'you', slot: SLOT[species], species, from: species === 'Politoed' ? 197 : 145, to: species === 'Politoed' ? 196 : 144, unit: 'hp', cause: 'move', ...more });
function reckoned(foe, events, { ability, kind = 'defense', move } = {}) {
  const v = reviewLog(ctx, [event({ type: 'match', players: { you: 'me', opp: 'them' }, yourTeam: '' }), field(1, foe), ...events], { teamPaste: TEAM(ability) }).verdicts.find((x) => x.species === foe);
  const check = v?.checks.findLast((c) => c.kind === kind && (!move || c.said.move === move));
  assert.ok(check, `no ${kind} reading of ${foe}`);
  return kind === 'speed' ? check.fits[0].speed : check.fits[0].range[1];
}

// id -> [what is compared, how many times larger the hit is with the effect than without, and without it again].
const EFFECTS = {
  charged: () => {
    const onMilotic = (before) => reviewLog(ctx, [event({ type: 'match', players: { you: 'me', opp: 'them' }, yourTeam: '' }), field(1, 'Garchomp'), ...before, yours('Politoed', 'Thunderbolt', 'opp.right'), event({ type: 'hp', side: 'opp', slot: 'right', species: 'Milotic', from: 100, to: 99, unit: 'pct', cause: 'move' })], { teamPaste: TEAM() }).verdicts.find((v) => v.species === 'Milotic').checks.at(-1).fits[0].range[1];
    return [onMilotic([yours('Politoed', 'Charge', null)]) / onMilotic([]), 2, onMilotic([yours('Politoed', 'Charge', null), yours('Politoed', 'Thunder Wave', 'opp.right')]) / onMilotic([])];
  },
  glaiveRush: () => {
    const after = (before) => reckoned('Baxcalibur', [...before, yours('Politoed', 'Water Gun'), onFoe('Baxcalibur')]);
    return [after([foes('Baxcalibur', 'Glaive Rush'), onYou('Politoed')]) / after([]), 2, after([yours('Politoed', 'Protect', null), foes('Baxcalibur', 'Glaive Rush'), field(2, 'Baxcalibur')]) / after([])]; // blocked
  },
  burnup: () => {
    const after = (before) => reckoned('Typhlosion', [...before, yours('Politoed', 'Water Gun'), onFoe('Typhlosion')]);
    return [after([foes('Typhlosion', 'Burn Up'), onYou('Politoed')]) / after([]), 0.5, after([yours('Politoed', 'Protect', null), foes('Typhlosion', 'Burn Up'), field(2, 'Typhlosion')]) / after([])];
  },
  doubleshock: () => {
    const after = (before) => reckoned('Raichu', [...before, yours('Politoed', 'Mud Shot'), onFoe('Raichu')]);
    return [after([foes('Raichu', 'Double Shock'), onYou('Politoed')]) / after([]), 0.5, after([yours('Politoed', 'Protect', null), foes('Raichu', 'Double Shock'), field(2, 'Raichu')]) / after([])];
  },
  roost: () => {
    const after = (before) => reckoned('Staraptor', [...before, yours('Politoed', 'Ice Beam'), onFoe('Staraptor')]);
    return [after([foes('Staraptor', 'Roost', null)]) / after([]), 0.5, after([foes('Staraptor', 'Roost', null), field(2, 'Staraptor')]) / after([])]; // the turn after
  },
  minimized: () => {
    const after = (before) => reckoned('Garchomp', [...before, yours('Politoed', 'Body Slam'), onFoe('Garchomp')]);
    return [after([foes('Garchomp', 'Minimize', null)]) / after([]), 2, after([foes('Garchomp', 'Protect', null)]) / after([])];
  },
  soak: () => {
    const after = (before) => reckoned('Garchomp', [...before, yours('Weavile', 'Ice Punch'), onFoe('Garchomp')]);
    // Ice on Dragon and Ground is four times as strong, on Water half. Behind Protect the Soak does nothing.
    return [after([yours('Politoed', 'Soak')]) / after([]), 1 / 8, after([foes('Garchomp', 'Protect', null), yours('Politoed', 'Soak')]) / after([])];
  },
  magicpowder: () => {
    const after = (before) => reckoned('Garchomp', [...before, yours('Weavile', 'Night Slash'), onFoe('Garchomp')]);
    return [after([yours('Politoed', 'Magic Powder')]) / after([]), 2, 1];
  },
  forestscurse: () => {
    const after = (before) => reckoned('Garchomp', [...before, yours('Weavile', 'Ice Punch'), onFoe('Garchomp')]);
    return [after([yours('Politoed', "Forest's Curse")]) / after([]), 2, 1];
  },
  trickortreat: () => {
    const after = (before) => reckoned('Garchomp', [...before, yours('Weavile', 'Night Slash'), onFoe('Garchomp')]);
    return [after([yours('Politoed', 'Trick-or-Treat')]) / after([]), 2, 1];
  },
  electrified: () => {
    // Its Earthquake becomes an Electric move for the turn: twice as strong on a Water type, and no longer its own type.
    const after = (before) => reckoned('Garchomp', [...before, foes('Garchomp', 'Earthquake'), onYou('Politoed')], { kind: 'attack' });
    return [after([yours('Politoed', 'Electrify')]) / after([]), 2 / 1.5, after([yours('Politoed', 'Electrify'), field(2, 'Garchomp')]) / after([])];
  },
  smackedDown: () => {
    const after = (before) => reckoned('Staraptor', [...before, yours('Politoed', 'Mud Shot'), onFoe('Staraptor')]);
    assert.equal(after([]), 0); // Ground does not reach a Flying type
    return [after([yours('Weavile', 'Smack Down'), onFoe('Staraptor')]) > 0 ? 1 : 0, 1, after([yours('Weavile', 'Smack Down')]) === 0 ? 1 : 0];
  },
  switchedIn: () => {
    const after = (before) => reckoned('Garchomp', [...before, yours('Weavile', 'Night Slash'), onFoe('Garchomp')], { ability: 'Stakeout' });
    const comes = event({ type: 'switch', side: 'opp', slot: 'left', out: 'Milotic', in: 'Garchomp' });
    return [after([comes]) / after([]), 2, after([comes, field(2, 'Garchomp')]) / after([])];
  },
  flashFireActive: () => {
    const after = (before) => reckoned('Garchomp', [...before, yours('Weavile', 'Fire Punch'), onFoe('Garchomp')], { ability: 'Flash Fire' });
    const absorbed = event({ type: 'hp', side: 'you', slot: 'right', species: 'Weavile', from: 145, to: 145, unit: 'hp', cause: 'move', effect: 'immune' });
    return [after([foes('Garchomp', 'Fire Fang', 'you.right'), absorbed]) / after([]), 1.5, after([foes('Garchomp', 'Fire Fang', 'you.right')]) / after([])];
  },
  typeChangeUsed: () => {
    // Protean: after Play Rough it is a Fairy type, which Ice hits plainly, not the Grass type Ice hits twice as hard.
    const shows = event({ type: 'reveal', side: 'opp', species: 'Meowscarada', ability: 'Protean' });
    const after = (before) => reckoned('Meowscarada', [shows, ...before, yours('Weavile', 'Ice Punch'), onFoe('Meowscarada')]);
    const leaves = [event({ type: 'switch', side: 'opp', slot: 'left', out: 'Meowscarada', in: 'Milotic' }), event({ type: 'switch', side: 'opp', slot: 'left', out: 'Milotic', in: 'Meowscarada' })];
    return [after([foes('Meowscarada', 'Play Rough')]) / after([]), 0.5, after([foes('Meowscarada', 'Play Rough'), ...leaves]) / after([])];
  },
  faintedAllyCount: null, // 'Supreme Overlord counts the allies that had fainted when Kingambit came in'
  itemConsumed: () => {
    // Unburden: with its item used up Sneasler is twice as fast.
    const shows = event({ type: 'reveal', side: 'opp', species: 'Sneasler', ability: 'Unburden' });
    const speed = (before) => reckoned('Sneasler', [shows, ...before, foes('Sneasler', 'Close Combat'), yours('Politoed', 'Water Gun')], { kind: 'speed' });
    return [speed([event({ type: 'reveal', side: 'opp', species: 'Sneasler', item: 'Psychic Seed' })]) / speed([]), 2, 1];
  },
};
const double = (move, before, plain = [], foe = 'Garchomp') => () => {
  const after = (events) => reckoned(foe, [...events, yours('Weavile', move), onFoe(foe)], { move });
  return [after(before) / after([]), 2, after(plain) / after([])];
};
// Kingambit, which no type of these moves leaves unhurt.
const minimize = [foes('Kingambit', 'Minimize', null)], protect = [foes('Kingambit', 'Protect', null)];
const CONDITIONAL = {
  assurance: null, // 'Assurance is twice as strong on a target that was hurt earlier in the turn'
  avalanche: double('Avalanche', [foes('Garchomp', 'Earthquake', 'you.right'), onYou('Weavile')], [foes('Garchomp', 'Earthquake', 'you.left'), onYou('Politoed')]),
  revenge: double('Revenge', [foes('Garchomp', 'Earthquake', 'you.right'), onYou('Weavile')], [foes('Garchomp', 'Earthquake', 'you.left'), onYou('Politoed')]),
  lashout: double('Lash Out', [event({ type: 'stat', side: 'you', slot: 'right', species: 'Weavile', stages: { def: -1 } })], [event({ type: 'stat', side: 'you', slot: 'right', species: 'Weavile', stages: { def: 1 } })]),
  round: double('Round', [yours('Politoed', 'Round', 'opp.right')], [yours('Politoed', 'Water Gun', 'opp.right')]),
  ...Object.fromEntries(['Body Slam', 'Dragon Rush', 'Flying Press', 'Supercell Slam', 'Heat Crash', 'Heavy Slam'].map((move) => [move.toLowerCase().replace(' ', ''), double(move, minimize, protect, 'Kingambit')])),
};

test('each followed effect changes the hit by what the game\'s rules say, and no longer once it has ended', () => {
  const { FOLLOWED: followed, FOLLOWED_CONDITIONS: conditions } = historyModule;
  assert.deepEqual([...followed].filter((id) => !(id in EFFECTS)), []);
  assert.deepEqual(conditions.filter((id) => !(id in CONDITIONAL)), []);
  for (const [id, compare] of Object.entries({ ...EFFECTS, ...CONDITIONAL })) {
    if (!compare) continue;
    const [withIt, expected, without] = compare();
    assert.ok(Math.abs(withIt / expected - 1) < 0.06, `${id}: ${withIt} times, expected ${expected}`);
    assert.ok(Math.abs(without - 1) < 0.06, `${id} when it does not hold: ${without} times`);
  }
});

test('what a move leaves on its user by hitting: a knock-out is a hit, and with no hit read the next one is left open', () => {
  const log = (between) => [event({ type: 'match', players: { you: 'me', opp: 'them' }, yourTeam: '' }), field(1, 'Baxcalibur'), foes('Baxcalibur', 'Glaive Rush'), ...between, yours('Weavile', 'Ice Punch'), onFoe('Baxcalibur')];
  const read = (between) => reviewLog(ctx, log(between), { teamPaste: TEAM() });
  const high = (between) => read(between).verdicts.find((v) => v.species === 'Baxcalibur').checks.find((c) => c.kind === 'defense')?.fits[0].range[1];
  const landed = high([onYou('Politoed')]);
  // Knocked out, with the HP before it not read.
  assert.equal(high([event({ type: 'hp', side: 'you', slot: 'left', species: 'Politoed', from: null, to: 0, unit: 'hp', cause: 'move' }), event({ type: 'faint', side: 'you', slot: 'left', species: 'Politoed' })]), landed);
  // Nothing read of it: it may have hit or missed, so Ice Punch proves nothing.
  assert.equal(high([]), undefined);
  assert.match([...read([]).turnNotes.values()].flat().join('\n'), /Ice Punch on Baxcalibur: not checked, no hit of a move it used before was read/);
});

test('a status move before it leaves Stomping Tantrum open as well: it may have failed', () => {
  const next = field(2, 'Garchomp');
  const log = (first) => [event({ type: 'match', players: { you: 'me', opp: 'them' }, yourTeam: '' }), field(1, 'Garchomp'), yours('Weavile', first, 'opp.right'), next, yours('Weavile', 'Stomping Tantrum', 'opp.right'), event({ type: 'hp', side: 'opp', slot: 'right', species: 'Milotic', from: 100, to: 99, unit: 'pct', cause: 'move' })];
  const notes = [...reviewLog(ctx, log('Taunt'), { teamPaste: TEAM() }).turnNotes.values()].flat().join('\n');
  assert.match(notes, /Stomping Tantrum on Milotic: not checked, its power goes by whether the move before it failed/);
});

test('a Pokémon that is back with no switch line read starts afresh: Supreme Overlord counts who fell while it was away', () => {
  const KINGAMBIT = 'Kingambit @ Black Glasses\nAbility: Supreme Overlord\nSPs: 32 HP / 32 Atk\nAdamant Nature\n- Sucker Punch\n\nPolitoed @ Sitrus Berry\nAbility: Drizzle\nSPs: 32 HP\nModest Nature\n- Water Gun\n\nWeavile @ Black Glasses\nAbility: Pressure\nSPs: 32 Atk\nJolly Nature\n- Night Slash\n';
  const you = (left, right) => ({ ...(left ? { left: { species: left, hp: { cur: 100, max: 100 } } } : {}), ...(right ? { right: { species: right, hp: { cur: 100, max: 100 } } } : {}) });
  const turn = (n, left, right) => event({ type: 'turn', n, field: {}, active: { you: you(left, right), opp: { left: { species: 'Garchomp', hp: { pct: 100 } } } } });
  const high = (back, fall = true) => {
    const log = [
      event({ type: 'match', players: { you: 'me', opp: 'them' }, yourTeam: '' }),
      turn(1, 'Kingambit', 'Weavile'),
      event({ type: 'switch', side: 'you', slot: 'left', out: 'Kingambit', in: 'Politoed' }),
      turn(2, 'Politoed', 'Weavile'),
      ...(fall ? [event({ type: 'faint', side: 'you', slot: 'right', species: 'Weavile' }), event({ type: 'faint', side: 'you', slot: 'left', species: 'Politoed' })] : []),
      ...back,
      turn(3, 'Kingambit'),
      event({ type: 'move', side: 'you', slot: 'left', species: 'Kingambit', move: 'Sucker Punch', targets: ['opp.left'] }),
      event({ type: 'hp', side: 'opp', slot: 'left', species: 'Garchomp', from: 100, to: 99, unit: 'pct', cause: 'move' }),
    ];
    return reviewLog(ctx, log, { teamPaste: KINGAMBIT }).verdicts.find((v) => v.species === 'Garchomp').checks.find((c) => c.kind === 'defense').fits[0].range[1];
  };
  const line = [event({ type: 'switch', side: 'you', slot: 'left', in: 'Kingambit' })];
  assert.equal(high([]), high(line));
  assert.ok(high(line) > high(line, false) * 1.15); // two fallen allies are in it
});

test('a Pokémon one lineup lacks keeps what it carries: Supreme Overlord is counted when it came in', () => {
  const KINGAMBIT = 'Kingambit @ Black Glasses\nAbility: Supreme Overlord\nSPs: 32 HP / 32 Atk\nAdamant Nature\n- Sucker Punch\n';
  const high = (lineup) => {
    const log = [
      event({ type: 'match', players: { you: 'me', opp: 'them' }, yourTeam: '' }),
      event({ type: 'turn', n: 1, field: {}, active: { you: { left: { species: 'Kingambit', hp: { cur: 207, max: 207 } }, right: { species: 'Weavile', hp: { cur: 145, max: 145 } } }, opp: { left: { species: 'Garchomp', hp: { pct: 100 } } } } }),
      event({ type: 'faint', side: 'you', slot: 'right', species: 'Weavile' }),
      event({ type: 'turn', n: 2, field: {}, active: { you: lineup ? { left: { species: 'Kingambit', hp: { cur: 207, max: 207 } } } : {}, opp: { left: { species: 'Garchomp', hp: { pct: 100 } } } } }),
      event({ type: 'turn', n: 3, field: {}, active: { you: { left: { species: 'Kingambit', hp: { cur: 207, max: 207 } } }, opp: { left: { species: 'Garchomp', hp: { pct: 100 } } } } }),
      event({ type: 'move', side: 'you', slot: 'left', species: 'Kingambit', move: 'Sucker Punch', targets: ['opp.left'] }),
      event({ type: 'hp', side: 'opp', slot: 'left', species: 'Garchomp', from: 100, to: 99, unit: 'pct', cause: 'move' }),
    ];
    return reviewLog(ctx, log, { teamPaste: KINGAMBIT }).verdicts.find((v) => v.species === 'Garchomp').checks.find((c) => c.kind === 'defense').fits[0].range[1];
  };
  assert.equal(high(false), high(true));
});
