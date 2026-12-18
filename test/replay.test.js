// Replays the battle tracker's saved OCR fixtures through parse.mjs and
// checks the turn log matches the saved one, so parser changes show up as diffs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const trackerDir = fileURLToPath(new URL('../', import.meta.url));

function readLog(path) {
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).map((line) => {
    const event = JSON.parse(line);
    delete event.video;
    return event;
  });
}

for (const fixture of ['live-1', 'ipad-ladder-1', 'floette-window2', 'live-2']) {
  test(`tracker parse matches the saved turn log: ${fixture}`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'pokecal-tracker-'));
    try {
      const out = join(dir, 'turn-log.jsonl');
      execFileSync(process.execPath, ['parse.mjs', join('fixtures', fixture, 'ocr.jsonl'), out], { cwd: trackerDir, stdio: 'pipe' });
      assert.deepEqual(readLog(out), readLog(join(trackerDir, 'fixtures', fixture, 'turn-log.jsonl')));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

// live-2: a ladder session captured live (two matches). The owner forfeited the first; the opponent forfeited the second.
test("a live session splits into one log per match, ending on forfeits", () => {
  const log = readLog(join(trackerDir, 'fixtures', 'live-2', 'turn-log.jsonl'));
  const matches = log.filter((e) => e.type === 'match');
  const ends = log.filter((e) => e.type === 'end');
  assert.deepEqual(matches.map((m) => [m.game, m.players.you]), [[1, 'nyms'], [2, 'nyms']]);
  assert.equal(matches[1].players.opp, 'Sannoke');
  assert.deepEqual(ends.map((e) => [e.winner, e.forfeit]), [['opp', true], ['you', true]]);
  // Turns restart in each match and start after the leads are sent out.
  const turnsPerGame = matches.map((m, i) => log.slice(log.indexOf(m), matches[i + 1] ? log.indexOf(matches[i + 1]) : undefined).filter((e) => e.type === 'turn').map((e) => e.n));
  assert.deepEqual(turnsPerGame, [[1], [1, 2, 3, 4]]);
  // Head Smash settles 風速狗 as Arcanine-Hisui; 生命被削減 is Life Orb, 反作用力 is recoil.
  assert.ok(log.some((e) => e.type === 'move' && e.move === 'Head Smash' && e.species === 'Arcanine-Hisui'));
  assert.ok(!log.some((e) => e.species === 'Arcanine' || e.in === 'Arcanine'));
  assert.ok(log.some((e) => e.type === 'hp' && e.species === 'Gholdengo' && e.cause === 'item' && e.item === 'Life Orb'));
  assert.ok(log.some((e) => e.type === 'hp' && e.species === 'Salamence-Mega' && e.cause === 'recoil'));
  // Malamar set Trick Room on turn 1, so turns 2-4 run under it with 4, 3 and 2 turns left.
  const game2Turns = log.filter((e) => e.type === 'turn').slice(1);
  assert.deepEqual(game2Turns.map((e) => [e.n, e.field.trickRoom ?? false, e.field.trickRoomTurns]), [[1, false, undefined], [2, true, 4], [3, true, 3], [4, true, 2]]);
});

// M-20261217-01: live.mjs used to crash when the output folder did not exist, and a replay
// reported "latency" from its sped-up clock.
test('a live replay creates its output folder and records no latency', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-tracker-'));
  try {
    const out = join(dir, 'new', 'folder');
    execFileSync(process.execPath, ['live.mjs', '--replay', join('fixtures', 'live-1', 'ocr.jsonl'), out, '--speed', '1000', '--quiet'], { cwd: trackerDir, stdio: 'pipe' });
    assert.deepEqual(readLog(join(out, 'turn-log.jsonl')), readLog(join(trackerDir, 'fixtures', 'live-1', 'turn-log.jsonl')));
    const stats = JSON.parse(readFileSync(join(out, 'live-stats.json'), 'utf8'));
    assert.deepEqual(stats.samples, {});
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// M-20261217-02: an edited broadcast cuts from a game's last turn straight to the next game's leads, with
// no result line. Gdańsk games 2 and 3 with the result line and the desk segment between them cut out.
test('a broadcast cut straight from one game to the next still splits the games', () => {
  const rows = readFileSync(join(trackerDir, 'fixtures', 'floette-window2', 'ocr.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const cut = rows.filter((r) => r.profile || r.t <= 896 || r.t >= 966).map((r) => (r.t >= 966 ? { ...r, t: +(r.t - 66).toFixed(2) } : r));
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-tracker-'));
  try {
    const inPath = join(dir, 'ocr.jsonl'), out = join(dir, 'turn-log.jsonl');
    writeFileSync(inPath, cut.map((r) => JSON.stringify(r)).join('\n') + '\n');
    execFileSync(process.execPath, ['parse.mjs', inPath, out], { cwd: trackerDir, stdio: 'pipe' });
    const log = readLog(out);
    assert.deepEqual(log.filter((e) => e.type === 'match').map((m) => m.game), [1, 2, 3]);
    const game3 = log.slice(log.findIndex((e) => e.type === 'match' && e.game === 3));
    assert.equal(game3.find((e) => e.type === 'turn').n, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// R-20261218-02: one side replacing two fainted Pokémon announces both in one leads-style line. That repeat of
// its leads, after choose screens but with no leads line from the other side, must not cut the game in two.
// Gdańsk game 2 with Liam's leads line repeated at 700 s, during the turn's choose screens.
test('a double replacement mid-game does not start a new game', () => {
  const rows = readFileSync(join(trackerDir, 'fixtures', 'floette-window2', 'ocr.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const leads = rows.find((r) => r.t === 460.75).regions.msg;
  const edited = rows.map((r) => (r.t === 700 ? { ...r, regions: { ...r.regions, msg: leads } } : r));
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-tracker-'));
  try {
    const inPath = join(dir, 'ocr.jsonl'), out = join(dir, 'turn-log.jsonl');
    writeFileSync(inPath, edited.map((r) => JSON.stringify(r)).join('\n') + '\n');
    execFileSync(process.execPath, ['parse.mjs', inPath, out], { cwd: trackerDir, stdio: 'pipe' });
    const log = readLog(out);
    assert.deepEqual(log.filter((e) => e.type === 'match').map((m) => m.game), [1, 2, 3]);
    const game2 = log.slice(log.findIndex((e) => e.type === 'match' && e.game === 2), log.findIndex((e) => e.type === 'match' && e.game === 3));
    assert.deepEqual(game2.filter((e) => e.type === 'turn').map((e) => e.n), [1, 2, 3, 4, 5, 6, 7]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// One splitter for every source: with the result line and the last faint cut out, nothing says game 2 ended,
// but both sides sending out leads after turns were played still starts game 3.
test('both sides sending out leads again starts a game even with no end line', () => {
  const rows = readFileSync(join(trackerDir, 'fixtures', 'floette-window2', 'ocr.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const cut = rows.filter((r) => r.profile || r.t <= 889 || r.t >= 966).map((r) => (r.t >= 966 ? { ...r, t: +(r.t - 72).toFixed(2) } : r));
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-tracker-'));
  try {
    const inPath = join(dir, 'ocr.jsonl'), out = join(dir, 'turn-log.jsonl');
    writeFileSync(inPath, cut.map((r) => JSON.stringify(r)).join('\n') + '\n');
    execFileSync(process.execPath, ['parse.mjs', inPath, out], { cwd: trackerDir, stdio: 'pipe' });
    const log = readLog(out);
    assert.deepEqual(log.filter((e) => e.type === 'match').map((m) => m.game), [1, 2, 3]);
    assert.ok(!log.some((e) => e.type === 'end' && e.t > 880 && e.t < 900));
    const game3 = log.slice(log.findIndex((e) => e.type === 'match' && e.game === 3));
    assert.deepEqual(game3.filter((e) => e.type === 'turn').map((e) => e.n), [1, 2, 3, 4, 5, 6]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Manual fixes: --split starts a game the splitter missed, --join merges one it shouldn't have started.
test('--split and --join fix the game split by hand', () => {
  const run = (rows, ...flags) => {
    const dir = mkdtempSync(join(tmpdir(), 'pokecal-tracker-'));
    try {
      const inPath = join(dir, 'ocr.jsonl'), out = join(dir, 'turn-log.jsonl');
      writeFileSync(inPath, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
      execFileSync(process.execPath, ['parse.mjs', inPath, out, ...flags], { cwd: trackerDir, stdio: 'pipe' });
      const log = readLog(out);
      const matches = log.filter((e) => e.type === 'match');
      return matches.map((m, i) => log.slice(log.indexOf(m), matches[i + 1] ? log.indexOf(matches[i + 1]) : undefined).filter((e) => e.type === 'turn').map((e) => e.n));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  // Gdańsk with game 2's leads line repeated at 700 s stays 3 games; --split 700 cuts game 2 there.
  const gdansk = readFileSync(join(trackerDir, 'fixtures', 'floette-window2', 'ocr.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const leads = gdansk.find((r) => r.t === 460.75).regions.msg;
  const repeated = gdansk.map((r) => (r.t === 700 ? { ...r, regions: { ...r.regions, msg: leads } } : r));
  assert.equal(run(repeated).length, 3);
  assert.equal(run(repeated, '--split', '700').length, 4);
  // live-2 without its result lines is one match (the iPad view shows only the opponent's leads line);
  // --split 833 splits it where the second match starts, and --join 833 on the saved fixture merges it again.
  const live2 = readFileSync(join(trackerDir, 'fixtures', 'live-2', 'ocr.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const blanked = live2.map((r) => (r.regions?.msg?.some((m) => /投降|打敗了|成功戰勝/.test(m.text)) ? { ...r, regions: { ...r.regions, msg: [] } } : r));
  assert.equal(run(blanked).length, 1);
  assert.deepEqual(run(blanked, '--split', '833'), [[1], [1, 2, 3, 4]]);
  assert.equal(run(live2).length, 2);
  assert.equal(run(live2, '--join', '833').length, 1);
});
