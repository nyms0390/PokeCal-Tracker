// No two Pokémon of a team hold the same item: what one has is not given to another, and an item several could have is
// given by what their readings say, never more of it than there is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { formatReview, loadContext, reviewLog, splitMatches } from '../review.mjs';
import { assignItems, takenItems } from '../team-items.mjs';
import { liveHelp } from '../ui/live-help.mjs';
import { reviewView } from '../ui/review-view.mjs';

const ctx = loadContext();
const TEAM = [
  'Rillaboom @ Assault Vest\nAbility: Grassy Surge\nSPs: 31 HP / 30 Atk / 2 SpD / 3 Spe\nAdamant Nature\n- High Horsepower\n',
  'Volcarona @ Sitrus Berry\nAbility: Flame Body\nSPs: 19 HP / 13 Def / 5 SpA / 1 SpD / 28 Spe\nModest Nature\n- Fiery Dance\n',
].join('\n');
const event = (e) => ({ conf: 'sure', ...e });
const match = (more = {}) => event({ type: 'match', players: { you: 'me', opp: 'them' }, yourTeam: '', ...more });
const turn = (n, mine, theirs, field = {}) => event({ type: 'turn', n, field, active: {
  you: Object.fromEntries(['left', 'right'].map((s, i) => [s, { species: mine[i][0], hp: { cur: mine[i][1], max: mine[i][2] } }])),
  opp: Object.fromEntries(['left', 'right'].flatMap((s, i) => (theirs[i] ? [[s, { species: theirs[i][0], hp: { pct: theirs[i][1] } }]] : []))),
} });
const move = (side, slot, species, name, targets = []) => event({ type: 'move', side, slot, species, move: name, targets });
const hp = (side, slot, species, from, to, more = {}) => event({ type: 'hp', side, slot, species, from, to, unit: side === 'you' ? 'hp' : 'pct', cause: 'move', ...more });
const view = (log) => reviewView(ctx, reviewLog(ctx, log, { teamPaste: TEAM }), log);
const itemsOf = (v, species) => Object.fromEntries((v.cards ?? v.sides.flatMap((s) => s.cards)).find((c) => c.species === species).items.map((i) => [i.name, i.share]));

// The owner's game of 2027-01-02, its second and third turn: Glimmora used a status move and was knocked out from full
// HP, so neither an Assault Vest nor a Focus Sash; Metagross used a status move and then hit harder than its listed
// sets do without a Life Orb, by an HP that was not read for sure.
const field = { terrain: 'grassy', trickRoom: true };
const MINE = [['Rillaboom', 193, 206], ['Volcarona', 179, 179]];
const owners = ({ after = [], unsure = 'inferred' } = {}) => [
  match(), turn(2, [['Rillaboom', 206, 206], MINE[1]], [['Metagross', 100], ['Glimmora', 100]], field),
  move('opp', 'right', 'Glimmora', 'Spiky Shield'), move('opp', 'left', 'Metagross', 'Cosmic Power'),
  event({ type: 'stat', side: 'opp', slot: 'left', species: 'Metagross', stages: { def: 1, spd: 1 } }),
  turn(3, MINE, [['Metagross', 100], ['Glimmora', 100]], field),
  move('opp', 'left', 'Metagross', 'Body Press', ['you.left']), hp('you', 'left', 'Rillaboom', 193, 109, { src: unsure }),
  move('you', 'left', 'Rillaboom', 'High Horsepower', ['opp.right']), hp('opp', 'right', 'Glimmora', 100, 0), ...after,
];

test('two Pokémon that each fit a Life Orb best: the one whose readings need it has it, the other the next best', () => {
  const v = view(owners());
  assert.deepEqual(itemsOf(v, 'Glimmora'), { 'Life Orb': 1 });
  assert.deepEqual(itemsOf(v, 'Metagross'), { Leftovers: 1 });
  const metagross = v.cards.find((c) => c.species === 'Metagross');
  assert.ok(metagross.fits > 0 && metagross.spreads.length, 'its listed spreads stay');
  const text = formatReview(reviewLog(ctx, owners(), { teamPaste: TEAM }));
  assert.match(text, /One of each item on a team: Life Orb is with Glimmora\./);
});

