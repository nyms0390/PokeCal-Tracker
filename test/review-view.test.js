// What the Battle page's "Their sets" is given (ui/review-view.mjs), from saved matches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadContext, reviewLog, splitMatches } from '../review.mjs';
import { reviewView } from '../ui/review-view.mjs';

const ctx = loadContext();
const fixture = (name, file) => readFileSync(new URL(`../fixtures/${name}/${file}`, import.meta.url), 'utf8');
const games = (name) => splitMatches(fixture(name, 'turn-log.jsonl').trim().split('\n').map((l) => JSON.parse(l)));
const view = (events, teamPaste, options) => reviewView(ctx, reviewLog(ctx, events, { teamPaste }), events, options);

test('one card for each opposing Pokémon: narrowed ones first, then those nothing was read of, then those every set fits', () => {
  const v = view(games('live-1')[0], fixture('live-1', 'team.txt'));
  assert.deepEqual(v.cards.map((c) => [c.species, c.state]), [['Kingambit', 'narrowed'], ['Garchomp', 'narrowed'], ['Sneasler', 'unread'], ['Delphox', 'open']]);
  assert.deepEqual(v.missing, []);
  const [kingambit, garchomp, sneasler, delphox] = v.cards;
  assert.deepEqual([garchomp.fits, garchomp.total, garchomp.unsure, kingambit.unsure], [23, 45, true, false]);
  for (const list of [garchomp.items, garchomp.spreads, kingambit.items]) assert.ok(Math.abs(list.reduce((a, x) => a + x.share, 0) - 1) < 1e-9);
  assert.equal(garchomp.items[0].name, 'Choice Scarf');
  assert.deepEqual(kingambit.spreads.map((s) => [s.nature, s.sp.spe]), [['Adamant', 32]]);
  assert.deepEqual(kingambit.any[0].stats.spe, [25, 32]);
  assert.deepEqual(sneasler.items, [{ name: 'White Herb', share: 1, seen: true }]);
  assert.deepEqual(delphox.any, []); // every stat is still open, so there is nothing to say
});

test('a reading names the step it was made on, whether or not the game has a match line', () => {
  const [events] = games('live-1');
  const team = fixture('live-1', 'team.txt');
  const readings = (log) => view(log, team).cards.find((c) => c.species === 'Garchomp').readings;
  const [quake] = readings(events);
  assert.equal(quake.text, 'Earthquake did 85 HP to your Annihilape');
  assert.deepEqual([quake.turn, quake.fits, quake.total, quake.unsure], [4, 23, 45, true]);
  const step = events.slice(1)[quake.step];
  assert.deepEqual([step.type, step.species, step.from - step.to], ['hp', 'Annihilape', 85]);
  assert.equal(readings(events.slice(1))[0].step, quake.step);
});

test('without your stat points it says whose are missing and counts nothing', () => {
  const v = view(games('live-1')[0], '');
  assert.ok(v.missing.includes('Annihilape'));
  assert.ok(v.cards.filter((c) => c.state !== 'unread').every((c) => c.state === 'waiting' && !c.readings.length));
});

test('on a broadcast whose team sheets were read no paste is asked for; without one it is', () => {
  const [events] = games('floette-window2').slice(-1);
  const [match, ...rest] = events;
  assert.equal(match.type, 'match');
  const sheet = ['Floette-Eternal @ Floettite\nAbility: Flower Veil', 'Incineroar @ Sitrus Berry\nAbility: Intimidate', 'Rillaboom @ Miracle Seed\nAbility: Grassy Surge', 'Sneasler @ Grassy Seed\nAbility: Unburden']
    .map((s) => `${s}\nLevel: 50\nAdamant Nature\n- Protect`).join('\n\n');
  const read = view([{ ...match, yourTeam: sheet }, ...rest]);
  assert.deepEqual([read.openSheet, read.missing], [true, []]);
  assert.ok(read.cards.some((c) => c.state === 'waiting')); // still nothing to work damage out from
  // The same text from your own team menu, whose stat points did not settle: those are still asked for.
  assert.ok(view([{ ...match, yourTeam: sheet }, ...rest], '', { ownSheet: true }).missing.length > 0);
  // Only the other player's sheet was read: still a broadcast.
  assert.deepEqual(view([{ ...match, oppSheet: sheet }, ...rest]).missing, []);
  const unread = view([match, ...rest]);
  assert.equal(unread.openSheet, false);
  assert.ok(unread.missing.length > 0);
  // Your own team menu with one set's stat points not settled: that one is still asked for.
  const own = sheet.replace(/^Adamant Nature$/gm, 'SPs: 32 HP\nAdamant Nature').replace('SPs: 32 HP\n', '');
  assert.equal(view([{ ...match, yourTeam: own }, ...rest]).openSheet, false);
});

