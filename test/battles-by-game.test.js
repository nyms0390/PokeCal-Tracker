// The Battles list by game: one row per game whatever import it came in, each side's six with its leads first, the
// star, and what the search and the filters keep. Pure rules (ui/games-model.mjs, ui/sessions.mjs) and the server.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../ui/server.mjs';
import { parseLines, summarize } from '../ui/sessions.mjs';
import { filterRows, gameRows, shownName, sixOf, teamsOf } from '../ui/games-model.mjs';

const fixture = (name) => readFileSync(new URL(`../fixtures/${name}/turn-log.jsonl`, import.meta.url), 'utf8');
const games = (name) => summarize(parseLines(fixture(name)));
const names = (six) => six.map((m) => `${m.species}${m.lead ? '*' : ''}${m.picked ? '' : '-'}`);

test('a game is told its team, who was picked on each side and when it began', () => {
  const [g] = games('live-1');
  assert.deepEqual(g.team, ['Rotom', 'Sceptile', 'Squawkabilly', 'Indeedee', 'Armarouge', 'Annihilape']);
  assert.deepEqual(g.picked, { you: ['Squawkabilly', 'Indeedee-F', 'Armarouge', 'Annihilape'], opp: ['Garchomp', 'Sneasler', 'Kingambit', 'Delphox'] });
  assert.equal(g.start, 133.01);
  assert.deepEqual(g.preview, []);
  // A Mega Evolution is the Pokémon that was picked, not a fifth one.
  const [ladder] = games('ipad-ladder-1');
  assert.deepEqual(ladder.picked.you, ['Politoed', 'Golisopod', 'Rillaboom', 'Basculegion']);
  assert.deepEqual(ladder.picked.opp, ['Blastoise', 'Maushold', 'Indeedee', 'Sneasler']);
});

test('a side shows its leads first, then the others it picked, then the rest of its six', () => {
  const [g] = games('live-1');
  // The team sheet says Indeedee and the battle says Indeedee-F: one Pokémon, shown as it battled.
  assert.deepEqual(names(sixOf(g.leads.you, g.picked.you, g.team)), ['Squawkabilly*', 'Indeedee-F*', 'Armarouge', 'Annihilape', 'Rotom-', 'Sceptile-']);
  // A side whose six were never shown has only those it sent out.
  assert.deepEqual(names(sixOf(g.leads.opp, g.picked.opp, g.preview)), ['Garchomp*', 'Sneasler*', 'Kingambit', 'Delphox']);
  assert.deepEqual(sixOf([], [], []), []);
});

const log = (id, created, gamesOf, more = {}) => ({ id, title: id, state: 'done', created, source: { kind: 'live' }, games: gamesOf, ...more });
const game = (start, winner, opp, more = {}) => ({ start, turns: 5, winner, players: { you: 'nyms', opp }, leads: { you: ['Latios', 'Metagross'], opp: ['Pelipper', 'Kingdra'] }, picked: { you: ['Latios', 'Metagross', 'Milotic'], opp: ['Pelipper', 'Kingdra'] }, team: ['Latios', 'Metagross', 'Volcarona', 'Rillaboom', 'Annihilape', 'Milotic'], preview: [], ...more });

test('a capture of several games is a row for each, newest first, at the time each began', () => {
  const evening = log('evening', '2026-12-27T13:16:00.000Z', [game(60, 'you', 'syuu'), game(1500, 'opp', 'Xablau'), game(2700, null, 'Vitesse766')]);
  const earlier = log('earlier', '2026-12-25T10:00:00.000Z', [game(30, 'you', 'Liam')]);
  const rows = gameRows([earlier, evening]);
  assert.deepEqual(rows.map((r) => [r.id, r.game, r.result, r.at]), [
    ['evening', 2, 'none', '2026-12-27T14:01:00.000Z'], ['evening', 1, 'lost', '2026-12-27T13:41:00.000Z'], ['evening', 0, 'won', '2026-12-27T13:17:00.000Z'], ['earlier', 0, 'won', '2026-12-25T10:00:30.000Z']]);
  assert.deepEqual([rows[0].opp.player, rows[0].you.player, rows[0].of], ['Vitesse766', 'nyms', 3]);
  // A video or a saved file does not say when it was played: its games stand at the time it was added, in their order.
  const video = gameRows([{ ...log('video', '2026-12-26T08:00:00.000Z', [game(60, 'you', 'A'), game(900, 'opp', 'B')]), source: { kind: 'video' } }]);
  assert.deepEqual(video.map((r) => [r.game, r.at]), [[1, '2026-12-26T08:00:00.000Z'], [0, '2026-12-26T08:00:00.000Z']]);
});

