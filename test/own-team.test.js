// Your own team from the game's team sheet (player view, zh-TW): finding its two tabs in a frame, reading the nature
// arrows, turning the tabs' text into a paste with exact stat points, the parser putting it on each game, and the
// review using it as it would --team.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadProfile } from '../reader/gates.mjs';
import { menuAt, readTeamTab, TEAM_SCREEN, teamArea, teamTab } from '../reader/team-screen.mjs';
import { buildLibrary } from '../reader/icons.mjs';
import { teamIn } from '../reader/locate.mjs';
import { SheetGate } from '../reader/sheet.mjs';
import { loadLexicon, speciesName } from '../lexicon.mjs';
import { teamCards, teamPaste, teamsFromReads } from '../own-team.mjs';
import { calculateStat } from 'pokecal/src/engine/stats.js';
import { formatReview, loadContext, reviewLog } from '../review.mjs';

const trackerDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const lex = loadLexicon();
const ctx = loadContext();
const readLog = (path) => readFileSync(path, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

// ---------- the tabs in a frame ----------
const LIME = [174, 231, 0], LAVENDER = [146, 160, 230], BODY = [70, 60, 200];
// A dark frame with the tab bar and the six card bodies painted where the game draws them.
function frameWith({ tab = 'ability', width = 1280, height = 720, cards = 6, arrows = [] } = {}) {
  const data = new Uint8Array(width * height * 3).fill(20);
  const k = width / 1280;
  const paint = ([x, y, w, h], rgb) => {
    for (let j = Math.floor(y * k); j < Math.ceil((y + h) * k); j++) for (let i = Math.floor(x * k); i < Math.ceil((x + w) * k); i++) data.set(rgb, (j * width + i) * 3);
  };
  if (tab) {
    // A tab is about 247 × 29, around the patch the reader looks at.
    paint([403, 134, 247, 29], tab === 'ability' ? LIME : LAVENDER);
    paint([650, 134, 225, 29], tab === 'status' ? LIME : LAVENDER);
  }
  const origins = TEAM_SCREEN.rows.flatMap((y) => TEAM_SCREEN.cols.map((x) => [x, y]));
  // A card is 497 × 126, as locate.test.js paints it: the menu is found by its cards' borders.
  origins.slice(0, cards).forEach(([x, y]) => paint([x, y, 497, 126], BODY));
  // An arrow: a small pink (▲) or blue (▼) mark in a stat's arrow box.
  for (const { card, stat, dir } of arrows) {
    const [col, row] = TEAM_SCREEN.stats[stat];
    const [x, y] = origins[card];
    paint([x + TEAM_SCREEN.arrow[col][0] + 8, y + TEAM_SCREEN.statRows[row] + 8, 8, 8], dir === 'up' ? [240, 150, 200] : [90, 200, 230]);
  }
  return { data, width, height };
}

test('the team sheet is found on either tab, at any frame size, only with all six cards drawn', () => {
  assert.equal(teamTab(frameWith({ tab: 'ability' })), 'ability');
  assert.equal(teamTab(frameWith({ tab: 'status' })), 'status');
  assert.equal(teamTab(frameWith({ tab: 'status', width: 1920, height: 1080 })), 'status');
  assert.equal(teamTab(frameWith({ tab: 'ability', width: 640, height: 360 })), 'ability');
  assert.equal(teamTab(frameWith({ cards: 5 })), null);
  assert.equal(teamTab(frameWith({ tab: null })), null);
});

// 2026-12-26: a video shared from a window showed the menu 13 px lower than its box said (the tabs' patches leave 4 px
// of room), and no team was read from it.
test('a menu that stands a few pixels off the picture\'s box is found where it stands', () => {
  for (const [dx, dy, tab, width, height] of [[0, 13, 'ability', 1280, 720], [0, 13, 'status', 1280, 720], [-12, -9, 'ability', 1280, 720], [15, 20, 'status', 1920, 1080]]) {
    const f = frameWith({ tab, width, height }), k = width / 1280;
    // The same picture with its box off: the menu is (dx, dy) from where the box says.
    const off = { ...f, cx: Math.round(-dx * k), cy: Math.round(-dy * k), cw: width, ch: height };
    assert.equal(teamTab(off), null, 'not at the place the box gives');
    const menu = menuAt(off);
    assert.equal(menu?.tab, tab, `${dx},${dy}`);
    assert.ok(Math.abs(menu.area.cx) <= 2 * k && Math.abs(menu.area.cy) <= 2 * k, `${[menu.area.cx, menu.area.cy]}`);
    // Found once, it is looked for there first.
    assert.deepEqual(menuAt(off, menu).area.cy, menu.area.cy);
  }
  const inPlace = menuAt(frameWith({ tab: 'status' }));
  assert.deepEqual([inPlace.tab, inPlace.area.cx, inPlace.area.cy], ['status', 0, 0]);
  // Too far off, without its sixth card or without its tabs it is no menu.
  const far = frameWith();
  assert.equal(menuAt({ ...far, cx: 0, cy: -60, cw: 1280, ch: 720 }), null);
  assert.equal(menuAt(frameWith({ cards: 5 })), null);
  assert.equal(menuAt(frameWith({ tab: null })), null);
  assert.equal(menuAt(frameWith({ cards: 0 }), inPlace), null);
  // While it stays where it was found it is not looked for again: also from a box too far off to find it from.
  assert.equal(menuAt({ ...far, cx: 0, cy: -60, cw: 1280, ch: 720 }, inPlace)?.area.cy, 0);
});

test('the nature is read from the arrows\' colours: pink after the raised stat, blue after the lowered one', async () => {
  const f = frameWith({ tab: 'status', arrows: [{ card: 0, stat: 'spe', dir: 'up' }, { card: 0, stat: 'atk', dir: 'down' }, { card: 4, stat: 'spa', dir: 'up' }, { card: 4, stat: 'spe', dir: 'down' }] });
  // The recogniser only gives the numbers; none are needed here.
  const rec = { read: async (imgs) => imgs.map(() => ({ text: '' })) };
  const { mons } = await readTeamTab(rec, f, 'status');
  assert.deepEqual(mons.map((m) => [m.up, m.down]), [['spe', 'atk'], [null, null], [null, null], [null, null], ['spa', 'spe'], [null, null]]);
});

// The same menu as the iPad recording shows it: 16:9 in the middle of 2360×1640, in that recording's paler colours.
const IPAD = loadProfile(join(trackerDir, 'profiles', 'ipad-zh.json'));
function ipadFrame(tab) {
  const width = 2360, height = 1640, k = width / 1280, top = 156, data = new Uint8Array(width * height * 3).fill(240);
  const paint = ([x, y, w, h], rgb) => {
    for (let j = Math.floor(top + y * k); j < Math.ceil(top + (y + h) * k); j++) for (let i = Math.floor(x * k); i < Math.ceil((x + w) * k); i++) data.set(rgb, (j * width + i) * 3);
  };
  paint(TEAM_SCREEN.tabs.ability, tab === 'ability' ? [193, 235, 30] : [154, 163, 221]);
  paint(TEAM_SCREEN.tabs.status, tab === 'status' ? [193, 235, 30] : [154, 163, 221]);
  for (const y of TEAM_SCREEN.rows) for (const x of TEAM_SCREEN.cols) paint([x, y, 520, 130], tab === 'status' ? [148, 137, 197] : [131, 119, 188]);
  return { f: { data, width, height }, paint };
}

test('on the iPad the menu is found in the middle of the taller screen, on either tab', () => {
  for (const tab of ['ability', 'status']) {
    const { f } = ipadFrame(tab);
    assert.equal(teamTab(teamArea(IPAD, f)), tab);
    assert.equal(teamTab(f), null); // not where a 16:9 screen has it
  }
});

test('pale text, as on the iPad, is cut to its line: a short name in a wide box loses a glyph otherwise', async () => {
  const { f, paint } = ipadFrame('ability');
  // Two glyphs of strokes at the left of the first card's ability box, too pale to count as ink as they are.
  const [x, y] = [TEAM_SCREEN.cols[0] + TEAM_SCREEN.ability.ability[0], TEAM_SCREEN.rows[0] + TEAM_SCREEN.ability.ability[1]];
  for (const gx of [8, 24]) for (const gy of [6, 11, 16]) paint([x + gx, y + gy, 13, 1.5], [215, 205, 245]);
  const seen = [];
  await readTeamTab({ read: async (imgs) => { seen.push(...imgs); return imgs.map(() => ({ text: '' })); } }, teamArea(IPAD, f), 'ability');
  const box = TEAM_SCREEN.ability.ability[2] * (2360 / 1280), line = seen[1];
  assert.ok(line.w < box * 0.4, `${line.w} of ${box}`);
  // It is read as it stands in the picture, not stretched.
  assert.equal(Math.max(...line.rgb), 245);
  assert.ok(Math.min(...line.rgb) >= 119);
});

test('a card has one of each arrow: a tint in another stat\'s box does not outweigh the arrow, nor count as one', async () => {
  const f = frameWith({ tab: 'status', arrows: [{ card: 5, stat: 'def', dir: 'up' }, { card: 5, stat: 'spe', dir: 'down' }] });
  // 25 reddish pixels in the Sp. Atk box of a card with a nature and of one without, as the iPad's background gave.
  for (const card of [4, 5]) {
    const x = TEAM_SCREEN.cols[card % 2] + TEAM_SCREEN.arrow[1][0] + 2, y = TEAM_SCREEN.rows[2] + TEAM_SCREEN.statRows[0] + 2;
    for (let i = 0; i < 25; i++) f.data.set([190, 150, 190], ((y + Math.floor(i / 5)) * f.width + x + (i % 5)) * 3);
  }
  const { mons } = await readTeamTab({ read: async (imgs) => imgs.map(() => ({ text: '' })) }, f, 'status');
  assert.deepEqual([mons[5].up, mons[5].down], ['def', 'spe']);
  assert.deepEqual([mons[4].up, mons[4].down], [null, null]);
});

test('while a tab stays open it is read again every 20 s, so a long look keeps the menu visit going', () => {
  const gate = new SheetGate({ keepAlive: 20 });
  const read = [];
  for (let t = 0; t <= 70; t += 0.25) if (gate.next('status', t)) read.push(t);
  assert.deepEqual(read, [0.25, 2.25, 4.25, 24.25, 44.25, 64.25]);
});

// ---------- text to a paste ----------
// The text the recogniser read from one commentary video's two tabs (Fiske's team), as reader/team-screen.mjs gives it.
const ABILITY = { tab: 'ability', mons: [
  { species: '噴火龍', ability: '太陽之力', item: '噴火龍進化石丫', moves: ['熱風', '日光束', '過熱', '守住'] },
  { species: '烈咬陸鯊', ability: '粗糙皮膚', item: '柔軟沙子', moves: ['地震', '龍爪', '岩崩', '守住'] },
  { species: '妙蛙花', ability: '葉綠素', item: '氣勢披帶', moves: ['催眠粉', '污泥炸彈', '能量球', '守住'] },
  { species: '洛托姆', ability: '飄浮', item: '吃剩的東西', moves: ['水炮', '十萬伏特', '光牆', '守住'] },
  { species: '煤炭龜', ability: '日照', item: '先制之爪', moves: ['噴火', '幫助', '熱風', '守住'] },
  { species: '熾焰咆哮虎', ability: '威嚇', item: '文柚果', moves: ['閃焰衝鋒', 'DD金勾臂', '抛下狠話', '擊掌奇襲'] },
] };
const stats = (vs, sps, up, down) => ({ stats: Object.fromEntries(['hp', 'atk', 'def', 'spa', 'spd', 'spe'].map((k, i) => [k, { value: String(vs[i]), sp: String(sps[i]) }])), up, down });
const STATUS = { tab: 'status', mons: [
  stats([153, 93, 99, 161, 105, 167], [0, 0, '-1', 32, 0, 32], 'spe', 'atk'),
  stats([184, 182, 115, 90, 105, 169], [1, 32, 0, 0, 0, '-32'], 'spe', 'spa'),
  stats([156, 91, 103, 167, 120, 132], [1, 0, 0, 32, 0, 32], 'spa', 'atk'),
  stats([157, 76, 130, 154, 129, 120], [32, 0, 3, 15, 2, 14], 'spa', 'atk'),
  stats([177, 105, 161, 150, 90, 36], [32, 0, '-1', 32, 0, 0], 'spa', 'spe'),
  stats([202, 136, 122, 90, 132, 91], [32, 1, 12, 0, 10, '-11'], 'spd', 'spa'),
] };
const FISKE = `Charizard @ Charizardite Y
Ability: Solar Power
Level: 50
SPs: 1 Def / 32 SpA / 32 Spe
Timid Nature
- Heat Wave
- Solar Beam
- Overheat
- Protect

Garchomp @ Soft Sand
Ability: Rough Skin
Level: 50
SPs: 1 HP / 32 Atk / 32 Spe
Jolly Nature
- Earthquake
- Dragon Claw
- Rock Slide
- Protect

Venusaur @ Focus Sash
Ability: Chlorophyll
Level: 50
SPs: 1 HP / 32 SpA / 32 Spe
Modest Nature
- Sleep Powder
- Sludge Bomb
- Energy Ball
- Protect

Rotom-Wash @ Leftovers
Ability: Levitate
Level: 50
SPs: 32 HP / 3 Def / 15 SpA / 2 SpD / 14 Spe
Modest Nature
- Hydro Pump
- Thunderbolt
- Light Screen
- Protect

Torkoal @ Quick Claw
Ability: Drought
Level: 50
SPs: 32 HP / 1 Def / 32 SpA
Quiet Nature
- Eruption
- Helping Hand
- Heat Wave
- Protect

Incineroar @ Sitrus Berry
Ability: Intimidate
Level: 50
SPs: 32 HP / 1 Atk / 12 Def / 10 SpD / 11 Spe
Careful Nature
- Flare Blitz
- Darkest Lariat
- Parting Shot
- Fake Out`;

test('the two tabs read as text become a paste with exact stat points and nature, the form from the stats and moves', () => {
  const teams = teamsFromReads(lex, [{ ...ABILITY, t: 3 }, { ...STATUS, t: 8 }]);
  assert.equal(teams.length, 1);
  assert.equal(teamPaste(teams[0]), FISKE);
  assert.ok(teams[0].sets.every((s) => !s.unsure.length));
});

test('a stat point that is unread is taken from its stat when only one amount gives it', () => {
  const unread = structuredClone(STATUS);
  unread.mons[0].stats.spa.sp = '';
  const [team] = teamsFromReads(lex, [{ ...ABILITY, t: 0 }, { ...unread, t: 4 }]);
  assert.match(teamPaste(team), /Charizard @ Charizardite Y\nAbility: Solar Power\nLevel: 50\nSPs: 1 Def \/ 32 SpA \/ 32 Spe\n/);
});

test('a stat and its stat point that disagree leave the stat points out, whichever of the two was misread', () => {
  for (const [stat, field, text] of [['spa', 'sp', '8'], ['spe', 'value', '157'], ['hp', 'value', '84']]) {
    const misread = structuredClone(STATUS);
    misread.mons[0].stats[stat][field] = text;
    const [team] = teamsFromReads(lex, [{ ...ABILITY, t: 0 }, { ...misread, t: 4 }]);
    assert.deepEqual(team.sets[0].unsure, ['sp'], `${stat} ${field} ${text}`);
    assert.match(teamPaste(team), /^Charizard @ Charizardite Y\nAbility: Solar Power\nLevel: 50\nTimid Nature\n- Heat Wave/);
  }
});

test('the nature is the one the shown stats fit when an arrow is missed or misread', () => {
  const off = structuredClone(STATUS);
  off.mons[0].up = null; off.mons[0].down = null;
  off.mons[1].down = 'atk';
  const [team] = teamsFromReads(lex, [{ ...ABILITY, t: 0 }, { ...off, t: 4 }]);
  assert.equal(teamPaste(team), FISKE);
  // Arrows missed and a stat misread too: the nature five stats fit, and no stat points.
  off.mons[0].stats.spe.value = '157';
  const [worse] = teamsFromReads(lex, [{ ...ABILITY, t: 0 }, { ...off, t: 4 }]);
  assert.deepEqual(worse.sets[0].unsure, ['sp']);
  assert.match(teamPaste(worse), /^Charizard @ Charizardite Y\nAbility: Solar Power\nLevel: 50\nTimid Nature\n- Heat Wave/);
  // Arrows that no stat bears out, with two stats misread: no nature.
  off.mons[0].up = 'atk'; off.mons[0].down = 'def';
  off.mons[0].stats.spa.value = '150';
  const [none] = teamsFromReads(lex, [{ ...ABILITY, t: 0 }, { ...off, t: 4 }]);
  assert.deepEqual(none.sets[0].unsure, ['nature']);
  assert.match(teamPaste(none), /^Charizard @ Charizardite Y\nAbility: Solar Power\nLevel: 50\n- Heat Wave/);
});

test('forms the same in battle (Maushold, Tatsugiri, Sinistcha, Toxtricity) are named by the species; Rotom\'s are not', () => {
  const zh = (tab, n) => tab.entries.find((e) => e.name === n).aliases.find((a) => /[\u4e00-\u9fff]/.test(a));
  const card = (sp, ab, item, moves) => ({ species: zh(lex.pokemon, sp), ability: zh(lex.abilities, ab), item: zh(lex.items, item), moves: moves.map((m) => zh(lex.moves, m)) });
  const ability = { tab: 'ability', mons: [
    card('Maushold', 'Friend Guard', 'Rocky Helmet', ['Follow Me', 'Protect', 'Helping Hand', 'Super Fang']),
    card('Tatsugiri', 'Commander', 'Choice Scarf', ['Draco Meteor', 'Muddy Water', 'Icy Wind', 'Protect']),
    card('Sinistcha', 'Hospitality', 'Sitrus Berry', ['Matcha Gotcha', 'Rage Powder', 'Trick Room', 'Life Dew']),
    card('Toxtricity', 'Punk Rock', 'Choice Scarf', ['Overdrive', 'Sludge Bomb', 'Protect', 'Snarl']),
    ABILITY.mons[1],
    // Moves every Rotom learns: the form is not known.
    { ...ABILITY.mons[3], moves: ['十萬伏特', '守住', '光牆', ''] },
  ] };
  const [team] = teamsFromReads(lex, [{ ...ability, t: 0 }]);
  assert.deepEqual(team.sets.map((x) => x.species).slice(0, 5), ['Maushold', 'Tatsugiri', 'Sinistcha', 'Toxtricity', 'Garchomp']);
  assert.deepEqual(team.sets.slice(0, 5).map((x) => x.unsure.includes('species')), [false, false, false, false, false]);
  assert.ok(team.sets[5].unsure.includes('species'));
});

test('reads that tie on a field settle nothing: the field is left out, and the stat points with it', () => {
  const bad = structuredClone(ABILITY);
  bad.mons[1].item = '文柚果';
  const [team] = teamsFromReads(lex, [{ ...bad, t: 0 }, { ...ABILITY, t: 2 }, { ...STATUS, t: 6 }]);
  assert.equal(team.sets[1].item, null);
  assert.doesNotMatch(teamPaste(team).split('\n\n')[1], /Sitrus Berry|Soft Sand|SPs:/);
});

test('one visit to the menu is one team: a field two showings read differently is left out, with that set\'s stat points', () => {
  const changed = structuredClone(ABILITY);
  changed.mons[1].item = '文柚果';
  // Flipped back 15 s later with Garchomp's item read (or changed) differently: its item and stat points are not known.
  const teams = teamsFromReads(lex, [{ ...ABILITY, t: 0 }, { ...STATUS, t: 5 }, { ...changed, t: 20 }]);
  assert.equal(teams.length, 1);
  assert.equal(teams[0].sets[1].item, null);
  const blocks = teamPaste(teams[0]).split('\n\n');
  assert.doesNotMatch(blocks[1], /SPs:|Soft Sand|Sitrus Berry/);
  assert.deepEqual(blocks.filter((x, i) => i !== 1), FISKE.split('\n\n').filter((x, i) => i !== 1));
  // A move read differently on the flip back: that move is left out, the stat points stay.
  const tomb = structuredClone(ABILITY);
  tomb.mons[1].moves[2] = '岩石封鎖';
  const [one] = teamsFromReads(lex, [{ ...ABILITY, t: 0 }, { ...ABILITY, t: 2 }, { ...STATUS, t: 6 }, { ...tomb, t: 14 }]);
  assert.equal(teamPaste(one), FISKE.replace('- Dragon Claw\n- Rock Slide\n', '- Dragon Claw\n'));
  // A later visit (2 minutes on) with only 能力 shown, changed or not: no stat points from the earlier visit.
  const later = teamsFromReads(lex, [{ ...ABILITY, t: 0 }, { ...STATUS, t: 5 }, { ...ABILITY, t: 125 }]);
  assert.equal(later.length, 2);
  assert.equal(teamPaste(later[0]), FISKE);
  assert.ok(later[1].sets.every((x) => x.sp === null));
});

test('two 狀態 showings of a visit that disagree give no stat points or nature, even where one of them missed a number', () => {
  // Charizard's HP stat point edited 0 -> 1 between showings; the second showing missed the HP value.
  const edited = structuredClone(STATUS);
  edited.mons[0].stats.hp = { value: '', sp: '1' };
  const [team] = teamsFromReads(lex, [{ ...ABILITY, t: 0 }, { ...STATUS, t: 4 }, { ...ABILITY, t: 10 }, { ...edited, t: 14 }]);
  assert.ok(team.sets[0].unsure.includes('sp'));
  assert.doesNotMatch(teamPaste(team).split('\n\n')[0], /SPs:/);
  // Its nature edited Timid -> Mild between showings: no nature line either.
  const mild = structuredClone(STATUS);
  mild.mons[0].up = 'spa'; mild.mons[0].down = 'def';
  mild.mons[0].stats.atk.value = ''; mild.mons[0].stats.def.value = ''; mild.mons[0].stats.spa.value = ''; mild.mons[0].stats.spe.value = '';
  const [m] = teamsFromReads(lex, [{ ...ABILITY, t: 0 }, { ...STATUS, t: 4 }, { ...ABILITY, t: 10 }, { ...mild, t: 14 }]);
  assert.ok(m.sets[0].unsure.includes('nature'));
  assert.doesNotMatch(teamPaste(m).split('\n\n')[0], /Nature|SPs:/);
});

test('a tab held open is one showing: a misread in one of its later reads is outvoted, not a clash', () => {
  const off = structuredClone(STATUS);
  off.mons[0].stats.spe.value = '168';
  off.mons[0].up = null;
  const held = [5, 7, 9, 29, 49, 69].map((t) => ({ ...(t === 49 ? off : STATUS), t }));
  const teams = teamsFromReads(lex, [{ ...ABILITY, t: 0 }, { ...ABILITY, t: 2 }, ...held, { ...ABILITY, t: 75 }]);
  assert.deepEqual(teams.map(teamPaste), [FISKE]);
});

test('flipping back to 能力 with one read tied is still the same sets, with the stat points', () => {
  const misread = structuredClone(ABILITY);
  misread.mons[1].item = '文柚果';
  const teams = teamsFromReads(lex, [{ ...ABILITY, t: 0 }, { ...ABILITY, t: 2 }, { ...ABILITY, t: 4 }, { ...STATUS, t: 7 }, { ...STATUS, t: 9 },
    { ...ABILITY, t: 13 }, { ...misread, t: 15 }]);
  assert.deepEqual(teams.map(teamPaste), [FISKE]);
});

test('two cards read as the same species are both left out (a team never holds one twice)', () => {
  const twice = structuredClone(ABILITY);
  twice.mons[0].species = '妙蛙花';
  const [team] = teamsFromReads(lex, [{ ...twice, t: 0 }, { ...STATUS, t: 4 }]);
  assert.ok(team.sets[0].unsure.includes('species') && team.sets[2].unsure.includes('species'));
  assert.doesNotMatch(teamPaste(team), /Venusaur|Charizard/);
});

test('an ability read with glyphs missing is the one of the species\' own abilities that shares the most of them', () => {
  const ab = (text) => { const a = structuredClone(ABILITY); a.mons[1].ability = text; return teamsFromReads(lex, [{ ...a, t: 0 }])[0].sets[1]; };
  // 粗糙皮膚 (Rough Skin) as a 1080p and a 540p video read it; Garchomp's other ability is 沙隱 (Sand Veil).
  assert.equal(ab('糙皮').ability, 'Rough Skin');
  assert.equal(ab('且糙皮').ability, 'Rough Skin');
  // One glyph is not enough to tell.
  assert.equal(ab('皮').ability, null);
  assert.ok(ab('皮').unsure.includes('ability'));
});

test('without the 狀態 tab the paste has no stat points or nature, and the moves still pick Rotom\'s form', () => {
  const [team] = teamsFromReads(lex, [{ ...ABILITY, t: 0 }]);
  const paste = teamPaste(team);
  assert.doesNotMatch(paste, /SPs:|Nature/);
  assert.match(paste, /^Rotom-Wash @ Leftovers\nAbility: Levitate\nLevel: 50\n- Hydro Pump/m);
});

test('reads of a showing are voted; each 能力 showing is a team, with the 狀態 showing nearest it', () => {
  const bad = structuredClone(ABILITY);
  bad.mons[0].species = '噴火';
  bad.mons[0].moves[0] = '';
  const later = structuredClone(ABILITY);
  later.mons[5] = { species: '蚊香蛙皇', ability: '降雨', item: '文柚果', moves: ['熱水', '冰凍光束', '幫助', '守住'] };
  const teams = teamsFromReads(lex, [
    { ...ABILITY, t: 0 }, { ...bad, t: 2 }, { ...ABILITY, t: 4 }, { ...STATUS, t: 9 },
    { ...later, t: 600 },
  ]);
  assert.equal(teams.length, 2);
  assert.equal(teamPaste(teams[0]), FISKE);
  // The second showing is far from any 狀態 showing: names only.
  assert.equal(teams[1].sets[5].species, 'Politoed');
  assert.equal(teams[1].sets[5].sp, null);
});

// ---------- in the parser ----------
// The own team of fixtures/ipad-ladder-1 (Raichu, Basculegion, Golisopod, Rillaboom, Politoed, Sableye), as its two tabs read.
const LADDER_ABILITY = { tab: 'ability', mons: [
  { species: '雷丘', ability: '避雷針', item: '雷丘進化石丫', moves: ['十萬伏特', '守住', '擊掌奇襲', '詭計'] },
  { species: '幽尾玄魚', ability: '適應力', item: '生命寶珠', moves: ['波動衝', '掃墓', '水流噴射', '守住'] },
  { species: '具甲武者', ability: '危險迴避', item: '具甲武者進化石', moves: ['迎頭一擊', '水流裂破', '守住', '吸血'] },
  { species: '轟擂金剛猩', ability: '青草製造者', item: '奇跡種子', moves: ['青草滑梯', '擊掌奇襲', '木槌', '急速折返'] },
  { species: '蚊香蛙皇', ability: '降雨', item: '文柚果', moves: ['熱水', '冰凍光束', '幫助', '守住'] },
  { species: '勾魂眼', ability: '惡作劇之心', item: '廣角鏡', moves: ['擊掌奇襲', '延後', '鬼火', '欺詐'] },
] };
const LADDER_STATUS = { tab: 'status', mons: [
  stats([167, 99, 75, 123, 100, 162], [32, 0, 0, 2, 0, 32], 'spa', 'atk'),
  stats([197, 180, 85, 90, 95, 130], [2, 32, 0, 0, 0, 32], 'atk', 'spa'),
  stats([182, 194, 162, 72, 110, 60], [32, 32, 2, 0, 0, 0], 'atk', 'spa'),
  stats([207, 194, 110, 72, 92, 105], [32, 32, 0, 0, 2, 0], 'atk', 'spa'),
  stats([197, 85, 107, 145, 120, 90], [32, 0, 12, 22, 0, 0], 'spa', 'atk'),
  stats([157, 85, 122, 85, 103, 70], [32, 0, 16, 0, 18, 0], 'def', 'atk'),
] };

test('the parser puts your team, read from the team sheet, on the game, and changes nothing else', () => {
  const rows = readLog(join(trackerDir, 'fixtures', 'ipad-ladder-1', 'ocr.jsonl'));
  // The sheet is opened before the game: two reads of each tab, on lines of their own after the profile line.
  const sheetLines = [LADDER_ABILITY, LADDER_ABILITY, LADDER_STATUS, LADDER_STATUS].map((teamScreen, i) => ({ frame: `x${i}`, i: 0, t: 0.05 * i, choose: false, regions: {}, teamScreen }));
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-tracker-'));
  try {
    const inPath = join(dir, 'ocr.jsonl'), out = join(dir, 'turn-log.jsonl');
    writeFileSync(inPath, [rows[0], ...sheetLines, ...rows.slice(1)].map((r) => JSON.stringify(r)).join('\n') + '\n');
    execFileSync(process.execPath, ['parse.mjs', inPath, out], { cwd: trackerDir, stdio: 'pipe' });
    const log = readLog(out);
    const saved = readLog(join(trackerDir, 'fixtures', 'ipad-ladder-1', 'turn-log.jsonl'));
    const [team] = teamsFromReads(lex, sheetLines.map((r) => ({ ...r.teamScreen, t: r.t })));
    const paste = teamPaste(team);
    assert.match(paste, /^Raichu @ Raichunite Y\nAbility: Lightning Rod\nLevel: 50\nSPs: 32 HP \/ 2 SpA \/ 32 Spe\nModest Nature\n/);
    assert.equal(log[0].yourTeam, paste);
    const strip = ({ yourTeam, video, ...e }) => e;
    assert.deepEqual(log.map(strip), saved.map(strip));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a tab the app saw before the live reader was up makes the team with the one the reader read', () => {
  const rows = readLog(join(trackerDir, 'fixtures', 'ipad-ladder-1', 'ocr.jsonl'));
  const line = (teamScreen, t) => ({ frame: `x${t}`, i: 0, t, choose: false, regions: {}, teamScreen });
  const garbled = { ...LADDER_STATUS, mons: LADDER_STATUS.mons.map((m) => ({ ...m, up: null, down: null })) };
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-tracker-'));
  const parsed = (read, seen) => {
    const inPath = join(dir, 'ocr.jsonl'), out = join(dir, 'turn-log.jsonl'), teams = join(dir, 'teams-seen.jsonl');
    writeFileSync(inPath, [{ ...rows[0], liveStart: 5000 }, ...read, ...rows.slice(1)].map((r) => JSON.stringify(r)).join('\n') + '\n');
    writeFileSync(teams, typeof seen === 'string' ? seen : seen.map((r) => `${JSON.stringify(r)}\n`).join(''));
    execFileSync(process.execPath, ['parse.mjs', inPath, out, '--teams', teams], { cwd: trackerDir, stdio: 'pipe' });
    // A saved battle holds all of it in one file: its log, the reading and the teams seen.
    const { yourTeam } = readLog(out)[0], saved = join(dir, 'saved.jsonl');
    writeFileSync(saved, [out, inPath, teams].map((f) => readFileSync(f, 'utf8').trimEnd()).join('\n') + '\n');
    if (typeof seen !== 'string') {
      execFileSync(process.execPath, ['parse.mjs', saved, out], { cwd: trackerDir, stdio: 'pipe' });
      assert.equal(readLog(out)[0].yourTeam, yourTeam);
    }
    return yourTeam;
  };
  try {
    const whole = teamPaste(teamsFromReads(lex, [{ ...LADDER_ABILITY, t: 0 }, { ...LADDER_STATUS, t: 1 }])[0]);
    assert.match(whole, /^SPs:/m);
    assert.equal(parsed([], [{ at: 4990, teamScreen: LADDER_ABILITY }, { at: 4992, teamScreen: LADDER_STATUS }]), whole);
    assert.equal(parsed([line(LADDER_STATUS, 0.05)], [{ at: 4990, teamScreen: LADDER_ABILITY }]), whole);
    // Where both have a tab, the reader's stands: it read it steady.
    assert.equal(parsed([line(LADDER_STATUS, 0.05)], [{ at: 4990, teamScreen: LADDER_ABILITY }, { at: 4999, teamScreen: garbled }]), whole);
    // The app saw another team's two tabs first, the wrong one opened: nothing of it is put on this one.
    const other = parsed([line(LADDER_ABILITY, 0.05)], [{ at: 4990, teamScreen: ABILITY }, { at: 4992, teamScreen: STATUS }]);
    assert.doesNotMatch(other, / Nature$|^SPs:/m);
    // Review M-20261224-17. Both tabs read by the reader: a look with half its cards misread changes nothing.
    const misread = { ...LADDER_STATUS, mons: LADDER_STATUS.mons.map((m, i) => (i % 2 ? m : { ...m, stats: { ...m.stats, hp: { value: '111', sp: '0' } } })) };
    const both = [line(LADDER_ABILITY, 0.05), line(LADDER_STATUS, 0.06)];
    assert.equal(parsed(both, [{ at: 4998, teamScreen: misread }]), whole);
    // Nor when the reader read only that tab, and the other comes from a look.
    assert.equal(parsed([line(LADDER_STATUS, 0.05)], [{ at: 4996, teamScreen: LADDER_ABILITY }, { at: 4998, teamScreen: misread }]), whole);
    // A tab only a look saw counts also while the reader was up (its box can be off). One from another day does not.
    assert.equal(parsed([line(LADDER_ABILITY, 0.05)], [{ at: 5030, teamScreen: LADDER_STATUS }]), whole);
    assert.equal(parsed([], [{ at: 5000 - 90000, teamScreen: LADDER_ABILITY }]), parsed([], []));
    // The app is still writing the last line.
    const good = [{ at: 4990, teamScreen: LADDER_ABILITY }, { at: 4992, teamScreen: LADDER_STATUS }].map((r) => JSON.stringify(r)).join('\n');
    assert.equal(parsed([], `${good}\n{"at":4993,"teamScr`), whole);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('names on your side that are no Pokémon\'s (nicknames nothing identified) do not keep your team sheet off the game', () => {
  // Three of your Pokémon called by nicknames in the battle text and the ability banner; the team preview keeps the species.
  const nick = { 雷丘: '小雷電', 幽尾玄魚: '阿幽', 具甲武者: '甲甲' };
  const rows = readLog(join(trackerDir, 'fixtures', 'ipad-ladder-1', 'ocr.jsonl')).map((r) => {
    if (!r.regions) return r;
    const regions = Object.fromEntries(Object.entries(r.regions).map(([k, v]) => [k, k.startsWith('preview') ? v
      : v.map((x) => ({ ...x, text: Object.entries(nick).reduce((t, [a, b]) => t.replaceAll(a, b), x.text) }))]));
    return { ...r, regions };
  });
  const sheetLines = [LADDER_ABILITY, LADDER_ABILITY, LADDER_STATUS, LADDER_STATUS].map((teamScreen, i) => ({ frame: `x${i}`, i: 0, t: 0.05 * i, choose: false, regions: {}, teamScreen }));
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-tracker-'));
  try {
    const inPath = join(dir, 'ocr.jsonl'), out = join(dir, 'turn-log.jsonl');
    writeFileSync(inPath, [rows[0], ...sheetLines, ...rows.slice(1)].map((r) => JSON.stringify(r)).join('\n') + '\n');
    execFileSync(process.execPath, ['parse.mjs', inPath, out], { cwd: trackerDir, stdio: 'pipe' });
    const [team] = teamsFromReads(lex, sheetLines.map((r) => ({ ...r.teamScreen, t: r.t })));
    assert.equal(readLog(out)[0].yourTeam, teamPaste(team));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('base species the catalog has only as formes, and a Mega read without X or Y, still count as species', () => {
  assert.deepEqual(['Floette', 'Raichu-Mega', 'Charizard-Mega-X', 'Politoed', '小雷電', ''].map((n) => speciesName(lex, n)), [true, true, true, true, false, false]);
});

test('a team sheet that does not hold the species you used stays off the game', () => {
  const rows = readLog(join(trackerDir, 'fixtures', 'ipad-ladder-1', 'ocr.jsonl'));
  const sheetLines = [ABILITY, STATUS].map((teamScreen, i) => ({ frame: `x${i}`, i: 0, t: 0.05 * i, choose: false, regions: {}, teamScreen }));
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-tracker-'));
  try {
    const inPath = join(dir, 'ocr.jsonl'), out = join(dir, 'turn-log.jsonl');
    writeFileSync(inPath, [rows[0], ...sheetLines, ...rows.slice(1)].map((r) => JSON.stringify(r)).join('\n') + '\n');
    execFileSync(process.execPath, ['parse.mjs', inPath, out], { cwd: trackerDir, stdio: 'pipe' });
    const saved = readLog(join(trackerDir, 'fixtures', 'ipad-ladder-1', 'turn-log.jsonl'));
    assert.equal(readLog(out)[0].yourTeam, saved[0].yourTeam);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a team sheet reopened within the same visit with a set changed gives that set no stat points', () => {
  const rows = readLog(join(trackerDir, 'fixtures', 'ipad-ladder-1', 'ocr.jsonl'));
  const changed = structuredClone(LADDER_STATUS);
  changed.mons[4] = stats([197, 85, 103, 147, 120, 90], [32, 0, 8, 24, 0, 0], 'spa', 'atk');
  // Opened at the start, then again 11 s later (Politoed's points changed) before the game's team preview at 12.25 s:
  // one visit, whose two 狀態 showings disagree on Politoed.
  const lines = [[LADDER_ABILITY, 0], [LADDER_STATUS, 0.05], [LADDER_ABILITY, 11], [changed, 11.05]]
    .map(([teamScreen, t], i) => ({ frame: `x${i}`, i: 0, t, choose: false, regions: {}, teamScreen }));
  const all = [...rows.slice(1), ...lines].sort((a, b) => a.t - b.t);
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-tracker-'));
  try {
    const inPath = join(dir, 'ocr.jsonl'), out = join(dir, 'turn-log.jsonl');
    writeFileSync(inPath, [rows[0], ...all].map((r) => JSON.stringify(r)).join('\n') + '\n');
    execFileSync(process.execPath, ['parse.mjs', inPath, out], { cwd: trackerDir, stdio: 'pipe' });
    const team = readLog(out)[0].yourTeam;
    assert.match(team, /Politoed @ Sitrus Berry\nAbility: Drizzle\nLevel: 50\nModest Nature\n/);
    assert.match(team, /^Raichu @ Raichunite Y\nAbility: Lightning Rod\nLevel: 50\nSPs: 32 HP \/ 2 SpA \/ 32 Spe\n/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('with no team preview read, the game starts at its first battle line: a sheet opened again before it wins', () => {
  // The same recording with its team preview unread (as on a player-view video that starts at the team menu).
  const rows = readLog(join(trackerDir, 'fixtures', 'ipad-ladder-1', 'ocr.jsonl'))
    .map((r) => (r.regions ? { ...r, regions: Object.fromEntries(Object.entries(r.regions).filter(([k]) => !k.startsWith('preview'))) } : r));
  const changed = structuredClone(LADDER_STATUS);
  changed.mons[4] = stats([197, 85, 103, 147, 120, 90], [32, 0, 8, 24, 0, 0], 'spa', 'atk');
  const lines = [[LADDER_ABILITY, 0], [LADDER_STATUS, 0.05], [LADDER_ABILITY, 70], [changed, 70.05]]
    .map(([teamScreen, t], i) => ({ frame: `x${i}`, i: 0, t, choose: false, regions: {}, teamScreen }));
  const all = [...rows.slice(1), ...lines].sort((a, b) => a.t - b.t);
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-tracker-'));
  try {
    const inPath = join(dir, 'ocr.jsonl'), out = join(dir, 'turn-log.jsonl');
    writeFileSync(inPath, [rows[0], ...all].map((r) => JSON.stringify(r)).join('\n') + '\n');
    execFileSync(process.execPath, ['parse.mjs', inPath, out], { cwd: trackerDir, stdio: 'pipe' });
    assert.match(readLog(out)[0].yourTeam, /Politoed @ Sitrus Berry\nAbility: Drizzle\nLevel: 50\nSPs: 32 HP \/ 8 Def \/ 24 SpA\n/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a set whose item or ability was not read gets no stat points, so the review does not take it as exact', () => {
  for (const field of ['item', 'ability']) {
    const a = structuredClone(ABILITY);
    a.mons[1][field] = '%%';
    const [team] = teamsFromReads(lex, [{ ...a, t: 0 }, { ...STATUS, t: 4 }]);
    const garchomp = teamPaste(team).split('\n\n')[1];
    assert.match(garchomp, /^Garchomp/);
    assert.doesNotMatch(garchomp, /SPs:/, field);
    assert.match(garchomp, /Jolly Nature/);
  }
});

test('a set the team sheet left out keeps its team preview line', () => {
  const rows = readLog(join(trackerDir, 'fixtures', 'ipad-ladder-1', 'ocr.jsonl'));
  const unread = structuredClone(LADDER_ABILITY);
  unread.mons[4].species = '';
  const sheetLines = [unread, LADDER_STATUS].map((teamScreen, i) => ({ frame: `x${i}`, i: 0, t: 0.05 * i, choose: false, regions: {}, teamScreen }));
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-tracker-'));
  try {
    const inPath = join(dir, 'ocr.jsonl'), out = join(dir, 'turn-log.jsonl');
    writeFileSync(inPath, [rows[0], ...sheetLines, ...rows.slice(1)].map((r) => JSON.stringify(r)).join('\n') + '\n');
    execFileSync(process.execPath, ['parse.mjs', inPath, out], { cwd: trackerDir, stdio: 'pipe' });
    const team = readLog(out)[0].yourTeam;
    assert.match(team, /^Raichu @ Raichunite Y\nAbility: Lightning Rod\n/);
    assert.match(team, /(^|\n\n)Politoed @ Sitrus Berry(\n\n|$)/);
    assert.equal(team.split(/\n\n/).length, 6);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- in the review ----------
test('the review takes your sets from a team sheet paste with stat points as exact, as --team', () => {
  const politoed = 'Politoed @ Sitrus Berry\nAbility: Drizzle\nLevel: 50\nSPs: 32 HP / 12 Def / 22 SpA\nModest Nature\n- Scald';
  const log = (yourTeam) => [
    { type: 'match', conf: 'sure', players: {}, yourTeam },
    { type: 'turn', n: 1, conf: 'sure', field: {}, active: { you: { left: { species: 'Politoed', hp: { cur: 197, max: 197 } } }, opp: { left: { species: 'Sneasler', hp: { pct: 100 } } } } },
    { type: 'move', conf: 'sure', side: 'opp', slot: 'left', species: 'Sneasler', move: 'Close Combat', targets: ['you.left'] },
    { type: 'hp', conf: 'sure', side: 'you', slot: 'left', species: 'Politoed', from: 197, to: 60, unit: 'hp', cause: 'move' },
  ];
  const fromScreen = reviewLog(ctx, log(politoed));
  const fromTeam = reviewLog(ctx, log('Politoed @ Sitrus Berry'), { teamPaste: politoed });
  const own = fromScreen.own.find((o) => o.species === 'Politoed');
  assert.equal(own.source, 'paste');
  const counted = (r) => r.verdicts.find((v) => v.species === 'Sneasler').checks.map((c) => c.assumed);
  assert.deepEqual(counted(fromScreen), [false]);
  assert.deepEqual(counted(fromScreen), counted(fromTeam));
  const text = formatReview(fromScreen);
  assert.match(text, /- Politoed: paste from the in-game team sheet/);
  assert.doesNotMatch(text, /Pass `--team <paste>`/);
  // --team still wins over the sheet.
  const other = politoed.replace('12 Def / 22 SpA', '32 SpA');
  assert.equal(reviewLog(ctx, log(politoed), { teamPaste: other }).own.find((o) => o.species === 'Politoed').state.sp.spa, 32);
});

// ---------- forms that share a name: the card's picture ----------
// A sprite of flat colour discs, and the same drawn on a card of the menu where the game draws its picture.
function disc(seed) {
  const size = 120, data = new Uint8Array(size * size * 4);
  let s = seed;
  const r = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; };
  for (let d = 0; d < 5; d++) {
    const cx = 30 + r() * 60, cy = 30 + r() * 60, rad = 12 + r() * 22, c = [r() * 255, r() * 255, r() * 255];
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if ((x - cx) ** 2 + (y - cy) ** 2 <= rad ** 2) data.set([...c, 255], (y * size + x) * 4);
  }
  return { width: size, height: size, data };
}
function drawOnCard(f, sprite, card) {
  const origins = TEAM_SCREEN.rows.flatMap((y) => TEAM_SCREEN.cols.map((x) => [x, y]));
  const k = f.width / 1280, [ix, iy, size] = TEAM_SCREEN.icon, drawn = Math.round(size * k);
  const x0 = Math.round((origins[card][0] + ix) * k), y0 = Math.round((origins[card][1] + iy) * k);
  for (let y = 0; y < drawn; y++) for (let x = 0; x < drawn; x++) {
    const sp = (Math.floor(y * 120 / drawn) * 120 + Math.floor(x * 120 / drawn)) * 4;
    if (sprite.data[sp + 3] >= 128) f.data.set(sprite.data.subarray(sp, sp + 3), ((y0 + y) * f.width + x0 + x) * 3);
  }
}

test('the team menu read names the Pokémon each card\'s picture shows, when given the icons', async () => {
  const names = ['Tatsugiri', 'Tatsugiri-Droopy', 'Tatsugiri-Stretchy', 'Dondozo', 'Gengar'];
  const sprites = Object.fromEntries(names.map((n, i) => [n, disc(40 + i)]));
  const library = buildLibrary(names.map((species) => ({ species, shiny: false, ...sprites[species] })));
  const rec = { read: async (imgs) => imgs.map(() => ({ text: '' })) };
  for (const [width, height] of [[1280, 720], [1920, 1080]]) {
    const f = frameWith({ tab: 'ability', width, height });
    drawOnCard(f, sprites.Dondozo, 0);
    drawOnCard(f, sprites['Tatsugiri-Droopy'], 1);
    const { mons } = await readTeamTab(rec, f, 'ability', { library });
    // A card with no picture the matcher is sure of has no icon; nor has any card when no library is given.
    assert.deepEqual(mons.map((m) => m.icon?.species ?? null), ['Dondozo', 'Tatsugiri-Droopy', null, null, null, null]);
    assert.ok((await readTeamTab(rec, f, 'ability')).mons.every((m) => !('icon' in m)));
    // The app's own look at a shared window reads the menu the same way, and asks for the icons only then.
    const profiles = [loadProfile(join(trackerDir, 'profiles', 'player-zh.json'))], found = { profile: 'player-zh', menu: true, box: [0, 0, width, height] };
    let asked = 0;
    const seen = await teamIn(rec, profiles, f, found, { library: () => { asked++; return library; } });
    assert.deepEqual([asked, seen.teamScreen.mons.map((m) => m.icon?.species ?? null).slice(0, 2)], [1, ['Dondozo', 'Tatsugiri-Droopy']]);
    assert.ok((await teamIn(rec, profiles, f, found, { library: () => null })).teamScreen.mons.every((m) => !('icon' in m)));
  }
});

test('the card\'s picture settles a form the stats, ability and moves leave open, and never overrules them', () => {
  const zh = (tab, n) => tab.entries.find((e) => e.name === n).aliases.find((a) => /[\u4e00-\u9fff]/.test(a));
  const card = (sp, ab, item, moves, icon) => ({ species: zh(lex.pokemon, sp), ability: zh(lex.abilities, ab), item: zh(lex.items, item), moves: moves.map((m) => zh(lex.moves, m)), ...(icon ? { icon: { species: icon, shiny: false, score: 20, margin: 14 } } : {}) });
  const mons = (pictures) => [
    card('Tatsugiri', 'Commander', 'Focus Sash', ['Draco Meteor', 'Muddy Water', 'Icy Wind', 'Protect'], pictures && 'Tatsugiri-Droopy'),
    // Intimidate and these moves are every Squawkabilly's; the white and yellow ones have another third ability.
    card('Squawkabilly', 'Intimidate', 'Sitrus Berry', ['Fake Out', 'Protect', 'Parting Shot', 'Quash'], pictures && 'Squawkabilly-White'),
    card('Maushold', 'Friend Guard', 'Rocky Helmet', ['Follow Me', 'Protect', 'Helping Hand', 'Super Fang'], pictures && 'Maushold-Four'),
    // Minus is the Low Key form's ability: the picture of the other form does not change that.
    card('Toxtricity', 'Minus', 'Choice Scarf', ['Overdrive', 'Sludge Bomb', 'Protect', 'Snarl'], pictures && 'Toxtricity'),
    // A picture of another species says nothing about the form.
    { ...ABILITY.mons[1], ...(pictures ? { icon: { species: 'Gengar', shiny: false, score: 20, margin: 14 } } : {}) },
    // 肯泰羅 is Tauros and its three Paldean breeds, which differ in type; every one of them learns these.
    card('Tauros', 'Intimidate', 'Sitrus Berry', ['Protect', 'Close Combat', 'Earthquake', 'Rock Slide'], pictures && 'Tauros-Paldea-Aqua'),
  ];
  const [plain] = teamsFromReads(lex, [{ tab: 'ability', mons: mons(false), t: 0 }]);
  assert.deepEqual(plain.sets.slice(0, 5).map((x) => x.species), ['Tatsugiri', 'Squawkabilly', 'Maushold', 'Toxtricity-Low-Key', 'Garchomp']);
  // Without the picture the Tauros is one of several that differ: not settled, so left out of the paste.
  assert.ok(plain.sets[5].unsure.includes('species'));
  assert.doesNotMatch(teamPaste(plain), /Tauros/);
  const [seen] = teamsFromReads(lex, [{ tab: 'ability', mons: mons(true), t: 0 }]);
  assert.deepEqual(seen.sets.slice(0, 5).map((x) => x.species), ['Tatsugiri-Droopy', 'Squawkabilly-White', 'Maushold-Four', 'Toxtricity-Low-Key', 'Garchomp']);
  assert.deepEqual(seen.sets.map((x) => x.unsure.includes('species')), [false, false, false, false, false, false]);
  assert.equal(seen.sets[5].species, 'Tauros-Paldea-Aqua');
  assert.match(teamPaste(seen), /^Tatsugiri-Droopy @ Focus Sash\nAbility: Commander/);
  // Two showings whose pictures disagree settle no form.
  const other = mons(true); other[0] = { ...other[0], icon: { ...other[0].icon, species: 'Tatsugiri-Stretchy' } };
  const [clash] = teamsFromReads(lex, [{ tab: 'ability', mons: mons(true), t: 0 }, { tab: 'status', mons: other.map((m) => ({ stats: {}, up: null, down: null, icon: m.icon })), t: 3 }]);
  assert.equal(clash.sets[0].species, 'Tatsugiri');
});

// 2026-12-26: two of a team's six cards showed nicknames (娜娜, 炭炙螂), and both sets were left out.
test('a card that shows a nickname is the Pokémon in its picture, when its ability or its stats are that Pokémon\'s', () => {
  const zh = (tab, n) => tab.entries.find((e) => e.name === n).aliases.find((a) => /[\u4e00-\u9fff]/.test(a));
  const icon = (species) => ({ icon: { species, shiny: false, score: 14, margin: 14 } });
  const card = (name, ab, item, moves, pic) => ({ species: name, ability: zh(lex.abilities, ab), item: zh(lex.items, item), moves: moves.map((m) => zh(lex.moves, m)), ...(pic ? icon(pic) : {}) });
  const rillaboom = ['Grassy Surge', 'Assault Vest', ['High Horsepower', 'Fake Out', 'Grassy Glide', 'Wood Hammer']];
  const mons = (pictures) => [
    card('娜娜', ...rillaboom, pictures && 'Rillaboom'),
    // A nickname that is another Pokémon's name: the ability is the pictured one's, not a Garchomp's.
    card(zh(lex.pokemon, 'Garchomp'), 'Weak Armor', 'Weakness Policy', ['Heat Wave', 'Protect', 'Trick Room', 'Scorching Sands'], pictures && 'Armarouge'),
    // A picture alone names nothing: Chlorophyll is no Incineroar's ability.
    card('小虎', 'Chlorophyll', 'Sitrus Berry', ['Fake Out', 'Protect', 'Flare Blitz', 'Parting Shot'], pictures && 'Incineroar'),
    ...ABILITY.mons.slice(3),
  ];
  const [plain] = teamsFromReads(lex, [{ tab: 'ability', mons: mons(false), t: 0 }]);
  assert.equal(plain.sets[0].species, null);
  assert.doesNotMatch(teamPaste(plain), /Rillaboom|Armarouge/);
  const [seen] = teamsFromReads(lex, [{ tab: 'ability', mons: mons(true), t: 0 }, { tab: 'ability', mons: mons(true), t: 2 }]);
  assert.deepEqual(seen.sets.slice(0, 2).map((x) => [x.species, x.nickname, x.ability, x.unsure]), [['Rillaboom', '娜娜', 'Grassy Surge', []], ['Armarouge', zh(lex.pokemon, 'Garchomp'), 'Weak Armor', []]]);
  assert.ok(seen.sets[2].unsure.includes('species'));
  // The paste names it as a paste does, and the waiting view's card carries the nickname.
  const paste = teamPaste(seen);
  assert.match(paste, /^娜娜 \(Rillaboom\) @ Assault Vest\nAbility: Grassy Surge\nLevel: 50\n- High Horsepower/);
  assert.match(paste, /\(Armarouge\) @ Weakness Policy/);
  assert.doesNotMatch(paste, /小虎|Incineroar/);
  assert.equal(teamCards(seen)[0].nickname, '娜娜');
  assert.ok(!('nickname' in teamCards(seen)[3]));
  // The ability backs the picture only as it is read: one that reads as the pictured Pokémon's with a glyph wrong does
  // not (威力 for an Incineroar's 威嚇), and the card's name is no nickname when it is that Pokémon's own name misread.
  const garbled = [{ ...card('小虎', 'Intimidate', 'Sitrus Berry', ['Fake Out', 'Protect', 'Flare Blitz', 'Parting Shot'], 'Incineroar'), ability: '威力' }, ...ABILITY.mons.slice(1)];
  assert.ok(teamsFromReads(lex, [{ tab: 'ability', mons: garbled, t: 0 }])[0].sets[0].unsure.includes('species'));
  const misread = [card(`XY${zh(lex.pokemon, 'Incineroar')}`, 'Intimidate', 'Sitrus Berry', ['Fake Out', 'Protect', 'Flare Blitz', 'Parting Shot'], 'Incineroar'), ...ABILITY.mons.slice(1)];
  const [own] = teamsFromReads(lex, [{ tab: 'ability', mons: misread, t: 0 }]);
  assert.deepEqual([own.sets[0].species, own.sets[0].nickname ?? null], ['Incineroar', null]);
  // The stats back a picture too, where the ability was not read.
  const p = lex.allPokemon.find((q) => q.name === 'Rillaboom');
  const stat = (k, sp, nature) => ({ value: String(calculateStat({ base: p.baseStats[k], stat: k, sp, nature })), sp: String(sp) });
  const stats = { hp: stat('hp', 32, 'Adamant'), atk: stat('atk', 32, 'Adamant'), def: stat('def', 0, 'Adamant'), spa: stat('spa', 0, 'Adamant'), spd: stat('spd', 0, 'Adamant'), spe: stat('spe', 2, 'Adamant') };
  const blank = { stats: Object.fromEntries(['hp', 'atk', 'def', 'spa', 'spd', 'spe'].map((k) => [k, { value: '', sp: '' }])), up: null, down: null };
  const noAbility = [{ ...card('娜娜', ...rillaboom, 'Rillaboom'), ability: '' }, ...ABILITY.mons.slice(1)];
  const [alone] = teamsFromReads(lex, [{ tab: 'ability', mons: noAbility, t: 0 }]);
  assert.ok(alone.sets[0].unsure.includes('species'));
  const [backed] = teamsFromReads(lex, [{ tab: 'ability', mons: noAbility, t: 0 }, { tab: 'status', mons: [{ stats, up: 'atk', down: 'spa', ...icon('Rillaboom') }, blank, blank, blank, blank, blank], t: 3 }]);
  assert.deepEqual([backed.sets[0].species, backed.sets[0].nature, backed.sets[0].unsure.includes('species')], ['Rillaboom', 'Adamant', false]);
});

test('a picture of the stats\' other form does not rename a Pokémon whose stats say which it is', () => {
  // Indeedee: the female has other base stats. Stats of the male with a female picture stay the male.
  const male = lex.allPokemon.find((p) => p.name === 'Indeedee');
  const zh = (tab, n) => tab.entries.find((e) => e.name === n).aliases.find((a) => /[\u4e00-\u9fff]/.test(a));
  const icon = { species: 'Indeedee-F', shiny: false, score: 20, margin: 14 };
  const ability = { tab: 'ability', mons: [{ species: zh(lex.pokemon, 'Indeedee'), ability: zh(lex.abilities, 'Psychic Surge'), item: zh(lex.items, 'Focus Sash'), moves: ['Follow Me', 'Protect', 'Helping Hand', 'Psychic'].map((m) => zh(lex.moves, m)), icon }, ...ABILITY.mons.slice(1)] };
  const value = (k) => (k === 'hp' ? male.baseStats.hp + 75 : male.baseStats[k] + 20);
  const status = { tab: 'status', mons: [{ stats: Object.fromEntries(['hp', 'atk', 'def', 'spa', 'spd', 'spe'].map((k) => [k, { value: String(value(k)), sp: '0' }])), up: null, down: null }, ...STATUS.mons.slice(1)] };
  const [team] = teamsFromReads(lex, [{ ...ability, t: 0 }, { ...status, t: 4 }]);
  assert.deepEqual([team.sets[0].species, team.sets[0].unsure.includes('species')], ['Indeedee', false]);
  const [female] = teamsFromReads(lex, [{ ...ability, t: 0 }]);
  assert.equal(female.sets[0].species, 'Indeedee-F'); // no stats shown: the picture is all there is
});

test('two teams looked at one after the other are two teams, not one that disagrees with itself', () => {
  const teams = teamsFromReads(lex, [{ ...LADDER_ABILITY, t: 0 }, { ...LADDER_STATUS, t: 3 }, { ...STATUS, t: 8 }, { ...ABILITY, t: 12 }]);
  assert.equal(teams.length, 2);
  assert.equal(teamPaste(teams[1]), FISKE);
  assert.match(teamPaste(teams[0]), /^SPs:/m);
});

test('a tab shown again settles what two showings disagreed on', () => {
  const edited = structuredClone(ABILITY);
  edited.mons[1].item = '文柚果';
  const reads = [{ ...ABILITY, t: 0 }, { ...STATUS, t: 5 }, { ...edited, t: 20 }];
  assert.equal(teamsFromReads(lex, reads)[0].sets[1].item, null);
  const [team] = teamsFromReads(lex, [...reads, { ...STATUS, t: 24 }, { ...edited, t: 28 }]);
  assert.equal(team.sets[1].item, 'Sitrus Berry');
  assert.deepEqual(team.sets[1].unsure, []);
});

test('the parser also gives the team as read so far, before any game uses it', () => {
  const rows = readLog(join(trackerDir, 'fixtures', 'ipad-ladder-1', 'ocr.jsonl'));
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-tracker-'));
  const given = (ocrRows, seen) => {
    const inPath = join(dir, 'ocr.jsonl'), teams = join(dir, 'teams-seen.jsonl'), out = join(dir, 'team.json');
    writeFileSync(inPath, [{ ...rows[0], liveStart: 5000 }, ...ocrRows].map((r) => JSON.stringify(r)).join('\n') + '\n');
    writeFileSync(teams, seen.map((r) => `${JSON.stringify(r)}\n`).join(''));
    execFileSync(process.execPath, ['parse.mjs', inPath, join(dir, 'turn-log.jsonl'), '--teams', teams, '--team-out', out], { cwd: trackerDir, stdio: 'pipe' });
    return JSON.parse(readFileSync(out, 'utf8'));
  };
  try {
    const nothing = [{ frame: 's0', i: 0, t: 0, choose: false, regions: {} }];
    assert.deepEqual(given(nothing, []), { team: null, visit: null, before: null });
    // The 狀態 tab names no Pokémon: a visit, and no team yet.
    assert.deepEqual(given(nothing, [{ at: 4990, teamScreen: LADDER_STATUS }]), { team: null, visit: { t: -10, tabs: ['status'], at: 4990 }, before: null });
    const [whole] = teamsFromReads(lex, [{ ...LADDER_ABILITY, t: -10 }, { ...LADDER_STATUS, t: -8 }]);
    const both = [{ at: 4990, teamScreen: LADDER_ABILITY }, { at: 4992, teamScreen: LADDER_STATUS }];
    const waiting = given(nothing, both);
    assert.deepEqual(waiting, { team: { t: -10, at: 4990, tabs: ['ability', 'status'], sets: teamCards(whole), paste: teamPaste(whole) }, visit: { t: -10, tabs: ['ability', 'status'], at: 4990 }, before: null });
    assert.deepEqual(waiting.team.sets[0], { species: 'Raichu', item: 'Raichunite Y', ability: 'Lightning Rod', nature: 'Modest', sps: '32 HP / 2 SpA / 32 Spe', moves: ['Thunderbolt', 'Protect', 'Fake Out', 'Nasty Plot'], unsure: [] });
    // Once a game has been read with it, that game's team is given beside it, to tell a change by.
    const played = given(rows.slice(1), both);
    assert.deepEqual(played.before, played.team.sets);
    // The menu opened again after the game, another team shown: the one before stays the game's.
    const after = rows.at(-1).t + 30;
    const next = given(rows.slice(1), [...both, { at: 5000 + after, teamScreen: ABILITY }]);
    assert.deepEqual([next.team.t, next.team.tabs, next.team.sets[0].species, next.before], [after, ['ability'], 'Charizard', played.before]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a half-read tab between two teams does not make them one, and a misread card does not make one team two', () => {
  const half = structuredClone(ABILITY);
  for (const i of [3, 4, 5]) half.mons[i].species = '';
  const teams = teamsFromReads(lex, [{ ...LADDER_ABILITY, t: 0 }, { ...half, t: 2 }, { ...ABILITY, t: 3 }]);
  assert.deepEqual(teams.map((x) => x.sets[0].species), ['Raichu', 'Charizard']);
  // Two cards read differently, and no more that both reads name: too few to call it another team.
  const other = structuredClone(half);
  for (const i of [0, 1]) other.mons[i].species = LADDER_ABILITY.mons[i].species;
  other.mons[2].species = '';
  assert.equal(teamsFromReads(lex, [{ ...half, t: 0 }, { ...other, t: 2 }]).length, 1);
});
