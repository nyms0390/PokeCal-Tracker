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
const ctx = loadContext();
const readLog = (path) => readFileSync(path, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

// A saved fixture with some of its on-screen text changed, read again by the parser.
function parseEdited(fixture, edit, args = []) {
  const rows = readFileSync(join(trackerDir, 'fixtures', fixture, 'ocr.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const edited = rows.map((r) => (r.regions ? { ...r, regions: Object.fromEntries(Object.entries(r.regions).map(([k, ls]) =>
    [k, ls.map((l) => ({ ...l, text: edit(l.text, k, r.t) }))])) } : r));
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-tracker-'));
  try {
    const inPath = join(dir, 'ocr.jsonl'), out = join(dir, 'turn-log.jsonl');
    writeFileSync(inPath, edited.map((r) => JSON.stringify(r)).join('\n') + '\n');
    const extra = args.map((a) => (a.file ? (writeFileSync(join(dir, 'team.txt'), a.file), join(dir, 'team.txt')) : a));
    execFileSync(process.execPath, ['parse.mjs', inPath, out, ...extra], { cwd: trackerDir, stdio: 'pipe' });
    return readLog(out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const saved = (fixture) => readLog(join(trackerDir, 'fixtures', fixture, 'turn-log.jsonl'));
const bare = ({ raw, nicknames, video, ...e }) => e;
// Where the game shows a Pokémon's name: battle text, the ability and item banner, the HP plates.
const SHOWN = ['msg', 'ability', 'you_left', 'you_right', 'opp_left', 'opp_right'];
// The iPad ladder fixture with the player's Golisopod (具甲武者) nicknamed. The Mega form name and the Mega Stone
// keep the species.
const golisopodAs = (nick) => (text, region) => (SHOWN.includes(region) ? text.replace(/(?<!超級)具甲武者(?!進化石)/g, nick) : text);

// Nicknames are free text: Chinese, Latin, mixed, one glyph.
for (const nick of ['小蟲隊長', 'Bug', '小蟲A', '蟲']) {
  test(`a nicknamed Pokémon that Mega Evolves is logged under its species: ${nick}`, () => {
    const log = parseEdited('ipad-ladder-1', golisopodAs(nick));
    const want = saved('ipad-ladder-1');
    assert.deepEqual(log.map(bare), want.map(bare));
    assert.deepEqual(log[0].nicknames, { you: { [nick]: 'Golisopod' } });
    assert.ok(!('nicknames' in want[0]));
    assert.ok(log.some((e) => e.type === 'mega' && e.species === 'Golisopod' && e.form === 'Golisopod-Mega'));
  });
}

// Gdańsk broadcast, three games, the opponent (Liam in games 2 and 3) Mega Evolves Floette in games 2 and 3.
const floetteCounts = (log) => {
  const counts = {};
  let game = 0;
  for (const e of log) {
    if (e.type === 'match') game = e.game;
    if (e.side === 'opp' && /^Floette/.test(e.species ?? '')) counts[game] = (counts[game] ?? 0) + 1;
  }
  return counts;
};
const opposing = (from, to) => (text, region) => (region === 'msg' ? text.replaceAll(`opposing ${from}`, `opposing ${to}`)
  : ['opp_left', 'opp_right'].includes(region) && text.trim() === from ? to : text);

test('a nickname learned in one game is used in another game against the same opponent', () => {
  // Game 3's Mega line loses its form name, so only game 2 says who Sparkle is.
  const rename = opposing('Floette', 'Sparkle');
  const log = parseEdited('floette-window2', (text, region, t) => {
    const out = rename(text, region);
    return t >= 966 ? out.replace(/ into Mega Floette!?/, '!').replace(/^Mega Floette!$/, '') : out;
  });
  assert.deepEqual(floetteCounts(log), floetteCounts(saved('floette-window2')));
  assert.deepEqual(log.filter((e) => e.type === 'match').map((m) => m.nicknames), [undefined, { opp: { Sparkle: 'Floette' } }, { opp: { Sparkle: 'Floette' } }]);
});

test('a second nickname one letter away is not taken for the first', () => {
  const a = opposing('Floette', 'Sparkle'), b = opposing('Whimsicott', 'Sparkly');
  const log = parseEdited('floette-window2', (text, region) => b(a(text, region), region));
  assert.deepEqual(floetteCounts(log), floetteCounts(saved('floette-window2')));
  assert.ok(log.filter((e) => e.type === 'match').every((m) => !m.nicknames?.opp?.Sparkly));
});

test("one opponent's nickname is not carried to another opponent's game", () => {
  // live-2 is a ladder session: game 2 (from 767 s) is against someone else. Game 1's opponent Mega Evolves a
  // Salamence called 小龍; game 2's opponent has a Gholdengo called 小龍.
  const log = parseEdited('live-2', (text, region, t) => (!SHOWN.includes(region) ? text
    : t < 767 ? text.replace(/(?<!超級)暴飛龍(?!進化石)/g, '小龍') : text.replaceAll('賽富豪', '小龍')));
  const second = log.findIndex((e) => e.type === 'match' && e.game === 2);
  assert.deepEqual(log[0].nicknames, { opp: { 小龍: 'Salamence' } });
  assert.equal(log[second].nicknames, undefined);
  assert.ok(!log.slice(second).some((e) => /^Salamence/.test(e.species ?? '')));
});

test('a nickname is not carried between games against two different named opponents', () => {
  // Game 3 is now against Noah, whose Sparkle never says what it is.
  const rename = opposing('Floette', 'Sparkle');
  const log = parseEdited('floette-window2', (text, region, t) => {
    const out = rename(text, region);
    return t >= 966 ? out.replaceAll('Liam', 'Noah').replace(/ into Mega Floette!?/, '!').replace(/^Mega Floette!$/, '') : out;
  });
  const matches = log.filter((e) => e.type === 'match');
  assert.deepEqual(matches.map((m) => m.players.opp), [null, 'Liam', 'Noah']);
  assert.deepEqual(matches.map((m) => m.nicknames), [undefined, { opp: { Sparkle: 'Floette' } }, undefined]);
  // Game 3's Sparkle stays as read (its send-out line, which this test leaves alone, still says Floette).
  assert.ok(log.slice(log.indexOf(matches[2])).some((e) => e.side === 'opp' && e.species === 'Sparkle'));
});

test('a team paste that names a form logs the same species and Mega form as the text alone', () => {
  // The broadcast's own Floette, shown as Flo, with the paste calling it by its catalog form.
  const own = (text, region) => (region === 'msg' ? text.replace(/^(Go! )?Flo(?:e)?tte(?! has Mega Evolved into)/, '$1Flo').replace(/^Flo(?:e)?tte has/, 'Flo has')
    : ['you_left', 'you_right'].includes(region) && /^Flo(?:e)?tte$/.test(text.trim()) ? 'Flo' : text);
  const log = parseEdited('floette-window2', own, ['--team', { file: 'Flo (Floette-Eternal) @ Floettite\nAbility: Flower Veil\n- Protect\n' }]);
  assert.ok(log.some((m) => m.nicknames?.you?.Flo === 'Floette'));
  assert.ok(!log.some((e) => /Eternal/.test(`${e.species} ${e.form} ${e.in} ${e.out}`)));
});

test('a paste header that repeats the species or its base species is not a nickname', () => {
  const paste = 'Floette (Floette-Eternal) @ Floettite\nAbility: Flower Veil\n- Protect\n';
  const log = parseEdited('floette-window2', (text) => text, ['--team', { file: paste }]);
  assert.ok(log.filter((e) => e.type === 'match').every((m) => !m.nicknames));
  const game = log.slice(log.findIndex((e) => e.type === 'match' && e.game === 2), log.findIndex((e) => e.type === 'match' && e.game === 3));
  const text = formatReview(reviewLog(ctx, game, { teamPaste: paste }));
  assert.doesNotMatch(text, /Read without the team/);
  assert.equal(text, formatReview(reviewLog(ctx, game, { teamPaste: paste.replace('Floette (Floette-Eternal)', 'Floette-Eternal') })));
});

test('run-track.mjs refuses a --team with no file before reading the video', () => {
  assert.throws(() => execFileSync(process.execPath, ['run-track.mjs', 'no-such-video.mp4', join(tmpdir(), 'pokecal-none'), '--team'], { cwd: trackerDir, stdio: 'pipe' }),
    (err) => /--team needs a team paste file/.test(String(err.stderr)));
});

// The same fixture with the player's Politoed (蚊香蛙皇) nicknamed. It never Mega Evolves: only the team says who it is.
const politoedAs = (nick) => (text, region) => (SHOWN.includes(region) ? text.replaceAll('蚊香蛙皇', nick) : text);
const TEAM = '呱呱 (Politoed) (M) @ Sitrus Berry\nAbility: Drizzle\nSPs: 32 HP / 12 Def / 22 SpA\nModest Nature\n- Protect\n';

test('the reader given the team (--team) logs a nickname from its header under the species', () => {
  const log = parseEdited('ipad-ladder-1', politoedAs('呱呱'), ['--team', { file: TEAM }]);
  assert.deepEqual(log.map(bare), saved('ipad-ladder-1').map(bare));
  assert.deepEqual(log[0].nicknames, { you: { 呱呱: 'Politoed' } });
});

// M-20261221-01: a paste saved on Windows has CRLF line ends.
test('a team paste with Windows line ends names the nickname just the same', () => {
  const log = parseEdited('ipad-ladder-1', politoedAs('呱呱'), ['--team', { file: TEAM.replaceAll('\n', '\r\n') }]);
  assert.deepEqual(log.map(bare), saved('ipad-ladder-1').map(bare));
  assert.deepEqual(log[0].nicknames, { you: { 呱呱: 'Politoed' } });
});

// M-20261221-01: a nickname that is another species' name. The Mega line still says what the Pokémon is.
test('a nickname that is the name of another species is logged as what its Mega line says', () => {
  const log = parseEdited('ipad-ladder-1', golisopodAs('皮卡丘'));
  assert.deepEqual(log.map(bare), saved('ipad-ladder-1').map(bare));
  assert.deepEqual(log[0].nicknames, { you: { 皮卡丘: 'Golisopod' } });
  assert.ok(!log.some((e) => /Pikachu/.test(JSON.stringify(bare(e)))));
});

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
  assert.deepEqual(review.unidentified, [{ side: 'you', name: '呱呱', readings: 1, reason: 'name' }]);
  const text = formatReview(review);
  assert.match(text, /## Not identified/);
  assert.match(text, /your 呱呱/);
  assert.match(text, /呱呱 \(Species\) @ Item/);
  assert.doesNotMatch(formatReview(reviewLog(ctx, nicknamedLog('Politoed'), { teamPaste: `Politoed @ ${SET}` })), /Not identified/);
});

test('a log read without the team says so when review is given the nickname, since its lineups and HP are missing', () => {
  const log = parseEdited('ipad-ladder-1', politoedAs('呱呱'));
  assert.ok(log.some((e) => e.species === '呱呱'));
  const text = formatReview(reviewLog(ctx, log, { teamPaste: TEAM }));
  assert.match(text, /呱呱 \(Politoed\)/);
  assert.match(text, /--team/);
  const withTeam = parseEdited('ipad-ladder-1', politoedAs('呱呱'), ['--team', { file: TEAM }]);
  assert.doesNotMatch(formatReview(reviewLog(ctx, withTeam, { teamPaste: TEAM })), /Read without the team/);
});

test('a Mega the log could not tell apart (Raichu X or Y) is listed as such, not as an unknown name', () => {
  // As logged when the line that names the Mega Stone was missed.
  const log = JSON.parse(JSON.stringify(readLog(join(trackerDir, 'fixtures', 'live-2', 'turn-log.jsonl'))).replaceAll('Raichu-Mega-Y', 'Raichu-Mega'));
  const review = reviewLog(ctx, log.slice(log.findIndex((e) => e.type === 'match' && e.game === 2)));
  assert.deepEqual(review.unidentified, [{ side: 'opp', name: 'Raichu-Mega', readings: 1, reason: 'form' }]);
  assert.match(formatReview(review), /Raichu-Mega \(1 reading\): the log does not say which of its Mega forms/);
});

test('review reads a team paste with Windows line ends like any other', () => {
  const crlf = (text) => text.replaceAll('\n', '\r\n');
  const byNick = reviewLog(ctx, nicknamedLog('呱呱'), { teamPaste: crlf(`呱呱 (Politoed) (M) @ ${SET}`) });
  const plain = reviewLog(ctx, nicknamedLog('呱呱'), { teamPaste: `呱呱 (Politoed) (M) @ ${SET}` });
  assert.deepEqual(byNick.unidentified, []);
  assert.equal(byNick.verdicts[0].checks[0].assumed, false);
  assert.equal(byNick.verdicts[0].fitting.length, plain.verdicts[0].fitting.length);
  assert.deepEqual(byNick.own.map((o) => [o.species, o.source]), plain.own.map((o) => [o.species, o.source]));
});
