// English message templates: the lines from the template audit of 2026-12-17 (workhub M-20261217-03)
// and the Las Vegas final (M-20261217-02) each match the intended kind, and a broadcast fixture with
// some of them added logs the expected events.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TEMPLATES, STAT_AMOUNTS } from '../templates-en.mjs';

const trackerDir = fileURLToPath(new URL('../', import.meta.url));
const kindOf = (s) => TEMPLATES.find((tp) => tp.re.test(s))?.kind ?? null;

const CASES = [
  // Las Vegas final (unmatched before)
  ['Venusaur fell asleep!', 'status'],
  ['Venusaur is fast asleep.', 'cant-move'],
  ['Venusaur woke up!', 'status-end'],
  ['Venusaur hung on using its Focus Sash!', 'item-endure'],
  ["The opposing side's Aurora Veil wore off!", 'screen-end'],
  ["Venusaur's Sp.Atk harshly fell!", 'stat'],
  ["Kingambit'sAttack rose sharply!", 'stat'],
  // status
  ['Venusaur is already asleep!', 'status'],
  ['Venusaur slept and became healthy!', 'status'],
  ["Venusaur's Chesto Berry woke it up!", 'status-end'],
  ['Venusaur grew drowsy!', 'volatile'],
  ['Venusaur was burned!', 'status'],
  ['Venusaur was burned by the Flame Orb!', 'status'],
  ['Venusaur was hurt by its burn!', 'status-damage'],
  ["Venusaur's burn was healed!", 'status-end'],
  ["Venusaur's Rawst Berry healed its burn!", 'status-end'],
  ['Venusaur is paralyzed, so it may be unable to move!', 'status'],
  ['Venusaur is paralyzed!', 'cant-move'],
  ["It can't move!", 'cant-move'],
  ['Venusaur was cured of paralysis!', 'status-end'],
  ['Venusaur was frozen solid!', 'status'],
  ['Venusaur is frozen solid!', 'cant-move'],
  ['Venusaur thawed out!', 'status-end'],
  ['Floette was hurt by its poisoning!', 'status-damage'],
  ['Venusaur was hurt by poison!', 'status-damage'],
  ['Venusaur was badly poisoned by the Toxic Orb!', 'status'],
  ['Venusaur was poisoned!', 'status'],
  ['Venusaur was cured of its poisoning!', 'status-end'],
  ['Venusaur became confused due to fatigue!', 'volatile'],
  ['Venusaur is confused!', 'confused'],
  ['It hurt itself in its confusion!', 'confusion-damage'],
  ['Venusaur snapped out of its confusion!', 'volatile-end'],
  ['Venusaur fell in love!', 'volatile'],
  ['Venusaur is immobilized by love!', 'cant-move'],
  ['Venusaur was wrapped by Kingambit!', 'volatile'],
  ['Venusaur is hurt by Wrap!', 'volatile-damage'],
  ['Venusaur was seeded!', 'volatile'],
  ["Venusaur's health is sapped by Leech Seed!", 'volatile-damage'],
  ['Kingambit had its energy drained!', 'drain'],
  ['Kingambit cut its own HP and put a curse on Venusaur!', 'volatile'],
  ['All Pokémon that heard the song will faint in three turns!', 'volatile'],
  ["Venusaur's perish count fell to 2.", 'perish-count'],
  ['Venusaur fell for the taunt!', 'volatile'],
  ["Venusaur can't use Protect after the taunt!", 'cant-move'],
  ["Venusaur's Protect was disabled!", 'volatile'],
  ['Venusaur put in a substitute!', 'volatile'],
  ['The substitute took damage for Venusaur!', 'substitute-damage'],
  ['Rillaboom must do an encore!', 'volatile'],
  ['Floette ended its encore!', 'volatile-end'],
  ['Venusaur can no longer escape!', 'volatile'],
  // weather, field, screens, hazards
  ['Venusaur is buffeted by the sandstorm!', 'weather-damage'],
  ['The opposing Glimmora is protected by the Psychic Terrain!', 'terrain-block'],
  ['The sandstorm is raging.', 'weather'],
  ['Reflect made your team stronger against physical moves!', 'screen'],
  ['Aurora Veil made the opposing side stronger against physical and special moves!', 'screen'],
  ["Your team's Light Screen wore off!", 'screen-end'],
  ['A tailwind started blowing on the opposing side!', 'tailwind'],
  ['The Tailwind blew from behind your team!', 'tailwind'],
  ["Your team's Tailwind petered out!", 'tailwind-end'],
  ['Wide Guard protected your team!', 'guard-up'],
  ['Wide Guard protected Venusaur!', 'protected'],
  ['Venusaur became the center of attention!', 'follow-me'],
  ['Venusaur is ready to help Kingambit!', 'helping-hand'],
  ['Gravity intensified!', 'gravity'],
  ['Your team cloaked itself in a mystical veil!', 'side'],
  ['Toxic spikes were scattered on the ground all around your side!', 'hazard'],
  ['Pointed stones float in the air around the opposing side!', 'hazard'],
  ['The toxic spikes disappeared from the ground around your side!', 'hazard-end'],
  ['Pointed stones dug into Venusaur!', 'hazard-damage'],
  // abilities
  ['Venusaur endured the hit!', 'endured'],
  ['Venusaur cannot use Fake Out!', 'cant-move'],
  ['The opposing Whimsicott surrounded itself with a veil of petals!', 'ability-block'],
  ["Venusaur's stats were not lowered!", 'stat-block'],
  ['Venusaur transformed into the Fire type!', 'type-change'],
  ["The opposing side is too nervous to eat Berries!", 'ability-note'],
  ['Venusaur is radiating a fairy aura!', 'ability-note'],
  ["The harsh sunlight activated Venusaur's Protosynthesis!", 'ability'],
  ["Venusaur's Attack was heightened!", 'stat'],
  ['Venusaur maxed its Attack!', 'stat-max'],
  ['Venusaur cut its own HP and maximized its Attack!', 'stat-max'],
  ['Venusaur frisked Kingambit and found its Leftovers!', 'frisk'],
  ['Venusaur was hurt!', 'ability-damage'],
  // items
  ["The Weakness Policy sharply raised Venusaur's Attack!", 'item-stat'],
  ['Venusaur floats in the air with its Air Balloon!', 'item'],
  ["Venusaur's Air Balloon popped!", 'item-end'],
  ['Venusaur is switched out with the Eject Button!', 'item-switch'],
  ["Venusaur was hurt by Kingambit's Rocky Helmet!", 'item-damage'],
  ['Venusaur was hurt by its Life Orb!', 'item-damage'],
  ['Venusaur restored a little HP using its Leftovers!', 'heal'],
  ["Kingambit knocked off Venusaur's Leftovers!", 'item-remove'],
  // moves
  ['Venusaur avoided the attack!', 'miss'],
  ["It's mostly ineffective on Venusaur.", 'effect'],
  ['The Pokémon was hit 3 times!', 'hit-count'],
  ['But nothing happened!', 'fail'],
  ['Venusaur must recharge!', 'cant-move'],
  ['Venusaur flew up high!', 'charging'],
  ['Venusaur went back to Liam!', 'return'],
  ['Venusaur was dragged out!', 'drag-out'],
  ['All stat changes were eliminated!', 'stat-clear'],
  ["Venusaur's wish came true!", 'heal'],
  ['Venusaur and Kingambit switched places!', 'ally-switch'],
  ['Aerodactyl used Tailwind!', 'move'],
  ['Liam won the battle!', 'won'],
  // unchanged lines keep their kinds
  ['Glimmora lost some of its HP!', 'recoil'],
  ['Floette was damaged by the recoil!', 'recoil'],
  ['Liam lost!', 'lost'],
  ['Incineroar the Great Friend sent out Floette and Glimmora!', 'leads'],
];