test('what cannot be shown as games keeps a row of its own: a running capture first, a failed reading, a log with no battle', () => {
  const rows = gameRows([
    { id: 'broken', state: 'failed', created: '2026-12-23T10:00:00Z', message: 'Reading failed.' },
    { id: 'empty', state: 'done', created: '2026-12-22T10:00:00Z', games: [] },
    { id: 'capture', state: 'live', created: '2026-12-21T10:00:00.000Z', source: { kind: 'live' }, games: [game(60, 'you', 'syuu')] },
    { id: 'reading', state: 'running', created: '2026-12-28T10:00:00Z' },
    log('done', '2026-12-24T10:00:00.000Z', [game(0, 'you', 'Liam')]),
  ]);
  assert.deepEqual(rows.map((r) => [r.id, r.plain ? 'plain' : r.game]), [['capture', 'plain'], ['done', 0], ['broken', 'plain'], ['empty', 'plain'], ['capture', 0]]);
});

test('a name read a letter or two off the name read most often is shown as that name', () => {
  const rows = gameRows([log('a', '2026-12-27T13:00:00.000Z', [game(0, 'you', 'x', { players: { you: 'nyms', opp: 'x' } }), game(600, 'you', 'x', { players: { you: 'nms', opp: 'x' } }), game(1200, 'you', 'x', { players: { you: 'nyms', opp: 'x' } }), game(1800, 'you', 'x', { players: { you: 'Dms', opp: 'x' } }), game(2400, 'you', 'x', { players: { you: null, opp: 'x' } })]),
    log('cast', '2026-12-20T13:00:00.000Z', [game(0, 'you', 'Liam', { players: { you: 'Late', opp: 'Liam' } })])]);
  assert.deepEqual(rows.map((r) => shownName(r, rows)), ['nyms', 'nyms', 'nyms', 'nyms', 'nyms', 'Late']);
  // A name not read is not filled in from another import: a broadcast is not shown as the owner's game.
  const mixed = gameRows([log('mine', '2026-12-27T13:00:00.000Z', [game(0, 'you', 'x', { players: { you: 'nyms', opp: 'x' } })]), log('cast2', '2026-12-20T13:00:00.000Z', [game(0, 'you', 'y', { players: { you: null, opp: 'y' } })])]);
  assert.deepEqual(mixed.map((r) => shownName(r, mixed)), ['nyms', null]);
  // Nothing read anywhere: no name.
  assert.equal(shownName({ you: { player: null } }, [{ you: { player: null } }]), null);
});

test('teams are told by their six, most played first, and named by their first two until a person names them', () => {
  const rain = ['Pelipper', 'Kingdra', 'Kingambit', 'Rillaboom', 'Amoonguss', 'Archaludon'];
  const rows = gameRows([log('a', '2026-12-27T13:00:00.000Z', [game(0, 'you', 'x'), game(600, 'opp', 'y'), game(1200, 'you', 'z', { team: rain }), game(1800, null, 'w', { team: [] })])]);
  const teams = teamsOf(rows);
  assert.deepEqual(teams.map((t) => [t.name, t.games, t.six.length]), [['Latios Metagross', 2, 6], ['Pelipper Kingdra', 1, 6]]);
  // The same six in another order is the same team.
  assert.equal(gameRows([log('b', '2026-12-27T13:00:00.000Z', [game(0, 'you', 'x', { team: [...rain].reverse() })])])[0].you.teamKey, teams[1].key);
});

