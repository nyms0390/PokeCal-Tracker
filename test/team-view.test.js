// The "Your team" panel's reading of a game's team paste (ui/team-view.mjs): which sets have exact stat points,
// and what the others lack.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { teamView, waitsForGame, waitView } from '../ui/team-view.mjs';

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

// ---------- while a live capture waits for a game ----------
const set = (species, over = {}) => ({ species, item: 'Leftovers', ability: 'Pressure', nature: 'Bold', sps: '32 HP / 32 Def', moves: ['Protect', 'Scald'], unsure: [], ...over });
const SIX = ['Dondozo', 'Tatsugiri', 'Flamigo', 'Gengar', 'Rillaboom', 'Incineroar'].map((s) => set(s));
const BOTH = ['ability', 'status'];
const read = (sets, { tabs = BOTH, t = 1, visit = { t, tabs }, before = null } = {}) => ({ team: sets && { t, at: 1000 + t, tabs, sets, paste: 'paste' }, visit, before });
const said = (v) => [v.kind, v.mark, v.title, v.text, v.aside];
const GAME = { events: [{ type: 'lead', t: 100 }, { type: 'turn', t: 110 }, { type: 'end', t: 300 }] };

test('before a battle the team panel says what to do next, one thing at a time', () => {
  const optional = 'Optional. Without it the review has no stat points for your sets.';
  assert.deepEqual(said(waitView({ team: null, visit: null, before: null })), ['none', '0/2', 'Open your team menu', 'Show 能力 and 狀態, a second each.', optional]);
  assert.deepEqual(said(waitView(null)).slice(0, 3), ['none', '0/2', 'Open your team menu'], 'nothing parsed yet');
  // 狀態 alone names no Pokémon.
  const statusOnly = waitView(read(null, { visit: { t: 1, tabs: ['status'] } }));
  assert.deepEqual([...said(statusOnly), statusOnly.sets], ['todo', '1/2', 'Open the 能力 tab', 'Items and moves are not read yet.', 'Optional. Without it the review has no items or moves for your sets.', []]);
  // 能力 alone: the sets show, and what the other tab holds is asked for once, not marked on every set.
  const abilityOnly = waitView(read(SIX.map((s) => ({ ...s, nature: null, sps: null, unsure: ['nature'] })), { tabs: ['ability'] }));
  assert.deepEqual(said(abilityOnly), ['todo', '1/2', 'Open the 狀態 tab', 'Stat points are not read yet.', optional]);
  assert.deepEqual(abilityOnly.sets.map((s) => s.unsure), Array(6).fill([]));
  assert.deepEqual(said(waitView(read(SIX))), ['good', null, 'Team read', 'Queue when you like.', null]);
});

test('a team read nearly whole says what is missing and which tab shows it', () => {
  const lacking = (over, names) => said(waitView(read(SIX.map((s, i) => (i === 1 ? { ...s, ...over } : s))), [], names)).slice(1, 4);
  assert.deepEqual(lacking({ item: null, sps: null, unsure: ['item'] }), ['5/6', 'Show the 能力 tab again', 'Tatsugiri’s item was not read.']);
  assert.deepEqual(lacking({ moves: ['Protect'], unsure: ['move2', 'move3'] }), ['5/6', 'Show the 能力 tab again', 'Not every move of Tatsugiri was read.']);
  assert.deepEqual(lacking({ sps: null, unsure: ['sp'] }), ['5/6', 'Show the 狀態 tab again', 'Tatsugiri’s stat points were not read.']);
  assert.deepEqual(lacking({ nature: null, sps: null, unsure: ['nature'] }), ['5/6', 'Show the 狀態 tab again', 'Tatsugiri’s nature was not read.']);
  assert.deepEqual(lacking({ item: null, ability: null, unsure: ['item', 'ability'] }, (x) => `<${x}>`), ['5/6', 'Show the 能力 tab again', '<Tatsugiri>’s set was not read whole.']);
  assert.deepEqual(lacking({ species: null, unsure: ['species'] }), ['5/6', 'Show the 能力 tab again', 'One Pokémon was not read.']);
  const two = waitView(read(SIX.map((s, i) => (i < 2 ? { ...s, sps: null, unsure: ['sp'] } : s))));
  assert.deepEqual(said(two).slice(1, 4), ['4/6', 'Show the 狀態 tab again', '2 sets were not read whole.']);
});

test('between games it says whether the team is the one of the game before, and marks what changed', () => {
  const kept = waitView(read(SIX, { before: SIX }), [GAME]);
  assert.deepEqual([...said(kept), kept.before], ['good', null, 'Same team kept', 'Queue when you like.', 'Changed it? Open the team menu again.', 1]);
  assert.ok(kept.sets.every((s) => Object.keys(s.changed).length === 0));
  const now = SIX.map((s, i) => (i === 2 ? { ...s, item: 'Choice Scarf', moves: ['Protect', 'Roost'] } : i === 3 ? { ...s, sps: '4 HP / 32 Spe', nature: 'Timid' } : i === 5 ? set('Sableye') : s));
  const updated = waitView(read(now, { t: 330, before: SIX }), [GAME]);
  assert.deepEqual([...said(updated), updated.before], ['good', null, 'Team updated', '3 sets changed. Queue when you like.', null, 2]);
  assert.deepEqual(updated.sets.map((s) => s.changed), [{}, {}, { item: 'Leftovers', moves: ['Roost'] }, { sps: true, nature: true }, {}, { species: true }]);
  assert.equal(said(waitView(read(now.slice(0, 3).concat(SIX.slice(3)), { t: 330, before: SIX }), [GAME]))[3], '1 set changed. Queue when you like.');
  // What the game before did not have read says nothing about a change.
  const gained = waitView(read(SIX, { before: SIX.map((s) => ({ ...s, item: null, sps: null, unsure: ['item'] })) }), [GAME]);
  assert.equal(gained.title, 'Same team kept');
  // Before the first game there is nothing to compare with.
  assert.equal(waitView(read(SIX, { before: SIX }), []).title, 'Team read');
  // The menu opened after the game with only 狀態 shown: the team below stays unless 能力 is shown.
  assert.deepEqual(said(waitView(read(SIX, { visit: { t: 330, tabs: ['status'] }, before: SIX }), [GAME])).slice(2), ['Open the 能力 tab', 'Items and moves are not read yet.', 'Optional. Without it the team below stays.']);
});

test('a capture waits while no game was read, after a game ended, and when the team menu was opened since', () => {
  assert.equal(waitsForGame([], null), true);
  assert.equal(waitsForGame([GAME], read(SIX)), true);
  const running = { events: GAME.events.slice(0, 2) };
  assert.equal(waitsForGame([GAME, running], read(SIX)), false);
  assert.equal(waitsForGame([{ events: [{ type: 'lead', t: 100 }] }], read(SIX)), false, 'the leads are out');
  // A game whose end was not read (a forfeit, the window covered): the team menu shows only outside a battle.
  assert.equal(waitsForGame([running], read(SIX, { t: 200 })), true);
});
