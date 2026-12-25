// Open team sheets on broadcasts: finding the panel in a frame, when to read it, the text as read -> catalog
// names -> pastes, which sheet is whose in each game, and what the review takes from them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SHEET, sheetAt, SheetGate, sheetBoxes, sheetSide } from '../reader/sheet.mjs';
import { loadLexicon } from '../lexicon.mjs';
import { assignSheets, sheetPaste, sheetsFromReads } from '../team-sheet.mjs';
import { formatReview, loadContext, reviewLog } from '../review.mjs';

const trackerDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const lex = loadLexicon();
const ctx = loadContext();
const readLog = (path) => readFileSync(path, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

// ---------- the panel in a frame ----------
// A dark frame with the sheet's six title bars and nature boxes painted where a broadcast draws them.
function frameWith({ side = 'right', width = 1280, height = 720, cards = 6, titleColour = SHEET.headerColour } = {}) {
  const data = new Uint8Array(width * height * 3).fill(20);
  const k = width / 1280;
  const paint = ([x, y, w, h], rgb) => {
    for (let j = Math.floor(y * k); j < Math.ceil((y + h) * k); j++) for (let i = Math.floor(x * k); i < Math.ceil((x + w) * k); i++) data.set(rgb, (j * width + i) * 3);
  };
  const shift = side === 'left' ? SHEET.leftShift : 0;
  SHEET.rows.flatMap((y) => SHEET.cols.map((x) => [x + shift, y])).slice(0, cards).forEach(([x, y]) => {
    paint([x, y, 290, 30], titleColour);
    paint([x + 100, y + 37, 66, 24], [220, 205, 210]);
  });
  return { data, width, height };
}

test('a complete sheet is found on either half of the picture, at any frame size', () => {
  assert.equal(sheetSide(frameWith({ side: 'right' })), 'right');
  assert.equal(sheetSide(frameWith({ side: 'left' })), 'left');
  assert.equal(sheetSide(frameWith({ side: 'left', width: 1920, height: 1080 })), 'left');
});

test('a sheet still sliding in, or a red backdrop, is not a sheet', () => {
  assert.equal(sheetSide(frameWith({ cards: 5 })), null);
  assert.equal(sheetSide(frameWith({ titleColour: [190, 30, 50] })), null);
  assert.equal(sheetSide(frameWith({ cards: 0 })), null);
});

// A sheet as the stills show it (a title bar from 4 to 25 below a card's origin, the white nature box), drawn `dx`, `dy`
// away from where the picture's box says it is.
function sheetOff({ dx = 0, dy = 0, side = 'right', width = 1280, height = 720 } = {}) {
  const data = new Uint8Array(width * height * 3).fill(20), k = width / 1280, shift = side === 'left' ? SHEET.leftShift : 0;
  const paint = ([x, y, w, h], rgb) => {
    for (let j = Math.round((y + dy) * k); j < Math.round((y + dy + h) * k); j++) for (let i = Math.round((x + dx) * k); i < Math.round((x + dx + w) * k); i++) {
      if (i >= 0 && j >= 0 && i < width && j < height) data.set(rgb, (j * width + i) * 3);
    }
  };
  for (const y of SHEET.rows) for (const x of SHEET.cols) {
    paint([x + shift + 1, y + 4, 295, 21], SHEET.headerColour);
    const [nx, ny, nw, nh] = SHEET.fields.nature;
    paint([x + shift + nx, y + ny, nw, nh], [250, 250, 250]);
  }
  return { data, width, height };
}

// 2026-12-26: a team was not read from a video whose picture stood 13 px off its box. Measured on eight broadcast
// stills: with the box 13 px off a sheet was not seen or gave none of its 48 paste lines.
test('a sheet that stands a few pixels off the picture\'s box is found where it stands, and read there', () => {
  for (const [dx, dy, side, width, height] of [[0, 13, 'right', 1280, 720], [0, -13, 'left', 1280, 720], [-13, 0, 'left', 1280, 720], [10, -10, 'right', 1280, 720], [-9, 18, 'right', 1920, 1080]]) {
    const f = sheetOff({ dx, dy, side, width, height }), k = width / 1280, at = sheetAt(f);
    assert.equal(at?.side, side, `${dx},${dy} ${side}`);
    assert.ok(Math.abs(at.area.cx - dx * k) <= 3 * k && Math.abs(at.area.cy - dy * k) <= 2 * k, `${[at.area.cx, at.area.cy]} for ${[dx * k, dy * k]}`);
    // The boxes that are read follow it.
    const [, species] = sheetBoxes(at.area, side), [, where] = sheetBoxes(sheetOff({ side, width, height }), side);
    assert.ok(Math.abs(species.box[0] - where.box[0] - dx * k) <= 3 * k && Math.abs(species.box[1] - where.box[1] - dy * k) <= 2 * k);
  }
  // In its place it stays there, and what is no sheet is none wherever it is looked for.
  const inPlace = sheetAt(sheetOff());
  assert.deepEqual([inPlace.side, inPlace.area.cx, inPlace.area.cy], ['right', 0, 0]);
  assert.equal(sheetAt(frameWith({ cards: 0 })), null);
  assert.equal(sheetAt(frameWith({ titleColour: [190, 30, 50] })), null);
  // Found once, it is looked for there first; a picture without it gives none again.
  const f = sheetOff({ dy: 13 }), first = sheetAt(f);
  assert.deepEqual(sheetAt(f, first).area.cy, first.area.cy);
  assert.equal(sheetAt(frameWith({ cards: 0 }), first), null);
  // While it stays there it is not looked for again: also from a box too far off to find it from.
  assert.equal(sheetAt({ ...f, cx: 0, cy: -60, cw: 1280, ch: 720 }), null);
  assert.equal(sheetAt({ ...f, cx: 0, cy: -60, cw: 1280, ch: 720 }, first)?.area.cy, first.area.cy);
});

test('the boxes to read follow the panel: one name, then eight fields for each of six cards', () => {
  const right = sheetBoxes(frameWith(), 'right'), left = sheetBoxes(frameWith(), 'left');
  assert.equal(right.length, 1 + 6 * 8);
  assert.deepEqual(right.map((b) => b.box[0] + SHEET.leftShift), left.map((b) => b.box[0]));
});

test('a sheet is read once it holds still, every 2 s while shown, at most 3 times a showing', () => {
  const gate = new SheetGate();
  const at = (pairs) => pairs.map(([side, t]) => gate.next(side, t));
  // 4 samples a second: the first complete sample only arms it.
  assert.deepEqual(at([[null, 0], ['right', 0.25], ['right', 0.5], ['right', 0.75], ['right', 2.5], ['right', 4.5], ['right', 6.5], ['right', 9]]),
    [false, false, true, false, true, true, false, false]);
  // The other player's sheet is a new showing.
  assert.deepEqual(at([[null, 10], ['left', 10.25], ['left', 10.5]]), [false, false, true]);
});

test('the next player\'s sheet on the same half, straight after, is a new showing', () => {
  const gate = new SheetGate();
  const a = Array(24).fill(100), b = a.map((v, i) => (i % 3 ? v : 160)), noisy = a.map((v, i) => v + (i % 2 ? 2 : -2));
  const at = (pairs) => pairs.map(([t, key]) => gate.next('right', t, key));
  assert.deepEqual(at([[0, a], [0.25, a], [2.25, noisy], [4.25, a], [6.25, a], [6.5, b], [6.75, b], [8.75, b]]),
    [false, true, true, true, false, true, false, true]);
});

// ---------- text -> pastes ----------
const mon = (species, ability, nature, moves, item) => ({ species, ability, nature, moves, item });
// Jude Lee's sheet (Gdańsk 2027) as the recogniser read it: all caps species, spaces dropped here and there.
const JUDE = { side: 'left', player: 'JUDE LEE', mons: [
  mon('FLOETTE', 'Flower Veil', 'Modest', ['Dazzling Gleam', 'Draining Kiss', 'Calm Mind', 'Protect'], 'Floettite'),
  mon('GARCHOMP', 'Rough Skin', 'Adamant', ['Stomping Tantrum', 'Scale Shot', 'Protect', 'Rock Slide'], 'Garchompite'),
  mon('KINGAMBIT', 'Defiant', 'Adamant', ['Kowtow Cleave', 'Swords Dance', 'Sucker Punch', 'Protect'], 'Life rb'),
  mon('INCINEROAR', 'Intimidate', 'Sassy', ['FlareBlitz', 'Fake Out', 'Parting Shot', 'Helping Hand'], 'Sitrus Berrg'),
  mon('SNEASLER', 'Poison Touch', 'Jolly', ['Dire Claw', 'Fake Out', 'Coaching', 'lose Combat'], 'Focus Sash'),
  mon('RILLABOOM', 'Grassy Surge', 'Adamant', ['Wood Hammer', 'High Horsepower', 'Fake Out', 'Grassy Glide'], 'Miracle Seed'),
] };
// An opponent sharing Floette, Kingambit and Incineroar with him; Indeedee shown with its form in brackets.
const LIAM = { side: 'right', player: 'LIAM SMITH', mons: [
  mon('GLIMMORA', 'Toxic Debris', 'Modest', ['Power Gem', 'Sludge Bomb', 'Spiky Shield', 'Earth Power'], 'Focus Sash'),
  mon('WHIMSICOTT', 'Prankster', 'Timid', ['Tailwind', 'Moonblast', 'Encore', 'Protect'], 'Mental Herb'),
  mon('FLOETTE', 'Flower Veil', 'Modest', ['Moonblast', 'Calm Mind', 'Protect', 'Light of Ruin'], 'Floettite'),
  mon('INDEEDEE (FEMALE)', 'Psychic Surge', 'Bold', ['Follow Me', 'Psychic', 'Helping Hand', 'Protect'], 'Psychic Seed'),
  mon('KINGAMBIT', 'Defiant', 'Adamant', ['Kowtow Cleave', 'Sucker Punch', 'Iron Head', 'Protect'], 'Black Glasses'),
  mon('INCINEROAR', 'Intimidate', 'Careful', ['Fake Out', 'Knock Off', 'Parting Shot', 'Flare Blitz'], 'Sitrus Berry'),
] };

test('a sheet read as text becomes a paste of catalog names', () => {
  const [sheet] = sheetsFromReads(lex, [JUDE]);
  assert.equal(sheetPaste(sheet).split('\n\n')[2], 'Kingambit @ Life Orb\nAbility: Defiant\nLevel: 50\nAdamant Nature\n- Kowtow Cleave\n- Swords Dance\n- Sucker Punch\n- Protect');
  assert.deepEqual(sheet.sets.map((s) => s.species), ['Floette', 'Garchomp', 'Kingambit', 'Incineroar', 'Sneasler', 'Rillaboom']);
  assert.deepEqual(sheet.sets[3].moves[0], 'Flare Blitz');
  assert.deepEqual(sheet.sets[4].moves[3], 'Close Combat');
  assert.ok(sheet.sets.every((s) => !s.unsure.length));
});

test('a form in brackets names the form, and male is the plain species', () => {
  const [liam] = sheetsFromReads(lex, [LIAM]);
  assert.equal(liam.sets[3].species, 'Indeedee-F');
  const [male] = sheetsFromReads(lex, [{ ...LIAM, mons: LIAM.mons.map((m, i) => (i === 3 ? { ...m, species: 'INDEEDEE (MALE)' } : m)) }]);
  assert.equal(male.sets[3].species, 'Indeedee');
});

test('a form in words names the form of that species, whatever stands around it', () => {
  const set = (text) => sheetsFromReads(lex, [{ ...LIAM, mons: LIAM.mons.map((m, i) => (i === 3 ? { ...m, species: text } : m)) }])[0].sets[3];
  const named = (text) => set(text).species;
  assert.deepEqual(['NINETALES (ALOLAN FORM)', 'ARCANINE (HISUIAN FORM)', 'ROTOM (WASH ROTOM)', 'LYCANROC (DUSK FORM)', 'TAUROS (PALDEAN FORM - AQUA BREED)', 'TOXTRICITY (LOW KEY FORM)', 'GOURGEIST (JUMBO SIZE)', 'INDEEDEE (FEMAIE)'].map(named),
    ['Ninetales-Alola', 'Arcanine-Hisui', 'Rotom-Wash', 'Lycanroc-Dusk', 'Tauros-Paldea-Aqua', 'Toxtricity-Low-Key', 'Gourgeist-Super', 'Indeedee-F']);
  // Words that name the plain form, a form the same in battle, or one taken during a battle: the species as printed.
  assert.deepEqual(['LYCANROC (MIDDAY FORM)', 'TATSUGIRI (CURLY FORM)', 'TATSUGIRI (DROOPY FORM)', 'MAUSHOLD (FAMILY OF FOUR)', 'PALAFIN (HERO FORM)', 'FLOETTE (ETERNAL FLOWER)'].map(named),
    ['Lycanroc', 'Tatsugiri', 'Tatsugiri', 'Maushold', 'Palafin', 'Floette']);
  // Part of a form's words is enough when no other form has them; words several forms share settle none.
  assert.deepEqual([named('TAUROS (COMBAT BREED)'), set('TAUROS (COMBAT BREED)').unsure.includes('species')], ['Tauros-Paldea-Combat', false]);
  assert.deepEqual([named('TAUROS (PALDEAN FORM)'), set('TAUROS (PALDEAN FORM)').unsure.includes('species')], ['Tauros', true]);
});

test('reads of one showing are merged, the most common reading of a field winning', () => {
  const bad = { ...JUDE, player: 'JUDELEE', mons: JUDE.mons.map((m, i) => (i === 0 ? { ...m, item: 'Leftovers' } : m)) };
  const sheets = sheetsFromReads(lex, [{ ...JUDE, t: 1 }, { ...bad, t: 3 }, { ...JUDE, t: 5 }, { ...LIAM, t: 9 }]);
  assert.equal(sheets.length, 2);
  assert.equal(sheets[0].reads, 3);
  assert.equal(sheets[0].sets[0].item, 'Floettite');
});

test('two players whose names read a letter or two apart keep their own sheets', () => {
  const sheets = sheetsFromReads(lex, [JUDE, { ...LIAM, player: 'JUDE LEO' }, { ...LIAM, player: '' }]);
  assert.deepEqual(sheets.map((s) => [s.reads, s.sets[0].species]), [[1, 'Floette'], [2, 'Glimmora']]);
});

test('two teams sharing five species stay two sheets, and a sheet shown again joins its first showing', () => {
  const swap = (r, i, m) => ({ ...r, mons: r.mons.map((x, j) => (j === i ? m : x)) });
  // Same side, one after the other (the desk shows both players on the right half), five species in common.
  const twin = { ...swap(JUDE, 5, LIAM.mons[0]), player: 'ALEX', side: 'left' };
  const sheets = sheetsFromReads(lex, [{ ...JUDE, t: 1 }, { ...JUDE, t: 3 }, { ...twin, t: 20 }, { ...twin, t: 22 }, { ...twin, t: 24 }, { ...JUDE, t: 600 }]);
  assert.deepEqual(sheets.map((s) => [s.player, s.reads, s.sets[5].species]), [['JUDE LEE', 3, 'Rillaboom'], ['ALEX', 3, 'Glimmora']]);
  // Straight after each other on the same half: still two sheets.
  const quick = sheetsFromReads(lex, [{ ...JUDE, t: 1 }, { ...JUDE, t: 3 }, { ...LIAM, side: 'left', t: 6 }, { ...LIAM, side: 'left', t: 8 }]);
  assert.deepEqual(quick.map((s) => [s.reads, s.sets[0].species]), [[2, 'Floette'], [2, 'Glimmora']]);
});

test('a reading the snapper was sure of beats more reads it was not sure of', () => {
  const misread = (m) => ({ ...JUDE, mons: JUDE.mons.map((x, i) => (i === 2 ? m(x) : x)) });
  const at = (r, t) => ({ ...r, t });
  const item = sheetsFromReads(lex, [at(misread((x) => ({ ...x, item: 'Leftov' })), 1), at(misread((x) => ({ ...x, item: 'Leftov' })), 3), at(JUDE, 5)])[0].sets[2];
  assert.equal(item.item, 'Life Orb');
  assert.deepEqual(item.unsure, []);
  // A species misread the same way twice: the card's other fields come from the read that named it right.
  const sp = sheetsFromReads(lex, [at(misread((x) => ({ ...x, species: 'KLINGKLANG', ability: 'Def', moves: ['Kow', 'Swo', 'Suc', 'Pro'] })), 1),
    at(misread((x) => ({ ...x, species: 'KLINGKLANG', ability: 'Def', moves: ['Kow', 'Swo', 'Suc', 'Pro'] })), 3), at(JUDE, 5)])[0].sets[2];
  assert.equal(sp.species, 'Kingambit');
  assert.deepEqual(sp.moves, ['Kowtow Cleave', 'Swords Dance', 'Sucker Punch', 'Protect']);
  assert.deepEqual(sp.unsure, []);
});

test('outside the species\' own abilities and moves, only an exact reading is sure', () => {
  const garchomp = (ability, move) => ({ ...JUDE, mons: JUDE.mons.map((m, i) => (i === 1 ? { ...m, ability, moves: [move, ...m.moves.slice(1)] } : m)) });
  // Intimidate is not one of Garchomp's: read one letter short it is not taken for sure.
  const near = sheetsFromReads(lex, [garchomp('Intimidat', 'Thunderbolf')])[0].sets[1];
  assert.deepEqual(near.unsure, ['ability', 'move1']);
  const exact = sheetsFromReads(lex, [garchomp('Intimidate', 'Thunderbolt')])[0].sets[1];
  assert.deepEqual([exact.ability, exact.moves[0], exact.unsure], ['Intimidate', 'Thunderbolt', []]);
});

test('a field no read was sure of is left out of the paste, a misread species with its whole set', () => {
  const garbled = { ...JUDE, mons: JUDE.mons.map((m, i) => (i === 0 ? { ...m, item: 'Rcky lleit Xq' } : i === 1 ? { ...m, species: 'QWZXK' } : m)) };
  const [sheet] = sheetsFromReads(lex, [garbled]);
  assert.deepEqual(sheet.sets[0].unsure, ['item']);
  const paste = sheetPaste(sheet);
  assert.match(paste, /^Floette\nAbility: Flower Veil\n/);
  assert.doesNotMatch(paste, /Garchomp/);
  assert.equal(paste.split('\n\n').length, 5);
});

test('sheets go to the sides by the species each side used, even when the teams share some', () => {
  const sheets = sheetsFromReads(lex, [JUDE, LIAM]);
  const base = (n) => n.replace(/-Mega$/, '');
  // Only a shared species seen on one side, but the other sheet is clearly his: the pair decides.
  assert.deepEqual(Object.fromEntries(Object.entries(assignSheets(sheets, { you: ['Rillaboom', 'Floette'], opp: ['Floette-Mega'] }, base)).map(([k, v]) => [k, v?.player])),
    { you: 'JUDE LEE', opp: 'LIAM SMITH' });
  assert.deepEqual(Object.fromEntries(Object.entries(assignSheets(sheets, { you: ['Glimmora'], opp: ['Sneasler', 'Garchomp'] }, base)).map(([k, v]) => [k, v?.player])),
    { you: 'LIAM SMITH', opp: 'JUDE LEE' });
  // A sheet from another match that shares only Incineroar with the side is not that side's.
  assert.equal(assignSheets(sheets, { you: ['Incineroar', 'Amoonguss', 'Tornadus'], opp: [] }, base).you, null);
  // Nothing in common with either side: no sheet.
  assert.deepEqual(assignSheets(sheets, { you: ['Pikachu'], opp: [] }, base), { you: null, opp: null });
});

// ---------- through the parser ----------
test('a sheet the app looked at stands in for the live reader, and never outvotes one it read', () => {
  const rows = readFileSync(join(trackerDir, 'fixtures', 'floette-window2', 'ocr.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const [jude, liam] = sheetsFromReads(lex, [JUDE, LIAM]).map(sheetPaste);
  // Jude's sheet as a look during a slide-in could read it: other items throughout.
  const garbled = { ...JUDE, mons: JUDE.mons.map((m) => ({ ...m, item: 'Leftovers' })) };
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-tracker-'));
  const parsed = (read, seen) => {
    const inPath = join(dir, 'ocr.jsonl'), out = join(dir, 'turn-log.jsonl'), teams = join(dir, 'teams-seen.jsonl');
    let n = 0;
    writeFileSync(inPath, rows.map((r, i) => JSON.stringify(i ? (r.regions && n < read.length ? { ...r, sheet: read[n++] } : r) : { ...r, liveStart: 5000 })).join('\n') + '\n');
    writeFileSync(teams, seen.map((sheet, i) => `${JSON.stringify({ at: 4980 + i, sheet })}\n`).join(''));
    execFileSync(process.execPath, ['parse.mjs', inPath, out, '--teams', teams], { cwd: trackerDir, stdio: 'pipe' });
    return readLog(out).filter((e) => e.type === 'match').map((m) => [m.yourTeam, m.oppSheet]);
  };
  try {
    for (const got of parsed([], [JUDE, LIAM])) assert.deepEqual(got, [jude, liam]);
    for (const got of parsed([JUDE], [garbled, garbled, garbled, LIAM])) assert.deepEqual(got, [jude, liam]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the parser puts each player\'s sheet and name on every game of a broadcast, and changes nothing else', () => {
  const rows = readFileSync(join(trackerDir, 'fixtures', 'floette-window2', 'ocr.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  // The fixture's own side used Floette, Incineroar, Rillaboom and Sneasler; its opponent Glimmora, Whimsicott,
  // Floette and Indeedee. The sheets are shown once, before game 2.
  let n = 0;
  const withSheets = rows.map((r) => (r.regions && r.t >= 300 && n < 4 ? { ...r, sheet: n++ % 2 ? LIAM : JUDE } : r));
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-tracker-'));
  try {
    const inPath = join(dir, 'ocr.jsonl'), out = join(dir, 'turn-log.jsonl');
    writeFileSync(inPath, withSheets.map((r) => JSON.stringify(r)).join('\n') + '\n');
    execFileSync(process.execPath, ['parse.mjs', inPath, out], { cwd: trackerDir, stdio: 'pipe' });
    const log = readLog(out);
    const saved = readLog(join(trackerDir, 'fixtures', 'floette-window2', 'turn-log.jsonl'));
    const matches = log.filter((e) => e.type === 'match');
    assert.equal(matches.length, 3);
    const [jude, liam] = sheetsFromReads(lex, [JUDE, LIAM]).map(sheetPaste);
    for (const m of matches) {
      assert.equal(m.yourTeam, jude);
      assert.equal(m.oppSheet, liam);
    }
    // Each player's name too, where the battle text gave none.
    const read = saved.filter((e) => e.type === 'match').map((m) => m.players);
    assert.deepEqual(matches.map((m) => m.players), read.map((p) => ({ you: p.you ?? JUDE.player, opp: p.opp ?? LIAM.player })));
    assert.ok(read.some((p) => p.opp) && read.some((p) => !p.opp));
    const strip = ({ yourTeam, oppSheet, video, players, ...e }) => e;
    assert.deepEqual(log.map(strip), saved.map(strip));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- in the review ----------
test('the review checks only the opponent\'s sheet item, ability and nature', () => {
  const log = (oppSheet) => [
    { type: 'match', conf: 'sure', players: {}, yourTeam: '', ...(oppSheet ? { oppSheet } : {}) },
    { type: 'turn', n: 1, conf: 'sure', field: {}, active: { you: { left: { species: 'Politoed', hp: { cur: 197, max: 197 } } }, opp: { left: { species: 'Sneasler', hp: { pct: 100 } } } } },
    { type: 'move', conf: 'sure', side: 'opp', slot: 'left', species: 'Sneasler', move: 'Close Combat', targets: ['you.left'] },
    { type: 'hp', conf: 'sure', side: 'you', slot: 'left', species: 'Politoed', from: 197, to: 60, unit: 'hp', cause: 'move' },
    { type: 'move', conf: 'sure', side: 'you', slot: 'left', species: 'Politoed', move: 'Scald', targets: ['opp.left'] },
  ];
  const team = 'Politoed @ Sitrus Berry\nAbility: Drizzle\nSPs: 32 HP / 12 Def / 22 SpA\nModest Nature\n- Scald\n';
  const sheet = 'Sneasler @ Focus Sash\nAbility: Poison Touch\nLevel: 50\nAdamant Nature\n- Close Combat';
  const sets = (r) => { const v = r.verdicts.find((x) => x.species === 'Sneasler'); return [...v.fitting, ...v.best]; };
  const without = sets(reviewLog(ctx, log(null), { teamPaste: team }));
  assert.ok(without.some((c) => !c.spread.startsWith('Adamant:') || c.item !== 'Focus Sash'));
  const withSheet = reviewLog(ctx, log(sheet), { teamPaste: team });
  assert.ok(sets(withSheet).length > 0);
  assert.ok(sets(withSheet).every((c) => c.spread.startsWith('Adamant:') && c.item === 'Focus Sash' && c.state.ability?.name === 'Poison Touch'));
  assert.deepEqual(withSheet.verdicts.find((x) => x.species === 'Sneasler').sheet, ['item', 'ability', 'nature']);
  assert.match(formatReview(withSheet), /Item, ability and nature from the open team sheet/);
  // A Mega form: the sheet's base-form ability is not its own; only the nature carries over.
  const mega = [...log(null)].map((e) => (e.species === 'Sneasler' ? { ...e, species: 'Kangaskhan-Mega' } : e.active?.opp ? { ...e, active: { ...e.active, opp: { left: { species: 'Kangaskhan-Mega', hp: { pct: 100 } } } } } : e));
  mega[0] = { ...mega[0], oppSheet: 'Kangaskhan @ Kangaskhanite\nAbility: Scrappy\nLevel: 50\nAdamant Nature\n- Fake Out' };
  mega[2] = { ...mega[2], move: 'Double-Edge' };
  const kanga = reviewLog(ctx, mega, { teamPaste: team }).verdicts.find((x) => x.species === 'Kangaskhan');
  assert.deepEqual(kanga.sheet, ['nature']);
  assert.ok([...kanga.fitting, ...kanga.best].every((c) => c.state.ability?.name === 'Parental Bond' && c.spread.startsWith('Adamant:')));
  // Other forms are on the sheet as themselves: item, ability and nature all hold.
  const rotom = [...log(null)].map((e) => (e.species === 'Sneasler' ? { ...e, species: 'Rotom-Wash', move: e.type === 'move' ? 'Hydro Pump' : e.move } : e.active?.opp ? { ...e, active: { ...e.active, opp: { left: { species: 'Rotom-Wash', hp: { pct: 100 } } } } } : e));
  rotom[0] = { ...rotom[0], oppSheet: 'Rotom-Wash @ Choice Scarf\nAbility: Levitate\nLevel: 50\nModest Nature\n- Hydro Pump' };
  const wash = reviewLog(ctx, rotom, { teamPaste: team }).verdicts.find((x) => x.species === 'Rotom-Wash');
  assert.deepEqual(wash.sheet, ['item', 'ability', 'nature']);
  assert.ok([...wash.fitting, ...wash.best].every((c) => c.item === 'Choice Scarf'));
  const noItem = reviewLog(ctx, log(sheet.replace(' @ Focus Sash', '')), { teamPaste: team });
  assert.match(formatReview(noItem), /\nAbility and nature from the open team sheet/);
});

test('the review says which of your fields came from your open team sheet, and that its stat points are assumed', () => {
  const log = [
    { type: 'match', conf: 'sure', profile: 'player-zh', players: {}, yourTeam: 'Politoed @ Sitrus Berry\nAbility: Drizzle\nLevel: 50\nModest Nature\n- Scald' },
    { type: 'turn', n: 1, conf: 'sure', field: {}, active: { you: { left: { species: 'Politoed', hp: { pct: 100 } } }, opp: { left: { species: 'Sneasler', hp: { pct: 100 } } } } },
    { type: 'move', conf: 'sure', side: 'opp', slot: 'left', species: 'Sneasler', move: 'Close Combat', targets: ['you.left'] },
    { type: 'move', conf: 'sure', side: 'you', slot: 'left', species: 'Politoed', move: 'Scald', targets: ['opp.left'] },
  ];
  const text = formatReview(reviewLog(ctx, log));
  assert.match(text, /- Politoed: assumed .*; item, ability and nature from the open team sheet/);
  assert.match(text, /The open team sheet does not show stat points, so yours are assumed/);
  // A team preview gives only items: nothing is said about a sheet.
  const preview = formatReview(reviewLog(ctx, [{ ...log[0], yourTeam: 'Politoed @ Sitrus Berry' }, ...log.slice(1)]));
  assert.doesNotMatch(preview, /open team sheet/);
});
