// The "Your team" panel's reading of a game's team paste (ui/team-view.mjs): which sets have exact stat points,
// and what the others lack.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { teamView } from '../ui/team-view.mjs';

const SCREEN = `Raichu @ Raichunite Y
Ability: Lightning Rod
Level: 50
SPs: 32 HP / 2 SpA / 32 Spe
Modest Nature
- Thunderbolt
- Protect

Politoed
Ability: Drizzle
Level: 50
Modest Nature
- Scald

Sableye @ Wide Lens
Level: 50
Bold Nature
- Fake Out`;

test('a team from the in-game team sheet: each set exact or not, and what a set without stat points lacks', () => {
  const v = teamView(SCREEN);
  assert.equal(v.source, 'team-screen');
  assert.deepEqual(v.sets.map((s) => [s.species, s.item, s.ability, s.nature, s.sps, s.exact]), [
    ['Raichu', 'Raichunite Y', 'Lightning Rod', 'Modest', '32 HP / 2 SpA / 32 Spe', true],
    ['Politoed', null, 'Drizzle', 'Modest', null, false],
    ['Sableye', 'Wide Lens', null, 'Bold', null, false],
  ]);
  assert.deepEqual(v.sets[0].moves, ['Thunderbolt', 'Protect']);
  assert.deepEqual(v.sets.map((s) => s.missing), [[], ['item'], ['ability']]);
  assert.equal(v.exact, 1);
});

test('a broadcast open sheet and a team preview are named as such, with no exact marks', () => {
  const sheet = teamView('Raichu @ Raichunite Y\nAbility: Lightning Rod\nLevel: 50\nModest Nature\n- Thunderbolt');
  assert.equal(sheet.source, 'open-sheet');
  assert.equal(sheet.sets[0].exact, false);
  const preview = teamView('Raichu @ Raichunite Y\n\nPolitoed @ Sitrus Berry');
  assert.equal(preview.source, 'preview');
  assert.deepEqual(preview.sets.map((s) => [s.species, s.item]), [['Raichu', 'Raichunite Y'], ['Politoed', 'Sitrus Berry']]);
  assert.equal(teamView('').source, null);
  assert.equal(teamView(undefined).sets.length, 0);
});

test('a nicknamed set is shown by its species, with the nickname kept', () => {
  const [s] = teamView('Ocha (Sinistcha) @ Sitrus Berry\nAbility: Hospitality\nSPs: 32 HP\nBold Nature').sets;
  assert.deepEqual([s.species, s.nickname, s.item], ['Sinistcha', 'Ocha', 'Sitrus Berry']);
});

test('a paste from a screen that shows your own team sheet is yours even with no stat points read', () => {
  // Only the 能力 tab was opened: abilities and items, no stat points, which on its own looks like a broadcast sheet.
  const v = teamView('Raichu @ Raichunite Y\nAbility: Lightning Rod\nLevel: 50\nModest Nature\n- Thunderbolt\n\nPolitoed\nAbility: Drizzle\nLevel: 50', { ownSheet: true });
  assert.equal(v.source, 'team-screen');
  assert.deepEqual(v.sets.map((s) => [s.exact, s.missing]), [[false, []], [false, ['item']]]);
  // Names and items alone are still the team preview, and a broadcast is read by what the paste holds.
  assert.equal(teamView('Raichu @ Raichunite Y', { ownSheet: true }).source, 'preview');
  assert.equal(teamView('Raichu @ Raichunite Y\nAbility: Lightning Rod', { ownSheet: false }).source, 'open-sheet');
});

test('a team preview line kept beside your sheet (a Pokémon the sheet left out) is not counted as a sheet set', () => {
  const v = teamView('Raichu @ Raichunite Y\nAbility: Lightning Rod\nLevel: 50\nSPs: 32 HP\nModest Nature\n- Thunderbolt\n\nSableye @ Wide Lens');
  assert.equal(v.source, 'team-screen');
  assert.deepEqual(v.sets.map((s) => [s.species, s.fromPreview, s.missing]), [['Raichu', false, []], ['Sableye', true, []]]);
  assert.deepEqual([v.exact, v.onSheet], [1, 1]);
});

test('a gender mark is not a nickname', () => {
  const [s] = teamView('Indeedee (F) @ Psychic Seed\nAbility: Psychic Surge').sets;
  assert.deepEqual([s.species, s.nickname], ['Indeedee', null]);
});

test('a sheet set with every optional field unread is still a sheet set (it has its Level line)', () => {
  const v = teamView('Raichu @ Raichunite Y\nLevel: 50\nModest Nature\n\nSableye @ Wide Lens\nLevel: 50', { ownSheet: true });
  assert.deepEqual(v.sets.map((s) => s.fromPreview), [false, false]);
  assert.equal(v.onSheet, 2);
});