test('every audited English line matches its kind', () => {
  const wrong = CASES.map(([s, want]) => [s, want, kindOf(s)]).filter(([, want, got]) => want !== got);
  assert.deepEqual(wrong, []);
});

test('stat drops read the adverb before the verb (harshly fell = -2)', () => {
  const amount = (change) => STAT_AMOUNTS.find(([re]) => re.test(change))?.[1];
  assert.equal(amount('harshly fell'), -2);
  assert.equal(amount('severely fell'), -3);
  assert.equal(amount('fell'), -1);
  assert.equal(amount('rose sharply'), 2);
  assert.equal(amount('sharply raised'), 2);
  const m = TEMPLATES.find((tp) => tp.kind === 'stat').re.exec("The opposing Venusaur's Sp.Atk harshly fell!");
  assert.equal(m.groups.change, 'harshly fell');
});

// Game 2 of the Gdańsk broadcast with extra message lines during turn 2: the events they log.
test('added broadcast lines log status, screens, items and -2 drops', () => {
  const rows = readFileSync(join(trackerDir, 'fixtures', 'floette-window2', 'ocr.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const add = [
    [560.1, "Floette's Sp. Atk harshly fell!"],
    [561.1, 'Incineroar hung on using its Focus Sash!'],
    [562.1, 'Aurora Veil made the opposing team stronger against physical and special moves!'],
    [563.1, 'The opposing Whimsicott fell asleep!'],
    [564.1, "Incineroar'sAttack rose sharply!"],
  ];
  for (const [t, text] of add) rows.push({ t, frame: `x${t}`, i: 0, regions: { msg: [{ text, conf: 1, x: 0.1, y: 0.85 }] } });
  rows.sort((a, b) => (a.profile ? -1 : b.profile ? 1 : a.t - b.t));
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-tracker-'));
  try {
    const inPath = join(dir, 'ocr.jsonl'), out = join(dir, 'turn-log.jsonl');
    writeFileSync(inPath, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    execFileSync(process.execPath, ['parse.mjs', inPath, out], { cwd: trackerDir, stdio: 'pipe' });
    const log = readFileSync(out, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const near = log.filter((e) => e.t >= 560 && e.t < 565);
    assert.ok(near.some((e) => e.type === 'stat' && e.species.startsWith('Floette') && e.stages.spa === -2));
    assert.ok(near.some((e) => e.type === 'stat' && e.species === 'Incineroar' && e.stages.atk === 2));
    assert.ok(near.some((e) => e.type === 'reveal' && e.species === 'Incineroar' && e.item === 'Focus Sash'));
    const t3 = log.find((e) => e.type === 'turn' && e.t > 565);
    assert.deepEqual(t3.field.screens, { opp: ['Aurora Veil'] });
    assert.equal(t3.active.opp.left.status, 'slp');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
