// Icons in the parser: the reader writes which Pokémon each plate's icon shows (`icons` on an ocr.jsonl line), and the
// parser uses it to name a nicknamed Pokémon that no Mega line or team paste explains. No game art here: the saved
// fixtures get the `icons` a reader with the matcher would have written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const trackerDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const readLog = (path) => readFileSync(path, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const saved = (fixture) => readLog(join(trackerDir, 'fixtures', fixture, 'turn-log.jsonl'));
const bare = ({ raw, nicknames, video, ...e }) => e;

// A saved fixture read again by the parser, each reader line first passed through `change`.
function parseChanged(fixture, change, team = null) {
  const rows = readFileSync(join(trackerDir, 'fixtures', fixture, 'ocr.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-tracker-'));
  try {
    const inPath = join(dir, 'ocr.jsonl'), out = join(dir, 'turn-log.jsonl');
    writeFileSync(inPath, rows.map((r) => JSON.stringify(r.regions ? change(r) : r)).join('\n') + '\n');
    if (team) writeFileSync(join(dir, 'team.txt'), team);
    execFileSync(process.execPath, ['parse.mjs', inPath, out, ...(team ? ['--team', join(dir, 'team.txt')] : [])], { cwd: trackerDir, stdio: 'pipe' });
    return readLog(out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
// Where the game shows a Pokémon's name: battle text, the ability and item banner, the HP plates.
const SHOWN = ['msg', 'ability', 'you_left', 'you_right', 'opp_left', 'opp_right'];
const PLATES = ['you_left', 'you_right', 'opp_left', 'opp_right'];
const retext = (row, edit) => ({ ...row, regions: Object.fromEntries(Object.entries(row.regions).map(([k, ls]) =>
  [k, SHOWN.includes(k) ? ls.map((l) => ({ ...l, text: edit(l.text, k) })) : ls])) });
const icon = (species, more = {}) => ({ species, shiny: false, score: 14.2, margin: 21.5, ...more });
// The plates whose text holds `name` get the icon the reader would have matched there.
const withIcons = (row, name, entry, keep = () => true) => {
  const icons = { ...row.icons };
  for (const p of PLATES) if ((row.regions[p] ?? []).some((l) => l.text.includes(name)) && keep(row)) icons[p] = entry;
  return Object.keys(icons).length ? { ...row, icons } : row;
};

const onPlates = (row, edit) => ({ ...row, regions: Object.fromEntries(Object.entries(row.regions).map(([k, ls]) =>
  [k, PLATES.includes(k) ? ls.map((l) => ({ ...l, text: edit(l.text) })) : ls])) });
// iPad ladder fixture. Politoed (蚊香蛙皇) never Mega Evolves, so no battle line states its species.
const politoedAs = (nick) => (text) => text.replaceAll('蚊香蛙皇', nick);

for (const nick of ['呱呱', 'Frog', '呱1', '蛙']) {
  test(`a nicknamed Pokémon is logged under the species its plate icon shows: ${nick}`, () => {
    const want = saved('ipad-ladder-1');
    const noIcons = parseChanged('ipad-ladder-1', (r) => retext(r, politoedAs(nick)));
    assert.ok(noIcons.filter((e) => e.species === 'Politoed').length < want.filter((e) => e.species === 'Politoed').length, 'without icons the nickname hides the species');
    const log = parseChanged('ipad-ladder-1', (r) => withIcons(retext(r, politoedAs(nick)), nick, icon('Politoed')));
    assert.deepEqual(log.map(bare), want.map(bare));
    assert.deepEqual(log[0].nicknames, { you: { [nick]: 'Politoed' } });
  });
}

test('the opponent\'s nicknamed Pokémon is named by its icon too', () => {
  const butler = (text) => text.replace(/愛[嘗管][待侍]/g, 'Butler');
  const log = parseChanged('ipad-ladder-1', (r) => withIcons(retext(r, butler), 'Butler', icon('Indeedee', { shiny: true })));
  assert.deepEqual(log.map(bare), saved('ipad-ladder-1').map(bare));
  assert.deepEqual(log[0].nicknames, { opp: { Butler: 'Indeedee' } });
});

test('a Mega icon names the base species, as the game\'s text does', () => {
  // The plates say 小蟲隊長; the Mega line is misread, so it explains another spelling only.
  const edit = (text, region) => text.replace(/(?<!超級)具甲武者(?!進化石)/g, region === 'msg' && /超級進化/.test(text) ? '小蟲隊畏' : '小蟲隊長');
  const log = parseChanged('ipad-ladder-1', (r) => withIcons(retext(r, edit), '小蟲隊長', icon('Golisopod-Mega')));
  assert.deepEqual(log.map(bare), saved('ipad-ladder-1').map(bare));
  assert.deepEqual(log[0].nicknames, { you: { 小蟲隊長: 'Golisopod', 小蟲隊畏: 'Golisopod' } });
});

test('icons that agree with the names on the plates change nothing, misread names included', () => {
  // The fixture's plates misread some names (愛嘗待 and 愛管待 for 愛管侍, 水前羅 for 水箭龜): not nicknames.
  const names = { 蚊香蛙皇: 'Politoed', 具甲武者: 'Golisopod', 幽尾玄魚: 'Basculegion', 一家鼠: 'Maushold', 大扭拉: 'Sneasler',
    愛嘗待: 'Indeedee', 愛管待: 'Indeedee', 水箭: 'Blastoise', 水前: 'Blastoise', 金剛猩: 'Rillaboom', 金剧猩: 'Rillaboom' };
  const log = parseChanged('ipad-ladder-1', (r) => Object.entries(names).reduce((row, [zh, sp]) => withIcons(row, zh, icon(sp)), r));
  assert.deepEqual(log.map(bare), saved('ipad-ladder-1').map(bare));
  assert.ok(!('nicknames' in log[0]), JSON.stringify(log[0].nicknames));
});

test('a correctly read species name is not renamed by a wrong icon', () => {
  const log = parseChanged('ipad-ladder-1', (r) => withIcons(r, '具甲武者', icon('Sableye')));
  assert.deepEqual(log.map(bare), saved('ipad-ladder-1').map(bare));
  assert.ok(!('nicknames' in log[0]), JSON.stringify(log[0].nicknames));
});

test('what the Mega line says about a name wins over the icons', () => {
  const edit = (text) => text.replace(/(?<!超級)具甲武者(?!進化石)/g, '小蟲隊長');
  const log = parseChanged('ipad-ladder-1', (r) => withIcons(retext(r, edit), '小蟲隊長', icon('Sableye')));
  assert.deepEqual(log[0].nicknames, { you: { 小蟲隊長: 'Golisopod' } });
  assert.deepEqual(log.map(bare), saved('ipad-ladder-1').map(bare));
});

test('a plate text that only resembles another species is named by its icon', () => {
  // 班基拉期 is one glyph from Tyranitar's name; the icon shows the opponent's Sneasler.
  const edit = (text) => text.replaceAll('大扭拉', '班基拉期');
  const misled = parseChanged('ipad-ladder-1', (r) => onPlates(r, edit));
  assert.ok(misled.some((e) => JSON.stringify(e).includes('Tyranitar')));
  const log = parseChanged('ipad-ladder-1', (r) => withIcons(onPlates(r, edit), '班基拉期', icon('Sneasler')));
  assert.deepEqual(log.map(bare), saved('ipad-ladder-1').map(bare));
  assert.ok(!('nicknames' in log[0]));
});

// The first choose screen that shows Politoed: the few samples the reader takes of it, one after another.
const firstScreen = () => { let t0 = null; return (row) => { t0 ??= row.t; return row.t - t0 < 1; }; };

test('text over a plate on one choose screen (a video caption) is not a nickname', () => {
  const first = firstScreen();
  let n = 0;
  const log = parseChanged('ipad-ladder-1', (r) => {
    const seen = PLATES.some((p) => (r.regions[p] ?? []).some((l) => l.text === '蚊香蛙皇'));
    if (!seen || !first(r)) return r;
    n++;
    return withIcons(onPlates(r, politoedAs('我後面')), '我後面', icon('Politoed'));
  });
  assert.ok(n >= 2, 'the screen is sampled more than once');
  assert.ok(!('nicknames' in log[0]), JSON.stringify(log[0].nicknames));
  assert.deepEqual(log.map(bare), saved('ipad-ladder-1').map(bare)); // the icon still names the plate
});

test('a name seen on one choose screen is a nickname when the battle text calls a Pokémon by it', () => {
  const first = firstScreen();
  const log = parseChanged('ipad-ladder-1', (r) => {
    const row = retext(r, politoedAs('呱呱'));
    const seen = PLATES.some((p) => (row.regions[p] ?? []).some((l) => l.text === '呱呱'));
    return seen && first(row) ? withIcons(row, '呱呱', icon('Politoed')) : row;
  });
  assert.deepEqual(log[0].nicknames, { you: { 呱呱: 'Politoed' } });
  assert.deepEqual(log.map(bare), saved('ipad-ladder-1').map(bare));
});

test('an icon that could be several Pokémon does not name a nickname', () => {
  const several = parseChanged('ipad-ladder-1', (r) => withIcons(retext(r, politoedAs('呱呱')), '呱呱', icon('Politoed', { alike: ['Sableye'] })));
  assert.ok(!('nicknames' in several[0]));
});

test('a name the icons give to two species is left as read', () => {
  let n = 0;
  const log = parseChanged('ipad-ladder-1', (r) => {
    const row = retext(r, politoedAs('呱呱'));
    const seen = PLATES.some((p) => (row.regions[p] ?? []).some((l) => l.text.includes('呱呱')));
    return seen ? withIcons(row, '呱呱', icon(n++ % 2 ? 'Politoed' : 'Sableye')) : row;
  });
  assert.ok(n >= 4);
  assert.ok(!('nicknames' in log[0]), JSON.stringify(log[0].nicknames));
});

test('the numbers and marks beside a name are not taken for a nickname', () => {
  // The iPad plate box also holds the HP digits and the gender mark; with the name unread they are all that is left.
  const dropName = (r) => ({ ...r, regions: Object.fromEntries(Object.entries(r.regions).map(([k, ls]) => [k, PLATES.includes(k) ? ls.filter((l) => !l.text.includes('幽尾玄魚') || r.i % 2) : ls])) });
  const log = parseChanged('ipad-ladder-1', (r) => {
    const had = withIcons(r, '幽尾玄魚', icon('Basculegion'));
    return { ...dropName(r), ...(had.icons ? { icons: had.icons } : {}) };
  });
  assert.ok(!('nicknames' in log[0]), JSON.stringify(log[0].nicknames));
});

test('the opponent\'s six come from the team select icons, in screen order', () => {
  const six = ['Maushold', 'Blastoise', 'Indeedee', 'Sneasler', 'Tyranitar', 'Garchomp'];
  let k = 0;
  const log = parseChanged('ipad-ladder-1', (r) => {
    if (!r.regions.preview_own) return r;
    const icons = Object.fromEntries(six.map((sp, i) => [`preview_opp_${i + 1}`, icon(i === 1 ? 'Blastoise-Mega' : sp)]));
    // One slot is unread on some samples and misread once: the samples vote.
    if (k % 3 === 0) delete icons.preview_opp_5;
    if (k === 1) icons.preview_opp_6 = icon('Sableye');
    k++;
    return { ...r, icons };
  });
  assert.ok(k >= 4, 'the fixture has team preview samples');
  assert.deepEqual(log[0].oppPreview, six);
  // One sample alone is not enough to name a slot.
  let seen = 0;
  const once = parseChanged('ipad-ladder-1', (r) => (r.regions.preview_own && seen++ === 0 ? { ...r, icons: { preview_opp_1: icon('Maushold') } } : r));
  assert.deepEqual(once[0].oppPreview, []);
  assert.deepEqual(log.slice(1).map(bare), saved('ipad-ladder-1').slice(1).map(bare));
});

test('a plate whose name was not read is named by its icon', () => {
  // The opponent's Sneasler (大扭拉): its name line is gone from every plate read.
  const noName = (r) => ({ ...r, regions: Object.fromEntries(Object.entries(r.regions).map(([k, ls]) => [k, PLATES.includes(k) ? ls.filter((l) => l.text !== '大扭拉') : ls])) });
  const want = saved('ipad-ladder-1');
  const blind = parseChanged('ipad-ladder-1', noName);
  assert.notDeepEqual(blind.map(bare), want.map(bare));
  const log = parseChanged('ipad-ladder-1', (r) => ({ ...noName(r), ...(withIcons(r, '大扭拉', icon('Sneasler')).icons ? { icons: withIcons(r, '大扭拉', icon('Sneasler')).icons } : {}) }));
  assert.deepEqual(log.map(({ raw, ...e }) => bare(e)), want.map(bare));
  assert.ok(!('nicknames' in log[0]));
});

test('a species name misread the same way on the plate and in the battle text is not a nickname', () => {
  const log = parseChanged('ipad-ladder-1', (r) => withIcons(retext(r, politoedAs('蚊香蛙王')), '蚊香蛙王', icon('Politoed')));
  assert.ok(!('nicknames' in log[0]), JSON.stringify(log[0].nicknames));
  assert.ok(log.some((e) => e.species === 'Politoed'));
});

test('what the team paste says about a name wins over the icons', () => {
  const log = parseChanged('ipad-ladder-1', (r) => withIcons(retext(r, politoedAs('呱呱')), '呱呱', icon('Sableye')), '呱呱 (Politoed) @ Sitrus Berry\nAbility: Drizzle\n');
  assert.deepEqual(log[0].nicknames, { you: { 呱呱: 'Politoed' } });
  assert.deepEqual(log.map(bare), saved('ipad-ladder-1').map(bare));
});

test('an icon names a Pokémon whose name no plate read, and tells its form', () => {
  // The text says 幽尾玄魚 for Basculegion and Basculegion-F; only the icon tells them apart. The plate reads lose the name.
  const want = saved('ipad-ladder-1');
  const log = parseChanged('ipad-ladder-1', (r) => {
    const icons = withIcons(r, '幽尾玄魚', icon('Basculegion-F')).icons;
    const regions = Object.fromEntries(Object.entries(r.regions).map(([k, ls]) => [k, PLATES.includes(k) ? ls.filter((l) => !l.text.includes('幽尾玄魚')) : ls]));
    return { ...r, regions, ...(icons ? { icons } : {}) };
  });
  const female = (e) => JSON.parse(JSON.stringify(e).replaceAll('"Basculegion"', '"Basculegion-F"'));
  assert.deepEqual(log.map(({ raw, ...e }) => bare(e)), want.map((e) => female(bare(e))));
});

// Forms that share a name. The fixture's Maushold (一家鼠) stands in for other species: its lines are reworded.
const mausholdAs = (zh, form) => (r) => withIcons(retext(r, (t) => t.replaceAll('一家鼠', zh)), zh, icon(form));
const renamed = (log, to) => log.map((e) => JSON.parse(JSON.stringify(bare(e)).replaceAll('"Maushold"', `"${to}"`)));

test('an icon tells any form a Pokémon keeps for the battle and that differs in it, not only regional ones', () => {
  const want = saved('ipad-ladder-1');
  // 鬃岩狼人 is Lycanroc, Lycanroc-Dusk and Lycanroc-Midnight: other stats and abilities.
  assert.deepEqual(parseChanged('ipad-ladder-1', mausholdAs('鬃岩狼人', 'Lycanroc-Dusk')).map(bare), renamed(want, 'Lycanroc-Dusk'));
  // 顫弦蠑螈: the Low Key form has another ability.
  assert.deepEqual(parseChanged('ipad-ladder-1', mausholdAs('顫弦蠑螈', 'Toxtricity-Low-Key')).map(bare), renamed(want, 'Toxtricity-Low-Key'));
});

test('a form the same in battle, or one taken during the battle, keeps the plain name in the log', () => {
  const want = saved('ipad-ladder-1');
  // The family of four is Maushold in everything a battle goes by, and the usage lists are under the plain name.
  assert.deepEqual(parseChanged('ipad-ladder-1', (r) => withIcons(r, '一家鼠', icon('Maushold-Four'))).map(bare), want.map(bare));
  assert.deepEqual(parseChanged('ipad-ladder-1', mausholdAs('米立龍', 'Tatsugiri-Droopy')).map(bare), renamed(want, 'Tatsugiri'));
  // Palafin is in its Hero form only after it came back in: the icon then shows what it turned into.
  assert.deepEqual(parseChanged('ipad-ladder-1', mausholdAs('海豚俠', 'Palafin-Hero')).map(bare), renamed(want, 'Palafin'));
});