test('an item worked out to be a teammate\'s is not on a card with ladder usage only, nor in the overlay', () => {
  const on = [['Garchomp', 100], ['Glimmora', 100]];
  const log = [match(), turn(2, MINE, on, field), move('opp', 'right', 'Glimmora', 'Spiky Shield'), turn(3, MINE, on, field),
    move('you', 'left', 'Rillaboom', 'High Horsepower', ['opp.right']), hp('opp', 'right', 'Glimmora', 100, 0), turn(4, MINE, [['Garchomp', 100]], field)];
  const review = reviewLog(ctx, log, { teamPaste: TEAM }), v = reviewView(ctx, review, log);
  assert.deepEqual(itemsOf(v, 'Glimmora'), { 'Life Orb': 1 });
  assert.ok(v.cards.find((c) => c.species === 'Garchomp').usual && !('Life Orb' in itemsOf(v, 'Garchomp')));
  const help = liveHelp(ctx, review, log, { teamPaste: TEAM, cards: v.cards });
  assert.ok(help.items.left.length && !help.items.left.some((i) => i.name === 'Life Orb'));
});

// Each hit is as large as a listed set deals only with a Choice Scarf, or a spread nobody lists with another item.
test('two that could each do without an item on a spread nobody lists: report, cards and overlay say the same', () => {
  const mine = [['Rillaboom', 206, 206], ['Volcarona', 179, 179]], on = [['Regidrago', 100], ['Gholdengo', 100]];
  const log = [match(), turn(1, mine, on), move('opp', 'left', 'Regidrago', 'Dragon Energy', ['you.left']), hp('you', 'left', 'Rillaboom', 206, 96),
    turn(2, mine, on), move('opp', 'right', 'Gholdengo', 'Make It Rain', ['you.left']), hp('you', 'left', 'Rillaboom', 206, 138), turn(3, mine, on)];
  const review = reviewLog(ctx, log, { teamPaste: TEAM }), v = reviewView(ctx, review, log);
  const sum = (name) => review.verdicts.flatMap((x) => x.fitting).filter((c) => c.item === name).reduce((n, c) => n + c.share, 0);
  assert.ok(Math.abs(sum('Choice Scarf') - 1) < 1e-6, `${sum('Choice Scarf')} of it in the report`);
  for (const x of review.verdicts) {
    const scarf = itemsOf(v, x.species)['Choice Scarf'];
    assert.ok(scarf > 0.05 && scarf < 0.95);
    assert.ok(Math.abs(x.fitting.reduce((n, c) => n + c.share, 0) - scarf) < 1e-6);
  }
  assert.match(formatReview(review), /- a spread nobody lists, with Dragon Fang \(\d/);
  // Not as fast as a Choice Scarf makes it for sure.
  const speed = liveHelp(ctx, review, log, { teamPaste: TEAM, cards: v.cards }).speed.find((s) => s.species === 'Regidrago');
  assert.ok(speed.low < speed.high, JSON.stringify(speed));
});

test('an item a teammate showed is nobody else\'s, also not on a card with ladder usage only', () => {
  const shows = (species, item) => event({ type: 'reveal', side: 'opp', slot: 'left', species, item });
  const log = (...more) => [match(), turn(1, MINE, [['Garchomp', 100], ['Glimmora', 100]]), ...more,
    move('you', 'left', 'Rillaboom', 'Fake Out', ['opp.right']), hp('opp', 'right', 'Glimmora', 100, 90), turn(2, MINE, [['Garchomp', 100], ['Glimmora', 90]])];
  assert.ok(itemsOf(view(log()), 'Glimmora')['Focus Sash'] > 0.5);
  assert.ok(!('Focus Sash' in itemsOf(view(log(shows('Garchomp', 'Focus Sash'))), 'Glimmora')));
  // Garchomp has no reading: its card is the ladder's use.
  const usual = view(log());
  assert.ok(usual.cards.find((c) => c.species === 'Garchomp').usual && 'Life Orb' in itemsOf(usual, 'Garchomp'));
  assert.ok(!('Life Orb' in itemsOf(view(log(shows('Glimmora', 'Life Orb'))), 'Garchomp')));
  // After a Trick the item shown may be another's.
  assert.ok('Focus Sash' in itemsOf(view(log(move('opp', 'left', 'Garchomp', 'Trick', ['you.left']), shows('Garchomp', 'Focus Sash'))), 'Glimmora'));
});

test('no item is on a team more than once, whatever was read of it: every game of the fixtures, broadcasts too', () => {
  for (const name of ['floette-window2', 'live-1', 'live-2']) {
    const events = readFileSync(new URL(`../fixtures/${name}/turn-log.jsonl`, import.meta.url), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    for (const game of splitMatches(events)) {
      const review = reviewLog(ctx, game);
      const v = reviewView(ctx, review, game);
      for (const cards of v.sides?.map((s) => s.cards) ?? [v.cards]) {
        const sums = new Map();
        for (const c of cards) if (!c.usual) for (const i of c.items) sums.set(i.name, (sums.get(i.name) ?? 0) + i.share);
        for (const c of cards) if (c.usual) for (const i of c.items) assert.ok(!((sums.get(i.name) ?? 0) > 1 - 1e-6), `${name}: ${c.species} may have a teammate's ${i.name}`);
        for (const [item, sum] of sums) assert.ok(sum <= 1 + 1e-6, `${name}: ${sum} of ${item}`);
      }
    }
  }
});

test('on a broadcast an item one side shows is taken from its teammates only', () => {
  const at = (side, species, item) => [match({ profile: 'broadcast-en' }),
    event({ type: 'turn', n: 1, field: {}, active: { you: { left: { species: 'Garchomp', hp: { pct: 100 } }, right: { species: 'Basculegion', hp: { pct: 100 } } }, opp: { left: { species: 'Metagross', hp: { pct: 100 } }, right: { species: 'Glimmora', hp: { pct: 100 } } } } }),
    ...(item ? [event({ type: 'reveal', side, slot: 'left', species, item })] : []),
    move('you', 'right', 'Basculegion', 'Aqua Jet', ['opp.right']), event({ type: 'hp', side: 'opp', slot: 'right', species: 'Glimmora', from: 100, to: 60, unit: 'pct', cause: 'move' })];
  const has = (log, side, species) => { const r = reviewLog(ctx, log); assert.ok(r.joint); return r.verdicts.find((v) => v.side === side && v.species === species).fitting.some((c) => c.item === 'Life Orb'); };
  assert.ok(has(at(), 'opp', 'Glimmora') && has(at(), 'you', 'Basculegion'));
  assert.ok(!has(at('opp', 'Metagross', 'Life Orb'), 'opp', 'Glimmora') && has(at('opp', 'Metagross', 'Life Orb'), 'you', 'Basculegion'));
  assert.ok(has(at('you', 'Garchomp', 'Life Orb'), 'opp', 'Glimmora') && !has(at('you', 'Garchomp', 'Life Orb'), 'you', 'Basculegion'));
});

// Every way to give each unit one of its items, no item twice: what assignItems has to agree with.
function byHand(units) {
  let best = Infinity, ways = [];
  const go = (k, used, cost, weight) => {
    if (k === units.length) { if (cost < best) { best = cost; ways = []; } if (cost === best) ways.push({ used, weight }); return; }
    for (const [item, x] of units[k]) if (item === 'none' || !used.includes(item)) go(k + 1, [...used, item], cost + x.cost, weight * x.weight);
  };
  go(0, [], 0, 1);
  const all = ways.reduce((n, w) => n + w.weight, 0);
  return units.map((u, k) => new Map([...u.keys()].map((item) => [item, ways.filter((w) => w.used[k] === item).reduce((n, w) => n + w.weight, 0) / all]).filter(([, p]) => p > 0)));
}

test('sharing out the items agrees with trying every way', () => {
  let seed = 7;
  const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let n = 0; n < 60; n++) {
    const units = Array.from({ length: 2 + Math.floor(random() * 3) }, () => new Map(['a', 'b', 'c', 'd', 'e', 'none'].filter((x) => x === 'e' || random() < 0.6).map((x) => [x, { cost: Math.floor(random() * 3), weight: 0.1 + random() }])));
    for (const [k, u] of units.entries()) u.set(`own${k}`, { cost: 3, weight: 1 });
    const want = byHand(units), got = assignItems(units);
    got.forEach((chance, k) => {
      assert.deepEqual([...chance.keys()].sort(), [...want[k].keys()].sort());
      for (const [item, p] of chance) assert.ok(Math.abs(p - want[k].get(item)) < 1e-9);
    });
  }
});

test('two that share two items between them leave neither to a third', () => {
  const either = () => new Map([['a', { cost: 0, weight: 1 }], ['b', { cost: 0, weight: 3 }]]);
  const third = new Map([['a', { cost: 0, weight: 9 }], ['b', { cost: 0, weight: 9 }], ['c', { cost: 2, weight: 1 }]]);
  const chances = assignItems([either(), either(), third]);
  assert.deepEqual([...chances[2]], [['c', 1]]);
  assert.deepEqual([...takenItems(chances)[2].keys()].sort(), ['a', 'b']);
});
