// The pictures of held items (ui/item-pictures.mjs) and what the Battle page needs to draw Your team with them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../ui/server.mjs';
import { itemPicture } from '../ui/item-pictures.mjs';
import { POKECAL_DIR } from '../pokecal.mjs';

test('every item of the catalog has a picture, each its own', () => {
  const json = JSON.parse(readFileSync(join(POKECAL_DIR, 'public/web/items.json'), 'utf8'));
  const names = (Array.isArray(json) ? json : Object.values(json)[0]).map((i) => i.name);
  assert.deepEqual(names.filter((n) => !itemPicture(n)), [], 'these show only a letter: add them to ui/item-pictures.mjs');
  assert.equal(new Set(names.map(itemPicture)).size, names.length);
  assert.equal(itemPicture('Master Ball'), null);
  assert.equal(itemPicture('constructor'), null);
});

test('the page gets the sprite of every Pokémon on your team, sent out or not, and the address of its items', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-team-pictures-'));
  const server = createApp({ sessionsDir: dir });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    mkdirSync(join(dir, 'g'));
    writeFileSync(join(dir, 'g', 'session.json'), JSON.stringify({ id: 'g', title: 'g', source: { kind: 'video' }, created: new Date().toISOString() }));
    const events = [
      { type: 'match', schema: 1, profile: 'ipad-zh', game: 1, t: 1, yourTeam: 'Latios @ Focus Sash\n\nBubbles (Milotic) @ Leftovers\n\nNot a Pokémon @ Leftovers' },
      { type: 'turn', turn: 1, t: 2, active: { you: { left: { species: 'Milotic' } } } },
    ];
    writeFileSync(join(dir, 'g', 'turn-log.jsonl'), events.map((e) => `${JSON.stringify(e)}\n`).join(''));
    const log = await (await fetch(`${base}/api/logs/g`)).json();
    assert.deepEqual(Object.entries(log.pokemon).map(([name, info]) => [name, info.spriteId]).sort(), [['Latios', 'latios'], ['Milotic', 'milotic']]);
    assert.match(await (await fetch(`${base}/item-pictures.mjs`)).text(), /export function itemPicture/);
  } finally { server.closeAllConnections?.(); server.close(); rmSync(dir, { recursive: true, force: true }); }
});