test('when no listed set fits, the card has what the other legal spreads leave and the items they allow', () => {
  const politoed = 'Politoed @ Sitrus Berry\nAbility: Drizzle\nSPs: 32 HP / 30 Spe\nModest Nature\n';
  const event = (e) => ({ conf: 'sure', ...e });
  const v = view([
    event({ type: 'turn', n: 1, field: {}, active: { you: { left: { species: 'Politoed', hp: { cur: 197, max: 197 } } }, opp: { left: { species: 'Garchomp', hp: { pct: 100 } } } } }),
    event({ type: 'move', side: 'you', slot: 'left', species: 'Politoed', move: 'Ice Beam', targets: ['opp.left'] }),
    event({ type: 'move', side: 'opp', slot: 'left', species: 'Garchomp', move: 'Earthquake', targets: ['you.left'] }),
  ], politoed);
  const [garchomp] = v.cards;
  assert.equal(garchomp.state, 'none');
  assert.deepEqual([garchomp.spreads, garchomp.any[0].share], [[], null]);
  assert.ok(garchomp.any.every((n) => n.stats.spe[1] < 32));
  assert.ok(garchomp.items.length > 0 && !garchomp.items.some((i) => i.name === 'Choice Scarf'));
  assert.equal(garchomp.readings[0].text, 'Moved after your Politoed');
});

test('an item the sheet shows and a move it does not allow: the move is likely misread, so the card says nothing of it', () => {
  const event = (e) => ({ conf: 'sure', ...e });
  const v = view([
    event({ type: 'match', oppSheet: 'Kingambit @ Assault Vest\nAbility: Defiant\nAdamant Nature\n- Iron Head' }),
    event({ type: 'turn', n: 1, field: {}, active: { you: { left: { species: 'Politoed', hp: { cur: 197, max: 197 } } }, opp: { left: { species: 'Kingambit', hp: { pct: 100 } } } } }),
    event({ type: 'move', side: 'opp', slot: 'left', species: 'Kingambit', move: 'Swords Dance', targets: [] }),
  ], '');
  assert.equal(v.cards[0].state, 'unread');
  assert.deepEqual(v.cards[0].items, [{ name: 'Assault Vest', share: 1, seen: true }]);
});

test('an unsure reading that fits no listed set is shown as set aside, not as narrowing', () => {
  const event = (e) => ({ conf: 'sure', ...e });
  const [card] = view([
    event({ type: 'turn', n: 1, field: {}, active: { you: { left: { species: 'Politoed', hp: { cur: 197, max: 197 } } }, opp: { left: { species: 'Garchomp', hp: { pct: 100 } } } } }),
    event({ type: 'move', side: 'you', slot: 'left', species: 'Politoed', move: 'Water Gun', targets: ['opp.left'] }),
    event({ type: 'hp', side: 'opp', slot: 'left', species: 'Garchomp', from: 100, to: 20, unit: 'pct', cause: 'move', conf: 'unsure' }),
  ], 'Politoed @ Sitrus Berry\nAbility: Drizzle\nSPs: 32 HP\nModest Nature\n').cards;
  assert.deepEqual([card.state, card.unsure, card.readings.map((r) => [r.fits, r.aside])], ['open', false, [[0, true]]]);
});

test('a Pokémon that Mega Evolves has one card, with its stone', () => {
  const [events] = games('floette-window2').filter((g) => g.some((e) => e.type === 'mega' && e.side === 'opp'));
  const floette = view(events, '').cards.filter((c) => c.species.startsWith('Floette'));
  assert.deepEqual(floette.map((c) => [c.species, c.items]), [['Floette', [{ name: 'Floettite', share: 1, seen: true }]]]);
});
