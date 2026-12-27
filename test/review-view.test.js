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
  // 22, not 23: its Earthquake in turn 3 cost it no HP, which takes the one Life Orb set the other readings left.
  assert.deepEqual([garchomp.fits, garchomp.total, garchomp.unsure, kingambit.unsure], [22, 45, true, false]);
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
  // Before it on the card: the Earthquake of turn 3 that cost Garchomp no HP (no Life Orb).
  const [orb, quake] = readings(events);
  assert.deepEqual([orb.text, orb.kind, orb.turn], ['Dealt damage with Earthquake and lost no HP', 'Item', 3]);
  assert.equal(quake.text, 'Earthquake did 85 HP to your Annihilape');
  assert.deepEqual([quake.turn, quake.fits, quake.total, quake.unsure], [4, 23, 45, true]);
  const step = events.slice(1)[quake.step];
  assert.deepEqual([step.type, step.species, step.from - step.to], ['hp', 'Annihilape', 85]);
  assert.equal(readings(events.slice(1))[1].step, quake.step);
});

test('without your stat points it says whose are missing and counts no damage or Speed', () => {
  const v = view(games('live-1')[0], '');
  assert.ok(v.missing.includes('Annihilape'));
  // What a Pokémon's own HP says of its item needs none of your stat points (Garchomp's Earthquake that cost it no HP).
  const read = v.cards.filter((c) => c.state !== 'unread');
  assert.ok(read.every((c) => c.readings.every((r) => r.kind === 'Item')));
  assert.ok(read.filter((c) => !c.readings.length).every((c) => c.state === 'waiting'));
  assert.deepEqual(read.filter((c) => c.readings.length).map((c) => [c.species, c.readings.map((r) => r.text)]), [['Garchomp', ['Dealt damage with Earthquake and lost no HP']]]);
});

test('on a broadcast no paste is asked for, with team sheets read or not; in your own view it is', () => {
  const [events] = games('floette-window2').slice(-1);
  const [match, ...rest] = events;
  assert.equal(match.type, 'match');
  const sheet = ['Floette-Eternal @ Floettite\nAbility: Flower Veil', 'Incineroar @ Sitrus Berry\nAbility: Intimidate', 'Rillaboom @ Miracle Seed\nAbility: Grassy Surge', 'Sneasler @ Grassy Seed\nAbility: Unburden']
    .map((s) => `${s}\nLevel: 50\nAdamant Nature\n- Protect`).join('\n\n');
  for (const read of [{ yourTeam: sheet }, { oppSheet: sheet }, {}]) {
    const v = view([{ ...match, ...read }, ...rest]);
    assert.deepEqual([v.broadcast, v.missing], [true, []]);
  }
  // Your own team menu, its stat points not settled: those are asked for.
  assert.ok(view([{ ...match, profile: 'player-zh', yourTeam: sheet }, ...rest]).missing.length > 0);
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
  const own = events.map((e) => (e.type === 'match' ? { ...e, profile: 'player-zh' } : e));
  const floette = view(own, '').cards.filter((c) => c.species.startsWith('Floette'));
  assert.deepEqual(floette.map((c) => [c.species, c.items]), [['Floette', [{ name: 'Floettite', share: 1, seen: true }]]]);
});

test("a broadcast shows both players' sets, the far side first, and a reading says which game and step it was made on", () => {
  const [, two, three] = games('floette-window2');
  const events = [...two, ...three];
  const v = reviewView(ctx, reviewLog(ctx, events), events, { numbers: [2, 3], names: [1, 2] });
  assert.deepEqual(v.sides.map((s) => [s.side, s.name, s.cards.map((c) => c.species).sort()]), [
    ['opp', 'Liam', ['Floette', 'Glimmora', 'Indeedee', 'Whimsicott']], ['you', null, ['Floette', 'Incineroar', 'Rillaboom', 'Sneasler']]]);
  assert.deepEqual(v.games, [2, 3]);
  assert.deepEqual(v.gameNames, [1, 2]); // a log that starts in the middle of a match numbers its games otherwise
  // Its item was shown, one listed spread is left, and each reading leads to its hit on Whimsicott in its own game.
  const [whimsicott] = v.sides[0].cards;
  assert.deepEqual([whimsicott.species, whimsicott.items, whimsicott.fits], ['Whimsicott', [{ name: 'Occa Berry', share: 1, seen: true }], 1]);
  const one = whimsicott.readings.filter((r) => r.fits === 1);
  assert.deepEqual(one.map((r) => [r.game, r.gameName, r.text]), [[2, 1, 'Took 86% from Floette’s Dazzling Gleam'], [3, 2, 'Took 59% from Incineroar’s Flare Blitz']]);
  assert.deepEqual(one.map((r) => { const e = (r.game === 2 ? two : three)[r.step + 1]; return [e.type, e.species]; }), [['hp', 'Whimsicott'], ['hp', 'Whimsicott']]);
});

test('readings of a broadcast that disagree are marked, and make the cards unsure', () => {
  const events = [{ type: 'match', profile: 'broadcast-en', players: {}, yourTeam: 'Incineroar @ Charcoal\nAbility: Intimidate\nLevel: 50\nAdamant Nature', oppSheet: 'Milotic @ Leftovers\nAbility: Competitive\nLevel: 50\nBold Nature' },
    ...[20, 45].flatMap((n, i) => [{ type: 'turn', n: i + 1, field: {}, active: { you: { left: { species: 'Incineroar', hp: { pct: 100 } } }, opp: { left: { species: 'Milotic', hp: { pct: 100 } } } } },
      { type: 'move', side: 'you', slot: 'left', species: 'Incineroar', move: 'Flare Blitz', targets: ['opp.left'], conf: 'sure' }, { type: 'hp', side: 'opp', slot: 'left', species: 'Milotic', from: 100, to: 100 - n, unit: 'pct', cause: 'move', conf: 'sure' }])];
  const cards = reviewView(ctx, reviewLog(ctx, events), events).sides.flatMap((s) => s.cards);
  assert.deepEqual(cards.map((c) => [c.species, c.unsure, c.readings.map((r) => [r.disputed, r.aside])]), ['Milotic', 'Incineroar'].map((name) => [name, true, [[true, true], [true, true]]]));
});
