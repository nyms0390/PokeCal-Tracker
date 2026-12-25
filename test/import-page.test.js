// The Import page: what a pasted line or a dropped file is taken as, what a battle in the list is called, and
// the name a person gives one. Pure rules (ui/import-model.mjs, ui/sessions.mjs) and the server over HTTP.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../ui/server.mjs';
import { parseLines, summarize } from '../ui/sessions.mjs';
import { battlesOf, fileKind, sidesOf, sourceOf } from '../ui/import-model.mjs';

const fixture = (name) => readFileSync(new URL(`../fixtures/${name}/turn-log.jsonl`, import.meta.url), 'utf8');

test('one line takes a path or a YouTube link, and says which it is', () => {
  assert.deepEqual(sourceOf('  https://www.youtube.com/watch?v=abc  '), { kind: 'link', value: 'https://www.youtube.com/watch?v=abc' });
  assert.deepEqual(sourceOf('youtu.be/abc'), { kind: 'link', value: 'youtu.be/abc' });
  assert.deepEqual(sourceOf('www.youtube.com/watch?v=abc'), { kind: 'link', value: 'www.youtube.com/watch?v=abc' });
  assert.deepEqual(sourceOf('~/Videos/match.mp4'), { kind: 'path', value: '~/Videos/match.mp4' });
  assert.deepEqual(sourceOf('C:\\Videos\\match.mp4'), { kind: 'path', value: 'C:\\Videos\\match.mp4' });
  assert.deepEqual(sourceOf('/Users/me/youtube.com/match.mp4'), { kind: 'path', value: '/Users/me/youtube.com/match.mp4' });
  assert.equal(sourceOf('   '), null);
});

test('a dropped file is told by how it starts, then by what it says it is', () => {
  // A saved turn log or OCR file is lines of JSON, under any name.
  for (const [name, head] of [['turn-log.jsonl', '{"type":"match"'], ['battle.log', '\ufeff {"t":1'], ['turn-log', '{'], ['clip.mp4', '{"type":"turn"']]) assert.equal(fileKind({ name, type: '', head }), 'log', name);
  // A video by its type or its ending, whatever ending that is.
  for (const [name, type] of [['match.mp4', 'video/mp4'], ['clip.3gp', 'video/3gpp'], ['big.ogv', 'video/ogg'], ['window2.ts', ''], ['a.MKV', ''], ['a.mov', '']]) assert.equal(fileKind({ name, type, head: '\u0000\u0000\u0000 ftyp' }), 'video', name);
  // A file named like a saved one goes to the reader of saved files, which says what is wrong with it.
  for (const name of ['empty.jsonl', 'notes.txt', 'log.json']) assert.equal(fileKind({ name, type: 'text/plain', head: 'hello' }), 'log', name);
  // Anything else is neither, and is not sent anywhere (review M-20261225-08: a picture was read as a recording).
  for (const [name, type] of [['photo.png', 'image/png'], ['archive.zip', 'application/zip'], ['log.jsonl.gz', 'application/gzip'], ['recording', '']]) assert.equal(fileKind({ name, type, head: 'PK\u0003\u0004' }), null, name);
});

test('the list is told each game\'s players and the two Pokémon each side led with', () => {
  const own = summarize(parseLines(fixture('live-1')));
  assert.deepEqual(own.map((g) => [g.players, g.leads]), [[{ you: 'nyms', opp: null }, { you: ['Squawkabilly', 'Indeedee-F'], opp: ['Garchomp', 'Sneasler'] }]]);
  const broadcast = summarize(parseLines(fixture('floette-window2')));
  assert.deepEqual(broadcast[0].leads, { you: ['Floette', 'Sneasler'], opp: ['Whimsicott', 'Glimmora'] });
  assert.equal(broadcast.length, 3);
});