test('the search and the filters keep the games that fit all of them', () => {
  const rows = gameRows([log('a', '2026-12-27T13:00:00.000Z', [game(0, 'you', 'syuu'), game(600, 'opp', 'Xablau', { preview: ['Pelipper', 'Kingdra', 'Dragonite', 'Rillaboom', 'Archaludon', 'Metagross'] }), game(1200, null, 'Vitesse766', { team: [] })], { stars: ['600'] }),
    { id: 'broken', state: 'failed', created: '2026-12-23T10:00:00Z' }]);
  const kept = (f) => filterRows(rows, f).map((r) => (r.plain ? r.id : r.opp.player));
  assert.deepEqual(kept({}), ['Vitesse766', 'Xablau', 'syuu', 'broken']);
  assert.deepEqual(kept({ text: ' xab ' }), ['Xablau']);
  // A Pokémon on either side, picked or only shown before the game.
  assert.deepEqual(kept({ text: 'dragonite' }), ['Xablau']);
  assert.deepEqual(kept({ text: 'milotic' }), ['Vitesse766', 'Xablau', 'syuu']);
  // In the page's language too: the caller says how a name reads.
  assert.deepEqual(filterRows(rows, { text: '快龍' }, (n) => (n === 'Dragonite' ? '快龍' : n)).map((r) => r.opp.player), ['Xablau']);
  assert.deepEqual(kept({ result: 'won' }), ['syuu']);
  assert.deepEqual(kept({ result: 'none' }), ['Vitesse766']);
  assert.deepEqual(kept({ starred: true }), ['Xablau']);
  assert.deepEqual(kept({ team: teamsOf(rows)[0].key }), ['Xablau', 'syuu']);
  assert.deepEqual(kept({ since: '2026-12-27T13:15:00.000Z' }), ['Vitesse766']);
  assert.deepEqual(kept({ text: 'x', result: 'won' }), []);
});

let server, base, dir;
before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'tracker-games-'));
  server = createApp({ sessionsDir: dir });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { await new Promise((r) => server.close(r)); rmSync(dir, { recursive: true, force: true }); });
const post = (path, body) => fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('a star is kept with the import, for the game it was given to', async () => {
  const made = await (await fetch(`${base}/api/import/file?name=turn-log.jsonl`, { method: 'POST', body: fixture('floette-window2') })).json();
  const key = (g) => String(g.start);
  const listed = async () => (await (await fetch(`${base}/api/logs`)).json()).find((s) => s.id === made.id);
  const before = await listed();
  assert.equal(before.games.length, 3);
  assert.deepEqual(before.stars ?? [], []);
  assert.equal((await post(`/api/logs/${made.id}/star`, { game: key(before.games[1]), on: true })).status, 200);
  assert.equal((await post(`/api/logs/${made.id}/star`, { game: key(before.games[1]), on: true })).status, 200);
  assert.deepEqual((await listed()).stars, [key(before.games[1])]);
  assert.deepEqual(gameRows([await listed()]).map((r) => r.starred), [false, true, false]);
  assert.equal((await post(`/api/logs/${made.id}/star`, { game: key(before.games[1]), on: false })).status, 200);
  assert.deepEqual((await listed()).stars ?? [], []);
  // Not a game of this import, or not a yes or no.
  assert.equal((await post(`/api/logs/${made.id}/star`, { game: 'nope', on: true })).status, 400);
  assert.equal((await post(`/api/logs/${made.id}/star`, { game: key(before.games[0]), on: 'yes' })).status, 400);
  assert.equal((await post('/api/logs/no-such/star', { game: '0', on: true })).status, 404);
});

