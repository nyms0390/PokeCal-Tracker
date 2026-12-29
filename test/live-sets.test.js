// Their sets of a game still being played: the review's own process (ui/reviewer.mjs), asked with a saved match cut off
// where a live capture would stand.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createReviewer } from '../ui/reviewer.mjs';
import { liveVersion, splitGames } from '../ui/replay-model.mjs';
import { markChanged } from '../ui/review-view.mjs';

const file = (name, f) => readFileSync(new URL(`../fixtures/${name}/${f}`, import.meta.url), 'utf8');
const games = (name) => splitGames(file(name, 'turn-log.jsonl').trim().split('\n').map((l) => JSON.parse(l))).filter((g) => g.events.length).map((g) => [g.match, ...g.events].filter(Boolean));
const [game] = games('live-1'), teamPaste = file('live-1', 'team.txt');
const turnAt = (events, n) => events.findIndex((e) => e.type === 'turn' && e.n === n);
const upTo = (events, n, more = 0) => events.slice(0, turnAt(events, n) + 1 + more);
const reviews = createReviewer();
after(() => reviews.close());
const ask = (all, more = {}) => reviews.review({ games: all, index: all.length - 1, teamPaste, forms: {}, playing: true, ...more });

test('a running game is reviewed up to the start of its newest turn, and says which turn that was after', async () => {
  const start = await ask([upTo(game, 5)]);
  assert.deepEqual(start.after, { turn: 4, game: null });
  const garchomp = start.cards.find((c) => c.species === 'Garchomp');
  assert.ok(garchomp.readings.some((r) => r.turn === 4 && r.text === 'Earthquake did 85 HP to your Annihilape'), 'what turn 4 showed is counted');
  // The rest of turn 5 changes nothing until turn 6 starts.
  const during = await ask([game.slice(0, turnAt(game, 6))]);
  assert.ok(turnAt(game, 6) > turnAt(game, 5) + 1);
  assert.deepEqual(during, start);
  assert.notDeepEqual(await ask([upTo(game, 6)]), start);
});

test('before its first turn has ended a running game says so by naming none', async () => {
  const leads = await ask([upTo(game, 1)]);
  assert.equal(leads.after, null);
  assert.deepEqual(leads.cards.map((c) => c.state), ['unread', 'unread']);
});

test('the cards the last turn narrowed are marked, and the others are not', async () => {
  const marked = async (n) => (await ask([upTo(game, n)])).cards.filter((c) => c.changed).map((c) => c.species);
  const says = async (n) => new Map((await ask([upTo(game, n)])).cards.map((c) => [c.species, [c.state, c.fits, c.total]]));
  // Turn 4: the Earthquake on Annihilape.
  assert.ok((await marked(5)).includes('Garchomp'));
  for (let n = 3; n <= 6; n++) {
    const [was, now, marks] = [await says(n - 1), await says(n), await marked(n)];
    for (const [species, card] of now) if (was.has(species) && card[0] === 'narrowed' && String(card) !== String(was.get(species))) assert.ok(marks.includes(species), `turn ${n - 1}: ${species}`);
  }
});

test('a Pokémon that only came in, or whose chances alone moved, is not marked; an item shown is', () => {
  const card = (species, more) => ({ species, state: 'open', fits: 6, total: 6, any: [], items: [{ name: 'Leftovers', share: 0.6, seen: false }, { name: 'Life Orb', share: 0.4, seen: false }], ...more });
  const items = (a, b) => [{ name: 'Leftovers', share: a, seen: false }, { name: 'Life Orb', share: b, seen: false }];
  const before = { cards: [card('Pelipper'), card('Rillaboom', { state: 'narrowed', fits: 3 }), card('Swampert')] };
  const now = { cards: [card('Pelipper', { items: [{ name: 'Damp Rock', share: 1, seen: true }] }), card('Rillaboom', { state: 'narrowed', fits: 3, items: items(0.1, 0.9).reverse() }), card('Swampert'), card('Dragonite')] };
  assert.deepEqual(markChanged(now, before).cards.map((c) => [c.species, c.changed]), [['Pelipper', true], ['Rillaboom', false], ['Swampert', false], ['Dragonite', false]]);
});

test('a finished game of a running capture has its whole review, with no turn and no marks', async () => {
  const [first, second] = games('live-2');
  const whole = await reviews.review({ games: [first, second], index: 0, teamPaste, forms: {}, playing: false });
  const meanwhile = await ask([first, upTo(second, 3)], { index: 0 });
  assert.equal(meanwhile.after, null);
  assert.deepEqual({ ...meanwhile, after: undefined }, { ...whole, after: undefined });
});

test('games of a broadcast read together name the game with the turn', async () => {
  const cast = games('floette-window2'), third = cast.at(-1), n = third.filter((e) => e.type === 'turn')[1].n;
  const view = await reviews.review({ games: [...cast.slice(0, -1), upTo(third, n)], index: cast.length - 1, teamPaste: '', forms: {}, playing: true });
  assert.ok(view.games.length > 1);
  assert.deepEqual(view.after, { turn: n - 1, game: view.gameNames.at(-1) });
  assert.ok(view.sides.every((s) => s.cards.every((c) => typeof c.changed === 'boolean')));
});

test('the page asks again when a turn has ended, a game has ended or another has started, and not in between', () => {
  const at = (events) => liveVersion(splitGames(events));
  const five = at(upTo(game, 5));
  assert.equal(at(upTo(game, 5, 3)), five);
  assert.notEqual(at(upTo(game, 6)), five);
  assert.equal(game.at(-1).type, 'end');
  assert.notEqual(at(game), at(game.slice(0, -1)));
  assert.notEqual(at([...game, game[0], ...upTo(game, 1).slice(1)]), at(upTo(game, 1)));
});

test('a review process that fails answers whoever waits, and the next question gets a new one', async () => {
  const mine = createReviewer();
  try {
    // A game that is not one makes the review itself fail; the process goes on.
    await assert.rejects(mine.review({ games: [null], index: 0, teamPaste: '', forms: {}, playing: false }), /The review could not be worked out: /);
    const view = await mine.review({ games: [game], index: 0, teamPaste, forms: {}, playing: false });
    assert.ok(view.cards.length);
  } finally { mine.close(); }
  const gone = createReviewer({ worker: fileURLToPath(new URL('./no-such-worker.mjs', import.meta.url)) });
  for (let i = 0; i < 2; i++) await assert.rejects(gone.review({ games: [game], index: 0, teamPaste, forms: {}, playing: false }), /it stopped with code 1/);
  gone.close();
});
