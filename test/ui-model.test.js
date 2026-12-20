// The Replay page's model: a saved turn log rebuilt into steps, checked on the real fixtures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildReplay, splitGames } from '../ui/replay-model.mjs';

const log = (name) => readFileSync(new URL(`../fixtures/${name}/turn-log.jsonl`, import.meta.url), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const game = (name, n) => { const g = splitGames(log(name))[n - 1]; return buildReplay(g.events, g.match); };
const stepAt = (replay, raw, t) => { const s = replay.steps.find((x) => x.event.raw === raw && (t == null || x.event.t === t)); assert.ok(s, `no step for "${raw}"`); return s; };

test('a broadcast log splits into its games, each with its own turns', () => {
  const games = splitGames(log('floette-window2'));
  assert.equal(games.length, 3);
  assert.deepEqual(games.map((g) => g.match.game), [1, 2, 3]);
  const replay = buildReplay(games[1].events, games[1].match);
  assert.deepEqual(replay.turns.filter(Boolean), [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(replay.steps.length, games[1].events.length);
});

test('HP follows the log step by step, and a value the reader missed stays marked unread', () => {
  const g1 = game('floette-window2', 1); // the recording starts mid-game
  // Sludge Bomb hits Floette: the log has from 48, to null.
  const hit = stepAt(g1, "It's super effective on Floette!", 124);
  assert.equal(hit.turn, 2);
  assert.deepEqual(hit.state.active.you.left, { ...hit.state.active.you.left, species: 'Floette', hp: { pct: 48 }, hpUnread: true });
  assert.deepEqual(hit.focus, { actor: 'opp.right', targets: ['you.left'], move: 'Sludge Bomb', effect: 'super', crit: false });
  // Glimmora's recoil and terrain healing in the same turn.
  assert.deepEqual(stepAt(g1, 'The opposing Glimmora lost some of its HP!', 128).state.active.opp.right.hp, { pct: 72 });
  assert.deepEqual(stepAt(g1, 'The opposing Glimmora had its HP restored.', 136.5).state.active.opp.right.hp, { pct: 78 });
  // The poison line gives the reading back.
  const psn = stepAt(g1, 'Floette was hurt by its poisoning!', 142).state.active.you.left;
  assert.deepEqual([psn.hp, psn.hpUnread, psn.status], [{ pct: 9 }, false, 'psn']);
});

test('a switch replaces the slot, benches the one that left and shows a revealed ability', () => {
  const g1 = game('floette-window2', 1);
  const sw = stepAt(g1, 'Go! Rillaboom!', 104);
  assert.equal(sw.state.active.you.right.species, 'Rillaboom');
  assert.ok(sw.state.bench.you.some((b) => b.species === 'Incineroar' && !b.fainted));
  assert.equal(sw.text, 'Incineroar → Rillaboom');
  const reveal = stepAt(g1, "Rillaboom's / Grassy Surge", 112.75);
  assert.equal(reveal.state.active.you.right.ability, 'Grassy Surge');
  // The next choose screen keeps what was revealed.
  const turn3 = g1.steps.find((s) => s.event.type === 'turn' && s.event.n === 3);
  assert.equal(turn3.state.active.you.right.ability, 'Grassy Surge');
  assert.equal(turn3.state.field.terrain, 'grassy');
});

test('a faint, a Mega Evolution and own HP in points (iPad log)', () => {
  const g = game('ipad-ladder-1', 1);
  const faint = g.steps.find((s) => s.event.type === 'faint' && s.event.species === 'Maushold');
  const maushold = faint.state.active.opp.right;
  assert.deepEqual([maushold.species, maushold.fainted, maushold.hp], ['Maushold', true, { pct: 0 }]);
  const mega = g.steps.find((s) => s.event.type === 'mega' && s.event.form === 'Golisopod-Mega');
  assert.deepEqual([mega.state.active.you.right.species, mega.state.active.you.right.mega], ['Golisopod-Mega', true]);
  const own = g.steps.find((s) => s.event.type === 'hp' && s.event.unit === 'hp' && s.event.to != null);
  const mon = own.state.active[own.event.side][own.focus.targets[0].split('.')[1]];
  assert.equal(mon.hp.cur, own.event.to);
  assert.equal(g.result.winner, 'you');
});

test('every fixture replays to the end without losing an event', () => {
  for (const name of ['floette-window2', 'ipad-ladder-1', 'live-1', 'live-2']) {
    const events = log(name);
    const games = splitGames(events);
    const steps = games.flatMap((g) => buildReplay(g.events, g.match).steps);
    assert.equal(steps.length, events.filter((e) => e.type !== 'match').length, name);
    for (const s of steps) assert.equal(typeof s.text, 'string');
  }
});
