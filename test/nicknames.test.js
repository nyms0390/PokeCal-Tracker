// Nicknames (M-20261220-03): battle text and HP plates show a Pokémon's nickname, which says nothing about its
// species. The reader learns the species where the game states it (the Mega Evolution line names the form) and
// review learns it from a team paste header ("Nickname (Species) @ Item").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatReview, loadContext, reviewLog } from '../review.mjs';

const trackerDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const readLog = (path) => readFileSync(path, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

// The iPad ladder fixture with the player's Golisopod (具甲武者) nicknamed everywhere the game would show the
// nickname: battle text, ability banner and HP plates. The Mega form name and the Mega Stone keep the species.
function parseWithNickname(nick) {
  const rename = (text) => text.replace(/(?<!超級)具甲武者(?!進化石)/g, nick);
  const rows = readFileSync(join(trackerDir, 'fixtures', 'ipad-ladder-1', 'ocr.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const edited = rows.map((r) => (r.regions ? { ...r, regions: Object.fromEntries(Object.entries(r.regions).map(([k, ls]) =>
    [k, ['msg', 'ability', 'you_left', 'you_right'].includes(k) ? ls.map((l) => ({ ...l, text: rename(l.text) })) : ls])) } : r));
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-tracker-'));
  try {
    const inPath = join(dir, 'ocr.jsonl'), out = join(dir, 'turn-log.jsonl');
    writeFileSync(inPath, edited.map((r) => JSON.stringify(r)).join('\n') + '\n');
    execFileSync(process.execPath, ['parse.mjs', inPath, out], { cwd: trackerDir, stdio: 'pipe' });
    return readLog(out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a nicknamed Pokémon that Mega Evolves is logged under its species, with the nickname on the game line', () => {
  const nick = '小蟲隊長';
  const log = parseWithNickname(nick);
  const want = readLog(join(trackerDir, 'fixtures', 'ipad-ladder-1', 'turn-log.jsonl'));
  const bare = ({ raw, nicknames, video, ...e }) => e;
  assert.deepEqual(log.map(bare), want.map(bare));
  assert.deepEqual(log[0].nicknames, { you: { [nick]: 'Golisopod' } });
  assert.ok(!('nicknames' in want[0]));
  assert.ok(log.some((e) => e.type === 'mega' && e.species === 'Golisopod' && e.form === 'Golisopod-Mega'));
});

const ctx = loadContext();
const event = (e) => ({ conf: 'sure', ...e });
const SET = 'Sitrus Berry\nAbility: Drizzle\nSPs: 32 HP / 12 Def / 22 SpA\nModest Nature\n- Protect\n';
const nicknamedLog = (name) => [
  event({ type: 'match', players: { you: 'me', opp: 'them' }, yourTeam: 'Politoed @ Sitrus Berry' }),
  event({ type: 'turn', n: 2, field: { weather: 'rain' }, active: {
    you: { left: { species: name, hp: { cur: 197, max: 197 } } },
    opp: { left: { species: 'Blastoise', hp: { pct: 100 } } },
  } }),
  event({ type: 'stat', side: 'opp', slot: 'left', species: 'Blastoise', stages: { def: -1, spd: -1, atk: 2, spa: 2, spe: 2 } }),
  event({ type: 'mega', side: 'opp', slot: 'left', species: 'Blastoise', form: 'Blastoise-Mega' }),
  event({ type: 'move', side: 'opp', slot: 'left', species: 'Blastoise-Mega', move: 'Water Spout', targets: ['you.left', 'you.right'] }),
  event({ type: 'hp', side: 'you', slot: 'left', species: name, from: 197, to: 22, unit: 'hp', cause: 'move', effect: 'resisted' }),
];

test('a team paste header "Nickname (Species)" lets review check a Pokémon the log only knows by nickname', () => {
  const byName = reviewLog(ctx, nicknamedLog('Politoed'), { teamPaste: `Politoed @ ${SET}` });
  const byNick = reviewLog(ctx, nicknamedLog('呱呱'), { teamPaste: `呱呱 (Politoed) (M) @ ${SET}` });
  const blastoise = byNick.verdicts.find((v) => v.species === 'Blastoise-Mega');
  assert.ok(blastoise, 'the hit on the nicknamed Pokémon is checked');
  assert.equal(blastoise.checks[0].assumed, false);
  assert.equal(blastoise.fitting.length, byName.verdicts[0].fitting.length);
  assert.deepEqual(byNick.unidentified, []);
});

test('review says which names it could not identify instead of skipping them quietly', () => {
  const review = reviewLog(ctx, nicknamedLog('呱呱'), { teamPaste: `Politoed @ ${SET}` });
  assert.deepEqual(review.unidentified, [{ side: 'you', name: '呱呱', readings: 1 }]);
  const text = formatReview(review);
  assert.match(text, /## Not identified/);
  assert.match(text, /your 呱呱/);
  assert.match(text, /呱呱 \(Species\) @ Item/);
  assert.doesNotMatch(formatReview(reviewLog(ctx, nicknamedLog('Politoed'), { teamPaste: `Politoed @ ${SET}` })), /Not identified/);
});