test('a player\'s name is corrected on one game, or yours on every game of the import', async () => {
  const made = await (await fetch(`${base}/api/import/file?name=turn-log.jsonl`, { method: 'POST', body: fixture('floette-window2') })).json();
  const listed = async () => (await (await fetch(`${base}/api/logs`)).json()).find((s) => s.id === made.id);
  const key = (g) => String(g.start);
  const before = await listed();
  // Their name, on the second game only.
  assert.equal((await post(`/api/logs/${made.id}/players`, { game: key(before.games[1]), side: 'opp', name: '  Rival ' })).status, 200);
  assert.deepEqual((await listed()).games.map((g) => g.players.opp), [before.games[0].players.opp, 'Rival', before.games[2].players.opp]);
  // Your name, on every game of the import.
  assert.equal((await post(`/api/logs/${made.id}/players`, { game: key(before.games[0]), side: 'you', name: 'nyms', all: true })).status, 200);
  const after = await listed();
  assert.deepEqual(after.games.map((g) => g.players.you), ['nyms', 'nyms', 'nyms']);
  // Nothing else of the games moved, and the correction can be undone like any other.
  assert.deepEqual(after.games.map((g) => [g.start, g.turns, g.winner]), before.games.map((g) => [g.start, g.turns, g.winner]));
  assert.equal(after.edited, true);
  // An empty name is a name not read.
  assert.equal((await post(`/api/logs/${made.id}/players`, { game: key(before.games[1]), side: 'opp', name: '' })).status, 200);
  assert.equal((await listed()).games[1].players.opp, null);
  // Not a game of this import, not a side, not a name.
  assert.equal((await post(`/api/logs/${made.id}/players`, { game: 'nope', side: 'opp', name: 'x' })).status, 400);
  assert.equal((await post(`/api/logs/${made.id}/players`, { game: key(before.games[0]), side: 'both', name: 'x' })).status, 400);
  assert.equal((await post(`/api/logs/${made.id}/players`, { game: key(before.games[0]), side: 'opp', name: 'x'.repeat(200) })).status, 400);
  assert.equal((await post('/api/logs/no-such/players', { game: '0', side: 'opp', name: 'x' })).status, 404);
});

test('a saved battle carries when it was played, its stars and its name to where it is opened again', async () => {
  const made = await (await fetch(`${base}/api/import/file?name=turn-log.jsonl`, { method: 'POST', body: fixture('live-1') })).json();
  const listed = async (id) => (await (await fetch(`${base}/api/logs`)).json()).find((s) => s.id === id);
  const first = await listed(made.id);
  await post(`/api/logs/${made.id}/star`, { game: String(first.games[0].start), on: true });
  await post(`/api/logs/${made.id}/name`, { name: 'Friday ladder' });
  const file = await (await fetch(`${base}/api/logs/${made.id}/file`)).json();
  // As if it had been played a week ago as a live capture, on another computer.
  const lines = file.text.split('\n');
  const head = JSON.parse(lines[0]);
  assert.deepEqual([head.type, head.created, head.stars, head.name], ['saved', first.created, [String(first.games[0].start)], 'Friday ladder']);
  lines[0] = JSON.stringify({ ...head, created: '2026-12-25T13:00:00.000Z', played: 'live' });
  const again = await (await fetch(`${base}/api/import/file?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: lines.join('\n') })).json();
  const back = await listed(again.id);
  assert.deepEqual([back.created, back.name, back.stars, back.source.played], ['2026-12-25T13:00:00.000Z', 'Friday ladder', [String(first.games[0].start)], 'live']);
  // The line is the file's own, not a step of the turn log; the game is timed from when it was played.
  const full = await (await fetch(`${base}/api/logs/${again.id}`)).json();
  assert.equal(full.events.some((e) => e.type === 'saved'), false);
  assert.equal(gameRows([back])[0].at, new Date(Date.parse('2026-12-25T13:00:00.000Z') + first.games[0].start * 1000).toISOString());
  // A time that is none is not taken.
  lines[0] = JSON.stringify({ type: 'saved', created: 'yesterday', stars: 'all', name: 7 });
  const odd = await (await fetch(`${base}/api/import/file?name=odd.jsonl`, { method: 'POST', body: lines.join('\n') })).json();
  const kept = await listed(odd.id);
  assert.ok(!Number.isNaN(Date.parse(kept.created)));
  assert.deepEqual([kept.stars ?? [], kept.name ?? null], [[], null]);
});

test('the list is given the picture of every Pokémon by its name', async () => {
  const sprites = await (await fetch(`${base}/api/sprites`)).json();
  assert.equal(typeof sprites.Garchomp, 'string');
  assert.ok(sprites['Indeedee-F']);
});