test('a side goes by its player, and by its leads when no name was read', () => {
  const games = [
    { players: { you: null, opp: null }, leads: { you: [], opp: [] } },
    { players: { you: null, opp: 'Liam' }, leads: { you: ['Floette', 'Sneasler'], opp: ['Whimsicott', 'Glimmora'] } },
    { players: { you: 'Late', opp: 'Liam' }, leads: { you: ['Incineroar', 'Sneasler'], opp: ['Garchomp', 'Glimmora'] } },
  ];
  assert.deepEqual(sidesOf(games), { you: { player: 'Late', leads: ['Floette', 'Sneasler'] }, opp: { player: 'Liam', leads: ['Whimsicott', 'Glimmora'] } });
  assert.equal(sidesOf([{ players: { you: null, opp: null }, leads: { you: [], opp: [] } }]), null);
  assert.equal(sidesOf([]), null);
  // one capture can hold a ladder session: several opponents are not called by one of them
  const session = ['Ann', null, 'Bo', 'Ann'].map((opp) => ({ players: { you: 'nyms', opp }, leads: { you: ['Rotom', 'Sceptile'], opp: ['Garchomp', 'Sneasler'] } }));
  assert.deepEqual(sidesOf(session), { you: { player: 'nyms', leads: ['Rotom', 'Sceptile'] }, opp: { player: null, players: 2, leads: ['Garchomp', 'Sneasler'] } });
  // one player whose name was read in two spellings is one player
  assert.equal(sidesOf([{ players: { you: 'nyms', opp: 'Liam' } }, { players: { you: 'NYMS', opp: 'liam ' } }]).opp.player, 'Liam');
  // a log from before this change has neither
  assert.equal(sidesOf([{ turns: 3 }]), null);
});

let server, base, sessionsDir;
before(async () => {
  sessionsDir = mkdtempSync(join(tmpdir(), 'pokecal-import-'));
  server = createApp({ sessionsDir });
  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await new Promise((res) => server.close(res));
  rmSync(sessionsDir, { recursive: true, force: true });
});
const json = (body) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('a battle can be given a name, which the list and the Battle page get, and lose it again', async () => {
  const { id, title } = await (await fetch(`${base}/api/import/file?name=gdansk.jsonl`, { method: 'POST', body: fixture('floette-window2') })).json();
  const named = await fetch(`${base}/api/logs/${id}/name`, json({ name: '  Gdańsk   final ' }));
  assert.equal(named.status, 200);
  assert.equal((await named.json()).name, 'Gdańsk final');
  const [listed] = await (await fetch(`${base}/api/logs`)).json();
  assert.deepEqual([listed.name, listed.title], ['Gdańsk final', title]);
  assert.equal((await (await fetch(`${base}/api/logs/${id}`)).json()).name, 'Gdańsk final');

  assert.equal((await fetch(`${base}/api/logs/${id}/name`, json({ name: 'x'.repeat(121) }))).status, 400);
  assert.equal((await fetch(`${base}/api/logs/${id}/name`, json({ name: 7 }))).status, 400);
  assert.equal((await fetch(`${base}/api/logs/nothing-here/name`, json({ name: 'a' }))).status, 404);
  assert.equal((await (await fetch(`${base}/api/logs`)).json())[0].name, 'Gdańsk final');

  const cleared = await (await fetch(`${base}/api/logs/${id}/name`, json({ name: ' ' }))).json();
  assert.equal(cleared.name, undefined);
  assert.equal(cleared.title, title);
});

test('the server serves every file a page\'s script loads, and the files those load', async () => {
  const seen = new Set(), wait = ['import.js', 'replay.js'];
  while (wait.length) {
    const file = wait.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const res = await fetch(`${base}/${file}`);
    assert.equal(res.status, 200, file);
    for (const m of (await res.text()).matchAll(/^import [^'\n]*'\.\/([^']+)';$/gm)) wait.push(m[1]);
  }
  for (const file of ['import-model.mjs', 'battles.js']) assert.ok(seen.has(file), file);
});

test('the Battles list holds what can be opened or has failed, a running capture first', () => {
  const log = (id, state, created) => ({ id, state, created });
  const logs = [log('old', 'done', '2026-12-22T10:00:00Z'), log('reading', 'running', '2026-12-25T10:00:00Z'), log('new', 'done', '2026-12-24T10:00:00Z'), log('broken', 'failed', '2026-12-23T10:00:00Z'), log('capture', 'live', '2026-12-21T10:00:00Z'), log('fetching', 'downloading', '2026-12-25T11:00:00Z')];
  assert.deepEqual(battlesOf(logs).map((s) => s.id), ['capture', 'new', 'broken', 'old']);
  assert.deepEqual(battlesOf([]), []);
});
