// The zh-TW player views (iPad, Switch): the opponent's HP during a turn, send-outs with a title before the name, a
// nickname nothing explains, and messages whose second line is short. From the owner's session of 2026-12-23.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadProfile, Sampler } from '../reader/gates.mjs';
import { splitLines } from '../reader/lines.mjs';
import { oncePerLine, readRegion, readsAsPlateHp } from '../reader/read.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const line = (text) => [{ text, conf: 1, x: 0, y: 0 }];

// ---------- parser ----------
// A battle as ocr.jsonl lines. Your HP is "cur/max", the opponent's a percentage.
function battle(leads = '上吧！皮可西和丹丹漢堡！') {
  const rows = [];
  const add = (t, choose, regions) => rows.push({ t, choose, regions });
  const b = {
    choose(t, mons) {
      const regions = Object.fromEntries(Object.entries(mons).flatMap(([slot, [name, hp]]) => [[slot, line(name)], [`${slot}_hp`, line(hp)]]));
      add(t, true, regions); add(t + 0.25, true, regions);
    },
    icon(t, slot, species) { add(t, false, {}); Object.assign(rows.at(-1), { icons: { [slot]: { species, shiny: false, score: 0.9, margin: 0.2 } } }); },
    raw(t, regions) { add(t, false, regions); },
    say(t, msg) { add(t, false, { msg: line(msg) }); },
    plate(t, slot, name, ...hps) { hps.forEach((hp, i) => add(t + i / 4, false, { [slot]: line(name), [`${slot}_hp`]: line(hp) })); },
    log() {
      const dir = mkdtempSync(join(tmpdir(), 'pokecal-tracker-'));
      try {
        const input = join(dir, 'ocr.jsonl'), out = join(dir, 'turn-log.jsonl');
        const all = [{ profile: 'player-zh' }, ...rows.sort((x, y) => x.t - y.t).map((r, i) => ({ frame: `s${i}`, i, ...r }))];
        writeFileSync(input, all.map((r) => JSON.stringify(r)).join('\n') + '\n');
        execFileSync(process.execPath, ['parse.mjs', input, out], { cwd: root, stdio: 'pipe' });
        return readFileSync(out, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
  b.say(1, '訓練家派出了風妖精和烈咬陸鯊！');
  b.say(4, leads);
  return b;
}
const START = { you_left: ['皮可西', '202/202'], you_right: ['熾焰咆哮虎', '170/170'], opp_left: ['風妖精', '100%'], opp_right: ['烈咬陸鯊', '100%'] };
const opening = () => { const b = battle('上吧！皮可西和熾焰咆哮虎！'); b.choose(10, START); return b; };
const of = (log, type) => log.filter((e) => e.type === type);
const hps = (log, species) => of(log, 'hp').filter((e) => e.species === species).map((e) => [e.from, e.to, e.cause]);

test('HP of both sides fills in during the turn: a percentage for the opponent, points for you', () => {
  const b = opening();
  b.say(20, '熾焰咆哮虎使出了閃焰衝鋒！');
  b.plate(22, 'opp_left', '風妖精', '100%', '70%', '41%', '41%', '41%');
  b.say(24, '對對手的風妖精效果絕佳！');
  b.say(30, '對手的烈咬陸鯊使出了尖石攻擊！');
  b.plate(32, 'you_right', '熾焰咆哮虎', '170/170', '120/170', '61/170', '611170', '61/170');
  b.say(34, '對熾焰咆哮虎效果絕佳！');
  const log = b.log();
  assert.deepEqual(hps(log, 'Whimsicott'), [[100, 41, 'move']]);
  assert.deepEqual(hps(log, 'Incineroar'), [[170, 61, 'move']]);
});

test('your Pokémon sent out in the middle of a turn has its HP read without a choose screen before', () => {
  const b = opening();
  b.say(18, '皮可西，回來！');
  b.say(20, '上吧！巨沼怪！');
  b.plate(21, 'you_left', '巨沼怪', '207/207', '207/207', '207/207');
  b.say(30, '對手的烈咬陸鯊使出了地震！');
  b.plate(32, 'you_left', '巨沼怪', '180/207', '120/207', '120/207', '120/207');
  b.say(34, '對巨沼怪效果絕佳！');
  assert.deepEqual(hps(b.log(), 'Swampert'), [[207, 120, 'move']]);
});

test('a title before the name of a Pokémon sent out does not lose the switch', () => {
  for (const [said, species] of [['級別對戰大師巨金怪', 'Metagross'], ['帕底亞冠軍仆斬將軍', 'Kingambit'], ['參加了活動的噴火龍', 'Charizard'], ['一起接受過試煉的鋁鋼橋龍', 'Archaludon']]) {
    const b = opening();
    b.say(18, '訓練家換下了風妖精！');
    b.say(20, `訓練家派出了${said}！`);
    b.choose(40, { ...START, opp_left: [said.slice(species === 'Archaludon' || species === 'Kingambit' ? -4 : -3), '100%'] });
    assert.deepEqual(of(b.log(), 'switch').map((e) => [e.side, e.slot, e.out, e.in]), [['opp', 'left', 'Whimsicott', species]], said);
  }
});

test('your Pokémon under a nickname nothing explains keeps its place, its HP and its moves', () => {
  const b = battle();
  const own = { ...START, you_right: ['丹丹漢堡', '195/195'] };
  b.choose(10, own);
  b.say(20, '丹丹漢堡使出了暴風！');
  b.say(30, '對手的烈咬陸鯊使出了地震！');
  b.say(34, '對丹丹漢堡效果絕佳！');
  b.choose(40, { ...own, you_right: ['丹丹漢堡', '90/195'] });
  const log = b.log();
  assert.deepEqual(of(log, 'turn').map((e) => e.active.you.right?.species), ['丹丹漢堡', '丹丹漢堡']);
  assert.deepEqual(hps(log, '丹丹漢堡'), [[195, 90, 'move']]);
  assert.deepEqual(of(log, 'move').map((e) => [e.species, e.slot, e.move]).slice(0, 1), [['丹丹漢堡', 'right', 'Hurricane']]);
});

test('text on a plate that no message calls a Pokémon by is not a nickname', () => {
  const b = opening();
  b.choose(40, { ...START, you_right: ['對戰搜尋', '170/170'] });
  assert.ok(!JSON.stringify(b.log()).includes('對戰搜尋'));
});

test('a misread move is looked up among the moves its user can learn, and stays as read where two fit', () => {
  const b = opening();
  b.say(20, '對手的風妖精使出了順国！');
  b.say(30, '對手的烈咬陸鯊使出了龍小！');
  assert.deepEqual(of(b.log(), 'move').map((e) => [e.species, e.move]), [['Whimsicott', 'Tailwind'], ['Garchomp', '龍小']]);
});

test('a move line read twice, once garbled, is one move, whichever came first', () => {
  for (const [first, second] of [['星国', '月亮之力'], ['月亮之力', '星国']]) {
    const b = opening();
    b.say(20, `皮可西使出了${first}！`);
    b.say(21, `皮可西使出了${second}！`);
    assert.deepEqual(of(b.log(), 'move').map((e) => e.move), ['Moonblast']);
  }
});

test('the Y of a Mega Stone read as 丫 is not taken for the X', () => {
  const b = opening();
  b.say(20, '對手的噴火龍的噴火龍進化石丫和訓練家的全一環產生了反應！');
  assert.ok(of(b.log(), 'reveal').some((e) => e.item === 'Charizardite Y'));
});

test('a Pokémon called back is not the one replaced after the next choose screen', () => {
  const b = opening();
  b.say(18, '訓練家換下了風妖精！'); // the send-out after it was missed
  b.choose(40, { ...START, opp_left: ['仆斬將軍', '100%'] });
  b.say(50, '對手的烈咬陸鯊倒下了！');
  b.say(55, '訓練家派出了噴火龍！');
  b.choose(70, { ...START, opp_left: ['仆斬將軍', '100%'], opp_right: ['噴火龍', '100%'] });
  const last = of(b.log(), 'switch').at(-1);
  assert.deepEqual([last.slot, last.in], ['right', 'Charizard']);
  assert.notEqual(last.out, 'Whimsicott');
});

test('a percentage with its 1 lost ("00%") or read as 7 ("700%") is not taken for 0%', () => {
  const b = opening();
  b.say(20, '熾焰咆哮虎使出了閃焰衝鋒！');
  b.plate(22, 'opp_left', '風妖精', '700%', '00%', '00%', '70%', '41%', '41%', '41%');
  b.say(24, '對對手的風妖精效果絕佳！');
  assert.deepEqual(hps(b.log(), 'Whimsicott'), [[100, 41, 'move']]);
});

test('scenery read before a call-out does not hide the send-out', () => {
  const b = opening();
  b.say(18, '皮可西，回來！');
  b.say(20, '一上吧！巨沼怪！');
  const log = b.log();
  assert.deepEqual(of(log, 'switch').map((e) => [e.out, e.in]), [['Clefable', 'Swampert']]);
});

test('leads on two lines are both named: a nickname on the second line is known from the start', () => {
  const b = battle('XM上吧！皮可西！丹丹漢堡！');
  b.choose(10, { ...START, you_right: ['丹丹漢堡', '195/195'] });
  assert.equal(of(b.log(), 'turn')[0].active.you.right?.species, '丹丹漢堡');
});

test('text after a send-out in the middle of a battle does not make it a line of leads', () => {
  for (const extra of ['巨沼怪！', '加油吧！']) {
    const b = opening();
    b.say(18, '皮可西，回來！');
    b.say(20, '上吧！巨沼怪！'); b.say(20.25, `上吧！巨沼怪！${extra}`); b.say(20.5, '上吧！巨沼怪！');
    b.choose(40, { ...START, you_left: ['巨沼怪', '207/207'] });
    assert.deepEqual(of(b.log(), 'switch').map((e) => [e.slot, e.out, e.in]), [['left', 'Clefable', 'Swampert']], extra);
  }
});

test('a nickname that ends in the name of a species is not taken for a title and that species', () => {
  const b = opening();
  b.say(18, '訓練家換下了風妖精！');
  b.say(20, '訓練家派出了我愛噴火龍！');
  b.choose(40, { ...START, opp_left: ['我愛噴火龍', '100%'] });
  b.say(50, '對手的我愛噴火龍使出了逆鱗！');
  assert.ok(!JSON.stringify(b.log()).includes('Charizard'));
});

test('a game whose leads were missed starts at its first choose screen, once the game before has ended', () => {
  const next = { you_left: ['巨沼怪', '207/207'], you_right: ['皮可西', '202/202'], opp_left: ['噴火龍', '100%'], opp_right: ['風妖精', '100%'] };
  const two = (mons, end = true) => {
    const b = opening();
    b.say(20, '皮可西使出了月亮之力！');
    if (end) { b.say(30, '有一方選擇了投降。'); b.say(32, '被對手打敗了！'); }
    b.choose(150, mons);
    b.say(160, '對手的噴火龍使出了守住！');
    return of(b.log(), 'match').length;
  };
  assert.equal(two(next), 2);
  assert.equal(two({ ...next, opp_left: ['噴火龍', '40%'] }), 1, 'a hurt Pokémon: not a first turn');
  assert.equal(two(next, false), 1, 'no end before it');
  assert.equal(two({ ...next, you_left: ['巨沼怪', '207207'] }), 2, 'a "/" that was lost');
});

test('a capture started on the result of the game before reads the new game whole', () => {
  // The owner's capture of 2026-12-26 00:10: "defeated by …" was still up, and the new game came out without a turn, lost.
  const b = battle('上吧！皮可西和熾焰咆哮虎！');
  b.say(-22, '被對手打敗了！');
  b.icon(-10, 'preview_opp_1', 'Whimsicott'); b.icon(-9, 'preview_opp_1', 'Whimsicott');
  b.choose(10, START);
  b.say(20, '熾焰咆哮虎使出了閃焰衝鋒！');
  b.plate(22, 'opp_left', '風妖精', '100%', '41%', '41%', '41%');
  b.say(24, '對對手的風妖精效果絕佳！');
  b.choose(40, { ...START, opp_left: ['風妖精', '41%'] });
  const log = b.log();
  assert.equal(of(log, 'match').length, 1);
  assert.deepEqual(of(log, 'match')[0].oppPreview, ['Whimsicott']);
  assert.deepEqual(of(log, 'end'), []);
  assert.deepEqual(of(log, 'turn').map((e) => e.n), [1, 2]);
  assert.deepEqual(hps(log, 'Whimsicott'), [[100, 41, 'move']]);
});

test('a team select between the end of a half-seen game and the next leads is the next game\'s', () => {
  const b = battle('上吧！皮可西和熾焰咆哮虎！');
  b.choose(-60, { ...START, opp_left: ['噴火龍', '40%'] });
  b.say(-50, '皮可西使出了月亮之力！');
  b.say(-40, '被對手打敗了！');
  b.icon(-10, 'preview_opp_1', 'Whimsicott'); b.icon(-9, 'preview_opp_1', 'Whimsicott');
  b.choose(10, START);
  b.say(20, '皮可西使出了月亮之力！');
  assert.deepEqual(of(b.log(), 'match').map((e) => [e.partial ?? false, e.oppPreview]), [[true, []], [false, ['Whimsicott']]]);
});

test('a glyph of scenery before a message that names nobody does not lose the message', () => {
  const b = opening();
  b.say(20, '二開始下雨了！');
  b.say(30, '皮可西使出了月亮之力！');
  b.choose(40, START);
  const log = b.log();
  assert.deepEqual(of(log, 'field').map((e) => [e.what, e.value, e.on]), [['weather', 'rain', true]]);
  assert.equal(of(log, 'turn')[1].field.weather, 'rain');
});

test('a garbled line that would name a Pokémon without its first glyph stays unread', () => {
  const b = opening();
  b.say(20, '一上一上吧联！');
  b.say(30, '皮可西使出了月亮之力！');
  assert.deepEqual(of(b.log(), 'switch'), []);
});

test('a read that lost the start of a name amid good reads of the message is no second move', () => {
  const b = opening();
  for (const t of [20, 20.25, 20.5]) b.say(t, '熾焰咆哮虎使出了閃焰衝鋒！');
  b.say(21, '虎虎使出了閃焰衝鋒！');
  for (const t of [21.25, 21.5]) b.say(t, '熾焰咆哮虎使出了閃焰衝鋒！');
  b.choose(40, START);
  assert.deepEqual(of(b.log(), 'move').map((e) => e.species), ['Incineroar']);
});

test('a message read whole between two misreads of it stays, and so does another message between two alike', () => {
  const b = opening();
  b.say(20, '虎虎使出了閃焰衝鋒！');
  for (const t of [20.25, 20.5, 20.75, 21]) b.say(t, '熾焰咆哮虎使出了閃焰衝鋒！');
  b.say(21.25, '虎虎使出了閃焰衝鋒！');
  for (const t of [30, 30.5, 31, 32.5, 33]) b.say(t, '熾焰咆哮虎的攻擊降低了！');
  for (const t of [31.5, 31.75, 32]) b.say(t, '皮可西的攻擊降低了！');
  b.choose(50, START);
  const log = b.log();
  assert.ok(of(log, 'move').some((e) => e.species === 'Incineroar'));
  assert.deepEqual([...new Set(of(log, 'stat').map((e) => e.species))].sort(), ['Clefable', 'Incineroar']);
});

test('a game with neither its start nor its end read is not joined to the next one', () => {
  for (const first of [false, true]) {
    const b = battle('上吧！皮可西和熾焰咆哮虎！');
    if (first) { b.say(-300, '訓練家派出了風妖精和烈咬陸鯊！'); b.say(-297, '上吧！皮可西和熾焰咆哮虎！'); b.choose(-290, START); b.say(-280, '皮可西使出了月亮之力！'); }
    b.say(-200, '被對手打敗了！');
    const hurt = { ...START, opp_left: ['風妖精', '40%'] };
    b.choose(-100, hurt); b.say(-90, '皮可西使出了月亮之力！'); b.choose(-80, hurt); b.say(-70, '熾焰咆哮虎使出了擊掌奇襲！');
    b.choose(10, START); b.say(20, '皮可西使出了月亮之力！'); b.choose(40, START);
    const log = b.log(), last = log.slice(log.findLastIndex((e) => e.type === 'match'));
    assert.deepEqual(of(log, 'match').map((e) => e.partial ?? false), first ? [false, true, false] : [true, false]);
    assert.deepEqual(of(last, 'turn').map((e) => [e.n, e.t]), [[1, 10], [2, 40]]);
    assert.equal(of(last, 'lead').length, 4);
    assert.deepEqual(hps(last, 'Whimsicott'), []);
    assert.equal(of(log.slice(log.findIndex((e) => e.partial), log.indexOf(last[0])), 'turn').length, 2);
  }
});

test('messages read once each that take turns in the box are all kept', () => {
  const b = opening();
  ['熾焰咆哮虎的攻擊降低了！', '皮可西的攻擊降低了！', '熾焰咆哮虎的攻擊降低了！', '皮可西的攻擊降低了！'].forEach((m, i) => b.say(20 + i, m));
  b.choose(40, START);
  assert.equal(of(b.log(), 'stat').find((e) => e.species === 'Clefable')?.t, 21);
});

test('a game whose leads were missed keeps its team select and what came before its first choose screen', () => {
  const b = battle('上吧！皮可西和熾焰咆哮虎！');
  b.choose(10, START); b.say(20, '皮可西使出了月亮之力！'); b.say(30, '被對手打敗了！');
  b.icon(80, 'preview_opp_1', 'Whimsicott'); b.icon(81, 'preview_opp_1', 'Whimsicott');
  b.say(127, '對手的烈咬陸鯊的攻擊降低了！'); b.say(130, '對手的風妖精的攻擊降低了！'); b.say(136, '皮可西的攻擊降低了！');
  b.choose(143, START); b.say(160, '皮可西使出了月亮之力！');
  const log = b.log(), last = log.slice(log.findLastIndex((e) => e.type === 'match'));
  assert.deepEqual(last[0].oppPreview, ['Whimsicott']);
  assert.deepEqual(of(last, 'stat').map((e) => e.species), ['Garchomp', 'Whimsicott', 'Clefable']);
});

test('two replacements at once do not split a game whose leads were missed', () => {
  const b = battle('上吧！皮可西和熾焰咆哮虎！');
  b.choose(10, START); b.say(20, '皮可西使出了月亮之力！'); b.say(30, '被對手打敗了！');
  b.choose(200, { ...START, opp_left: ['風妖精', '90%'] }); b.say(210, '皮可西使出了月亮之力！');
  b.choose(230, { ...START, opp_left: ['風妖精', '40%'] }); b.say(240, '皮可西使出了月亮之力！');
  b.say(243, '對手的風妖精倒下了！'); b.say(246, '對手的烈咬陸鯊倒下了！');
  b.say(252, '訓練家派出了噴火龍和巨沼怪！');
  b.choose(260, { ...START, opp_left: ['噴火龍', '100%'], opp_right: ['巨沼怪', '100%'] }); b.say(270, '皮可西使出了月亮之力！');
  const log = b.log(), last = log.slice(log.findLastIndex((e) => e.type === 'match'));
  assert.equal(of(log, 'match').length, 2);
  assert.equal(of(last, 'faint').length, 2);
});

// A battle in which the opponent's four faint, or three of them.
const beaten = (four = true) => {
  const b = opening();
  b.say(20, '對手的風妖精倒下了！'); b.say(23, '對手的烈咬陸鯊倒下了！'); b.say(26, '訓練家派出了噴火龍和巨沼怪！');
  b.choose(40, { ...START, opp_left: ['噴火龍', '100%'], opp_right: ['巨沼怪', '100%'] });
  b.say(50, '對手的噴火龍倒下了！');
  if (four) b.say(55, '對手的巨沼怪倒下了！');
  return b;
};
const ends = (b) => of(b.log(), 'end').map((e) => [e.winner, e.src]);

test('a game whose result was not read is won by the side that still has a Pokémon when all four of the other fainted', () => {
  // The owner's game of 2026-12-27 against みどり: the last two fainted and nothing more was read.
  assert.deepEqual(ends(beaten()), [['you', 'inferred']]);
  assert.deepEqual(ends(beaten(false)), [], 'one is left');
  const read = beaten(); read.say(60, '成功戰勝了對手！');
  assert.deepEqual(ends(read), [['you', 'ocr']], 'the result line stands');
});

test('four faints do not end a game that goes on, nor one in which both sides have none left', () => {
  const on = beaten(); on.say(60, '對手的巨沼怪使出了地震！');
  assert.deepEqual(ends(on), []);
  // One that was sent out again after its "faint" (its way back was not read), and one faint read two ways.
  const back = opening();
  back.say(24, '訓練家派出了噴火龍！');
  back.choose(30, { ...START, opp_left: ['噴火龍', '100%'] });
  back.say(50, '對手的噴火龍倒下了！'); back.say(53, '訓練家派出了風妖精！');
  back.choose(60, START);
  back.say(70, '對手的烈咬陸鯊倒下了！'); back.say(73, '訓練家派出了巨沼怪！');
  back.choose(80, { ...START, opp_right: ['巨沼怪', '100%'] });
  back.say(90, '對手的巨沼怪倒下了！');
  assert.deepEqual(ends(back), []);
  const twice = beaten(false);
  for (const t of [50.25, 50.5]) twice.say(t, '對手的噴火龍倒下了！');
  twice.say(50.75, '對手的噴人尤倒下了！');
  assert.deepEqual(ends(twice), []);
  const both = beaten();
  both.say(56, '皮可西倒下了！'); both.say(57, '熾焰咆哮虎倒下了！'); both.say(58, '美納斯倒下了！'); both.say(59, '火神蛾倒下了！');
  assert.deepEqual(ends(both), []);
});

test('the pop-up of an ability that sets a terrain or a weather says that it is on when its message was not read', () => {
  // The owner's game of 2026-12-27 21:16, the fifth: Grassy Surge was read, "腳下青草如茵！" was not, and no turn had the terrain.
  const fields = (say) => {
    const b = battle('上吧！皮可西和轟擂金剛猩！');
    b.raw(7, { ability: [...line('轟擂金剛猩的'), { text: '青草製造者', conf: 1, x: 0, y: 30 }] });
    if (say) b.say(8, '腳下青草如茵！');
    b.choose(12, { ...START, you_right: ['轟擂金剛猩', '206/206'] });
    const log = b.log();
    return [of(log, 'field').map((e) => [e.t, e.value, e.by?.species, e.conf]), of(log, 'turn')[0].field.terrain];
  };
  const again = battle('上吧！大嘴鷗和熾焰咆哮虎！');
  const popUp = (t) => again.raw(t, { ability: [...line('大嘴鷗的'), { text: '降雨', conf: 1, x: 0, y: 30 }] });
  const mons = { ...START, you_left: ['大嘴鷗', '167/167'] };
  popUp(7); again.say(8, '開始下雨了！'); again.choose(12, mons);
  again.say(20, '雨停了！'); again.say(23, '大嘴鷗，回來！'); again.say(25, '上吧！皮可西！'); again.choose(40, START);
  again.say(44, '皮可西，回來！'); again.say(46, '上吧！大嘴鷗！'); popUp(48); again.choose(60, mons);
  assert.deepEqual(of(again.log(), 'turn').map((e) => e.field.weather ?? null), ['rain', null, 'rain'], 'also when it comes in again');
  assert.deepEqual(fields(false), [[[7, 'grassy', 'Rillaboom', 'likely']], 'grassy']);
  assert.deepEqual(fields(true), [[[8, 'grassy', 'Rillaboom', 'sure']], 'grassy']);
});

test('two Pokémon that use the same move one after the other are two moves', () => {
  const b = opening();
  for (const t of [20, 20.25, 20.5]) b.say(t, '皮可西使出了守住！');
  for (const t of [22, 22.25, 22.5]) b.say(t, '對手的風妖精使出了守住！');
  b.choose(40, START);
  assert.deepEqual(of(b.log(), 'move').map((e) => e.species), ['Clefable', 'Whimsicott']);
});

test('a game that started at its choose screen keeps its turns when a Pokémon is sent out later', () => {
  const next = { you_left: ['巨沼怪', '207/207'], you_right: ['皮可西', '202/202'], opp_left: ['噴火龍', '100%'], opp_right: ['風妖精', '100%'] };
  const b = opening();
  b.say(20, '皮可西使出了月亮之力！');
  b.say(30, '被對手打敗了！');
  b.choose(150, next);
  b.say(160, '對手的噴火龍使出了守住！');
  b.say(165, '皮可西使出了月亮之力！');
  b.choose(180, next);
  b.say(188, '皮可西，回來！'); b.say(190, '上吧！熾焰咆哮虎！');
  b.say(195, '對手的噴火龍使出了噴射火焰！');
  b.choose(210, { ...next, you_right: ['熾焰咆哮虎', '170/170'] });
  const log = b.log(), second = log.slice(log.findLastIndex((e) => e.type === 'match'));
  assert.deepEqual(of(second, 'turn').map((e) => [e.n, e.t]), [[1, 150], [2, 180], [3, 210]]);
  assert.deepEqual(of(second, 'move').map((e) => e.slot), ['left', 'right', 'left']);
});

test('a line read after the end of a game does not let a menu before the next leads be turn 1', () => {
  const b = opening();
  b.say(20, '皮可西使出了月亮之力！');
  b.say(30, '被對手打敗了！');
  b.say(32, '皮可西使出了月亮之力！');
  b.choose(100, {});
  b.say(141, '訓練家派出了風妖精和烈咬陸鯊！'); b.say(144, '上吧！皮可西和熾焰咆哮虎！');
  b.choose(150, START);
  b.say(160, '對手的烈咬陸鯊使出了守住！');
  b.choose(170, START);
  const log = b.log(), second = log.slice(log.findLastIndex((e) => e.type === 'match'));
  assert.deepEqual(of(second, 'turn').map((e) => [e.n, e.t]), [[1, 150], [2, 170]]);
});

test('a full HP starts the next game as the turn reads it: a lost "%" or "/" is still full', () => {
  const two = (over) => {
    const b = opening();
    b.say(20, '皮可西使出了月亮之力！');
    b.say(30, '被對手打敗了！');
    for (const t of [150, 150.5, 180]) b.choose(t, { you_left: ['巨沼怪', '207/207'], you_right: ['皮可西', '202/202'], opp_left: ['噴火龍', '100%'], opp_right: ['風妖精', '100%'], ...over });
    b.say(160, '對手的噴火龍使出了守住！');
    return of(b.log(), 'match').length;
  };
  assert.equal(two({ opp_left: ['噴火龍', '100'] }), 2, 'the "%" was lost');
  assert.equal(two({ you_right: ['皮可西', '2027202'] }), 2, 'the "/" read as a digit');
  assert.equal(two({ you_right: ['皮可西', '95195'] }), 1, 'hurt, the "/" read as a digit: nothing has 95 for its HP');
  assert.equal(two({ opp_left: ['噴火龍', '40'] }), 1, 'hurt, the "%" lost');
  assert.equal(two({ you_right: ['皮可西', '95/202'] }), 1, 'hurt');
});

test('a menu taken for the choose screen before the leads does not split their two lines', () => {
  const b = battle('XM上吧！皮可西！丹丹漢堡！');
  b.choose(0.5, {});
  b.choose(10, { ...START, you_right: ['丹丹漢堡', '195/195'] });
  assert.equal(of(b.log(), 'turn')[0].active.you.right?.species, '丹丹漢堡');
});

test('a Pokémon that leaves and comes back in one turn keeps the HP it left with', () => {
  for (const plate of [false, true]) {
    const b = opening();
    b.say(20, '對手的烈咬陸鯊使出了尖石攻擊！');
    b.plate(22, 'you_right', '熾焰咆哮虎', '170/170', '120/170', '61/170', '61/170', '61/170');
    b.say(24, '對熾焰咆哮虎效果絕佳！');
    b.say(30, '熾焰咆哮虎使出了急速折返！');
    b.say(34, '上吧！巨沼怪！');
    b.plate(35, 'you_right', '巨沼怪', '207/207', '207/207', '207/207');
    b.say(40, '對手的風妖精使出了月亮之力！');
    b.plate(42, 'you_right', '巨沼怪', '207/207', '100/207', '0/207', '0/207', '0/207');
    b.say(44, '巨沼怪倒下了！');
    b.say(50, '上吧！熾焰咆哮虎！');
    if (plate) b.plate(51, 'you_right', '熾焰咆哮虎', '61/170', '61/170', '61/170');
    b.choose(60, { ...START, you_right: ['熾焰咆哮虎', '61/170'] });
    assert.deepEqual(hps(b.log(), 'Incineroar'), [[170, 61, 'move']], plate ? 'its plate read on the way back' : 'no plate on the way back');
  }
});

test('a message just after the end of a game does not take that end away from it', () => {
  const b = opening();
  b.say(20, '皮可西使出了月亮之力！');
  b.say(30, '被對手打敗了！');
  b.say(32, '皮可西使出了月亮之力！');
  b.choose(150, START);
  b.say(160, '對手的烈咬陸鯊使出了守住！');
  const log = b.log();
  assert.deepEqual(log.filter((e) => ['match', 'turn', 'end'].includes(e.type)).map((e) => e.type), ['match', 'turn', 'end', 'match', 'turn']);
});

test('the Mega Stone tells which of two Mega forms it is, and the icon does where that line was missed', () => {
  const mega = (stone, icon) => {
    const b = opening();
    if (stone) b.say(20, `對手的噴火龍的${stone}和訓練家的全一環產生了反應！`);
    b.say(25, '對手的噴火龍超級進化成了超級噴火龍！');
    if (icon) for (const t of [26, 27, 28]) b.icon(t, 'opp_left', icon);
    return of(b.log(), 'mega')[0].form;
  };
  assert.equal(mega('噴火龍進化石Y'), 'Charizard-Mega-Y');
  assert.equal(mega('噴火龍進化石X'), 'Charizard-Mega-X');
  assert.equal(mega(null, 'Charizard-Mega-Y'), 'Charizard-Mega-Y');
  assert.equal(mega(null, null), 'Charizard-Mega');
  assert.equal(mega('噴火龍進化石', 'Charizard-Mega-Y'), 'Charizard-Mega-Y', 'a stone whose letter was lost');
  assert.equal(mega('噴火龍進化石'), 'Charizard-Mega');
});

test('a regional form, whose name is the same, is taken from its icon', () => {
  const forms = (...icons) => {
    const b = opening();
    b.say(18, '皮可西，回來！');
    b.say(20, '上吧！呆呆王！');
    icons.forEach((ic, i) => b.icon(22 + i, 'you_left', ic));
    b.say(30, '呆呆王使出了守住！');
    return [of(b.log(), 'switch')[0].in, of(b.log(), 'move')[0].species];
  };
  assert.deepEqual(forms('Slowking-Galar', 'Slowking-Galar'), ['Slowking-Galar', 'Slowking-Galar']);
  assert.deepEqual(forms('Slowking-Galar'), ['Slowking', 'Slowking']);
  assert.deepEqual(forms('Slowking-Galar', 'Slowking-Galar', 'Slowking', 'Slowking', 'Slowking'), ['Slowking', 'Slowking']);
});

test('a foe a spread move missed has no HP entry', () => {
  const b = opening();
  b.say(20, '熾焰咆哮虎使出了熱風！');
  b.say(22, '沒有擊中對手的烈咬陸鯊！');
  b.choose(40, { ...START, opp_left: ['風妖精', '60%'] });
  const log = b.log();
  assert.deepEqual(hps(log, 'Garchomp'), []);
  assert.deepEqual(hps(log, 'Whimsicott'), [[100, 60, 'move']]);
});

// ---------- reader ----------
test('both player views read HP during a turn', () => {
  for (const name of ['ipad-zh', 'player-zh']) assert.equal(loadProfile(`${root}profiles/${name}.json`).hpDuringTurn, true, name);
});

test('a switch whose send-out was misread is taken from the next choose screen, before the turn\'s hits', () => {
  const b = opening();
  b.say(18, '皮可西，回來！');
  b.say(20, '上吧！巨怪'); // as read live: a glyph and the ！ lost
  b.say(30, '對手的烈咬陸鯊使出了地震！');
  b.say(34, '對巨沼怪效果絕佳！');
  b.choose(40, { ...START, you_left: ['巨沼怪', '120/207'] });
  const log = b.log();
  assert.deepEqual(of(log, 'switch').map((e) => [e.t, e.slot, e.out, e.in, e.src]), [[18.01, 'left', 'Clefable', 'Swampert', 'inferred']]);
  assert.equal(of(log, 'hp').find((e) => e.species === 'Swampert').slot, 'left');
});

test('a Pokémon called back is not replaced twice; one that faints unannounced came in for it', () => {
  const read = opening();
  read.say(18, '皮可西，回來！'); read.say(20, '上吧！巨沼怪！');
  read.say(30, '對手的烈咬陸鯊使出了地震！');
  read.choose(40, { ...START, you_left: ['巨沼怪', '120/207'] });
  assert.equal(of(read.log(), 'switch').length, 1);
  const fainted = opening();
  fainted.say(18, '皮可西，回來！');
  fainted.say(30, '對手的烈咬陸鯊使出了地震！'); fainted.say(34, '巨沼怪倒下了！'); fainted.say(38, '上吧！賽富豪！');
  fainted.choose(44, { ...START, you_left: ['賽富豪', '164/164'] });
  assert.deepEqual(of(fainted.log(), 'switch').map((e) => [e.slot, e.out, e.in, e.src]),
    [['left', 'Clefable', 'Swampert', 'inferred'], ['left', null, 'Gholdengo', 'ocr']]);
});

test('a call-back and its send-out read in one frame are one switch', () => {
  const b = opening();
  b.raw(18, { msg: [{ text: '皮可西，回來！', conf: 1, x: 0, y: 0.3 }, { text: '上吧！巨沼怪！', conf: 1, x: 0, y: 0.7 }] });
  b.say(30, '對手的烈咬陸鯊使出了地震！');
  b.choose(40, { ...START, you_left: ['巨沼怪', '120/207'] });
  assert.deepEqual(of(b.log(), 'switch').map((e) => [e.slot, e.out, e.in, e.src]), [['left', 'Clefable', 'Swampert', 'ocr']]);
});

test('a place that changed hands again before the next choose screen gets each change once', () => {
  const switches = (...msgs) => {
    const b = opening();
    b.say(18, '皮可西，回來！');
    msgs.forEach((m, i) => b.say(24 + 3 * i, m));
    b.choose(40, { ...START, you_left: ['賽富豪', '164/164'] });
    return of(b.log(), 'switch').map((e) => [e.out, e.in, e.src]);
  };
  assert.deepEqual(switches('賽富豪使出了力量寶石！'), [['Clefable', 'Gholdengo', 'inferred']]);
  assert.deepEqual(switches('對手的烈咬陸鯊使出了龍尾！', '賽富豪被拖出來戰鬥了！'), [['Clefable', 'Gholdengo', 'ocr']]);
  // Its replacement, never announced, used a pivot move and left again: both changes are told.
  assert.deepEqual(switches('巨沼怪使出了快速折返！', '巨沼怪要回到小明的身邊了！'),
    [['Clefable', 'Swampert', 'inferred'], ['Swampert', 'Gholdengo', 'inferred']]);
});

test('a misread send-out is told from the one for a partner that fainted in the same turn', () => {
  const b = opening();
  b.say(18, '皮可西，回來！');
  b.say(30, '熾焰咆哮虎倒下了！'); b.say(34, '上吧！賽富豪！');
  b.choose(40, { ...START, you_left: ['巨沼怪', '207/207'], you_right: ['賽富豪', '164/164'] });
  assert.deepEqual(of(b.log(), 'switch').map((e) => [e.slot, e.in, e.src]), [['left', 'Swampert', 'inferred'], ['right', 'Gholdengo', 'ocr']]);
});

test('a pivot whose send-out was misread is one switch too', () => {
  const b = opening();
  b.say(18, '熾焰咆哮虎使出了拋下狠話！'); b.say(22, '熾焰咆哮虎要回到小明的身邊了！');
  b.choose(40, { ...START, you_right: ['賽富豪', '164/164'] });
  assert.deepEqual(of(b.log(), 'switch').map((e) => [e.slot, e.out, e.in, e.src]), [['right', 'Incineroar', 'Gholdengo', 'inferred']]);
});

test('a faint whose replacement was not read gets it from the next screen, and its place is not handed on', () => {
  const b = opening();
  b.say(20, '對手的烈咬陸鯊倒下了！'); // its replacement's line was not read: the next screen shows it
  b.choose(30, { ...START, opp_right: ['噴火龍', '100%'] });
  b.say(40, '訓練家派出了巨沼怪！'); // the call-back before it was not read either
  b.say(44, '熾焰咆哮虎使出了閃焰衝鋒！');
  b.choose(50, { ...START, opp_left: ['巨沼怪', '100%'], opp_right: ['噴火龍', '100%'] });
  assert.deepEqual(of(b.log(), 'switch').map((e) => [e.side, e.slot, e.out, e.in, e.src]),
    [['opp', 'right', null, 'Charizard', 'inferred'], ['opp', 'left', 'Whimsicott', 'Swampert', 'ocr']]);
});

test('two replacements stand where the next choose screen shows them, whichever faint came first', () => {
  const b = opening();
  b.say(20, '對手的烈咬陸鯊倒下了！'); b.say(24, '對手的風妖精倒下了！');
  b.say(30, '訓練家派出了噴火龍！'); b.say(34, '訓練家派出了巨沼怪！');
  b.choose(40, { ...START, opp_left: ['噴火龍', '100%'], opp_right: ['巨沼怪', '100%'] });
  assert.deepEqual(of(b.log(), 'switch').map((e) => [e.slot, e.in]), [['left', 'Charizard'], ['right', 'Swampert']]);
});

test('of two replacements the one whose line was not read is taken from the next choose screen', () => {
  const b = opening();
  b.say(20, '對手的烈咬陸鯊倒下了！'); b.say(24, '對手的風妖精倒下了！');
  b.say(30, '訓練家派出了噴火龍！');
  b.choose(40, { ...START, opp_left: ['噴火龍', '100%'], opp_right: ['巨沼怪', '100%'] });
  assert.deepEqual(of(b.log(), 'switch').map((e) => [e.slot, e.in, e.src]), [['left', 'Charizard', 'ocr'], ['right', 'Swampert', 'inferred']]);
});

test('a send-out with no call-back read is a switch while the turn goes on, a replacement when it is over', () => {
  const during = opening();
  during.say(18, '上吧！巨沼怪！'); during.say(24, '對手的烈咬陸鯊使出了地震！');
  during.choose(40, { ...START, you_left: ['巨沼怪', '120/207'] });
  assert.deepEqual(of(during.log(), 'switch').map((e) => [e.slot, e.out, e.in]), [['left', 'Clefable', 'Swampert']]);
  assert.deepEqual(of(during.log(), 'faint'), []);
  const over = opening();
  over.say(18, '對手的烈咬陸鯊使出了地震！'); over.say(30, '上吧！巨沼怪！');
  over.choose(40, { ...START, you_left: ['巨沼怪', '207/207'] });
  assert.deepEqual(of(over.log(), 'faint').map((e) => [e.slot, e.species, e.src]), [['left', 'Clefable', 'inferred']]);
});

test('a switch of which neither line was read is written from the two choose screens', () => {
  const b = opening();
  b.say(24, '對手的烈咬陸鯊使出了地震！');
  b.choose(40, { ...START, you_left: ['巨沼怪', '120/207'] });
  b.choose(60, { ...START, you_left: ['皮可西', '202/202'] }); // it stands again later: it had not fainted
  assert.deepEqual(of(b.log(), 'switch').map((e) => [e.slot, e.out, e.in, e.src]).slice(0, 1), [['left', 'Clefable', 'Swampert', 'inferred']]);
  assert.deepEqual(of(b.log(), 'faint'), []);
});

test('a Pokémon gone from the next choose screen with nobody in its place fainted', () => {
  const b = opening();
  b.say(24, '對手的烈咬陸鯊使出了地震！');
  const { you_left: gone, ...rest } = START;
  b.choose(40, rest);
  assert.deepEqual(of(b.log(), 'faint').map((e) => [e.side, e.slot, e.species, e.src]), [['you', 'left', 'Clefable', 'inferred']]);
});

test('a Pokémon that went back by its item, its send-out not read, is replaced by who stands there next', () => {
  const b = opening();
  b.say(18, '熾焰咆哮虎用逃脫按鍵回去了！');
  b.choose(40, { ...START, you_right: ['賽富豪', '164/164'] });
  assert.deepEqual(of(b.log(), 'switch').map((e) => [e.slot, e.out, e.in, e.src]), [['right', 'Incineroar', 'Gholdengo', 'inferred']]);
});

test('a Pokémon sent out in a turn is known by a misread name later in that turn', () => {
  const b = opening();
  b.say(18, '訓練家換下了風妖精！'); b.say(20, '訓練家派出了路卡利歐！');
  b.say(30, '對手的路卡禾欧倒下了！'); // two glyphs wrong: only a Pokémon known to be out reads as this
  b.say(34, '訓練家派出了噴火龍！');
  b.choose(40, { ...START, opp_left: ['噴火龍', '100%'] });
  const log = b.log();
  assert.deepEqual(of(log, 'faint').map((e) => [e.species, e.src]), [['Lucario', 'ocr']]);
  assert.deepEqual(of(log, 'switch').map((e) => [e.slot, e.out, e.in]), [['left', 'Whimsicott', 'Lucario'], ['left', null, 'Charizard']]);
});

test('a pivot move with nothing read after it is a switch too, and does not take a fainted partner\'s replacement', () => {
  const alone = opening();
  alone.say(18, '熾焰咆哮虎使出了拋下狠話！');
  alone.choose(40, { ...START, you_right: ['賽富豪', '164/164'] });
  assert.deepEqual(of(alone.log(), 'switch').map((e) => [e.slot, e.out, e.in, e.src]), [['right', 'Incineroar', 'Gholdengo', 'inferred']]);
  const b = opening();
  b.say(18, '對手的風妖精使出了急速折返！'); // its way back and 路卡利歐's send-out were not read
  b.say(24, '對手的烈咬陸鯊倒下了！'); b.say(28, '訓練家派出了噴火龍！');
  b.choose(40, { ...START, opp_left: ['路卡利歐', '100%'], opp_right: ['噴火龍', '100%'] });
  assert.deepEqual(of(b.log(), 'switch').map((e) => [e.slot, e.out, e.in, e.src]), [['left', 'Whimsicott', 'Lucario', 'inferred'], ['right', null, 'Charizard', 'ocr']]);
  const kept = opening();
  kept.say(18, '熾焰咆哮虎使出了拋下狠話！'); // it did not leave: the next screen still shows it
  kept.say(24, '皮可西倒下了！'); kept.say(28, '上吧！巨沼怪！');
  kept.choose(40, { ...START, you_left: ['巨沼怪', '207/207'] });
  assert.deepEqual(of(kept.log(), 'switch').map((e) => [e.slot, e.out, e.in]), [['left', null, 'Swampert']]);
});

test('a Pokémon dragged out stands where its plate is next, not in the place a faint left', () => {
  const b = opening();
  b.say(18, '對手的烈咬陸鯊倒下了！');
  b.say(22, '皮可西使出了吼叫！'); b.say(26, '對手的路卡利歐被拖出來戰鬥了！'); // for 風妖精, on the left
  b.say(30, '訓練家派出了噴火龍！');
  b.choose(40, { ...START, opp_left: ['路卡利歐', '100%'], opp_right: ['噴火龍', '100%'] });
  assert.deepEqual(of(b.log(), 'switch').map((e) => [e.slot, e.out, e.in]), [['left', 'Whimsicott', 'Lucario'], ['right', null, 'Charizard']]);
});

test('a match keeps its team select when the result line before it was missed', () => {
  const team = ['烈咬陸鯊', '烈咬陸鯊進化石Z', '西獅海壬', '吃剩的東西', '賽富豪', '講究圍巾', '路卡利歐', '路卡利歐進化石Z', '呆呆王', '腰木果', '愛管侍', '凸凸頭盔'];
  const b = opening();
  b.say(20, '皮可西使出了月亮之力！');
  b.raw(110, { preview_name: line('躺豆人'), preview_own: team.map((text, i) => ({ text, conf: 1, x: 0, y: i / 12 })) });
  b.say(150, '小明派出了風妖精和烈咬陸鯊！'); b.say(153, '上吧！賽富豪和路卡利歐！');
  b.choose(160, { ...START, you_left: ['賽富豪', '164/164'], you_right: ['路卡利歐', '148/148'] });
  const games = of(b.log(), 'match');
  assert.equal(games.length, 2);
  assert.match(games[1].yourTeam, /Gholdengo @ Choice Scarf/);
  assert.equal(games[1].players.you, '躺豆人');
});

test('a send-out in the last turn replaces the one of the two that does not move after it', () => {
  const b = opening();
  b.say(20, '上吧！巨沼怪！');
  b.say(24, '皮可西使出了月亮之力！');
  b.say(30, '有一方選擇了投降。');
  assert.deepEqual(of(b.log(), 'switch').map((e) => [e.slot, e.out, e.in, e.conf]), [['right', 'Incineroar', 'Swampert', 'unsure']]);
});

test('a 0% plate misread for one sample is no change of HP', () => {
  const b = opening();
  b.say(20, '熾焰咆哮虎使出了閃焰衝鋒！');
  b.plate(22, 'opp_left', '風妖精', '100%', '40%', '0%', '0%', '0%');
  b.plate(26, 'opp_left', '風妖精', '10%', '0%', '0%');
  b.say(27.5, '對手的風妖精倒下了！');
  assert.deepEqual(hps(b.log(), 'Whimsicott'), [[100, 0, 'move']]);
});

test('stream chat over the name box is not the player\'s name', () => {
  const team = ['烈咬陸鯊', '烈咬陸鯊進化石Z', '西獅海壬', '吃剩的東西', '賽富豪', '講究圍巾', '路卡利歐', '路卡利歐進化石Z', '呆呆王', '腰木果', '愛管侍', '凸凸頭盔'];
  const match = (name) => {
    const b = opening();
    b.raw(0, { preview_name: line(name), preview_own: team.map((text, i) => ({ text, conf: 1, x: 0, y: i / 12 })) });
    return of(b.log(), 'match')[0];
  };
  assert.equal(match('看到你還是那度樂觀我就感到欣慰').players.you, null);
  assert.equal(match('躺豆人').players.you, '躺豆人');
  assert.match(match('躺豆人').yourTeam, /Garchomp @ Garchompite Z[^]*Primarina @ Leftovers[^]*Indeedee(?:-F)? @ Rocky Helmet/);
});

// ---------- reader ----------
test('every match of a capture has its team select read, not only the first', () => {
  for (const name of ['player-zh', 'ipad-zh']) {
    const P = loadProfile(`${root}profiles/${name}.json`), s = new Sampler(P);
    const f = { data: new Uint8Array(P.refW * P.refH * 3).fill(20), width: P.refW, height: P.refH };
    let t = 0;
    const read = (seen = false) => Array.from({ length: 4 }, () => s.next(f, t += 0.25, seen).jobs.map((j) => j[0])).flat().filter((r) => r.startsWith('preview'));
    assert.deepEqual(read(), ['preview_name'], name);
    s.previewNameSeen = true;
    assert.deepEqual(read(), ['preview_own'], name);
    read(true); // the battle's choose screen
    assert.deepEqual(read(), [], name);
    // Battle lines, one with the button's last word in it, and what is no result line to the parser either.
    for (const text of ['對手的烈咬陸鯊倒下了！', '大掃除完畢！', '皮可西打敗了對手的風妖精！', '打敗了']) {
      s.sawMessage([text]);
      assert.deepEqual(read(), [], `${name} ${text}`);
    }
    for (const over of [['成功戰勝了', '訓練家！'], ['打敗了！'], ['輸給了小明！'], ['敗給了小明！'], ['0', '有一方選擇了投降。']]) {
      s.sawMessage(over);
      assert.deepEqual(read(), ['preview_name'], `${name} ${over}`);
      read(true);
    }
  }
});

test('the team select button is enough to look for your team: the name can be covered, the result line missed', () => {
  const P = loadProfile(`${root}profiles/player-zh.json`), s = new Sampler(P);
  const f = { data: new Uint8Array(P.refW * P.refH * 3).fill(20), width: P.refW, height: P.refH };
  let t = 0;
  const read = (seen = false) => Array.from({ length: 4 }, () => s.next(f, t += 0.25, seen).jobs.map((j) => j[0])).flat().filter((r) => r.startsWith('preview'));
  read(true);
  s.sawMessage(['4/4', '選摆完畢']);
  assert.deepEqual(read().sort(), ['preview_name', 'preview_own']);
  s.sawMessage(['選擇完畢']); // still up: nothing new to read
  assert.deepEqual(read(), []);
});

test('your team list is cut at the places of its six names and items', async () => {
  const P = loadProfile(`${root}profiles/player-zh.json`);
  const f = { data: new Uint8Array(1280 * 720 * 3).fill(20), width: 1280, height: 720 };
  const cut = [];
  const rec = { read: async (ls) => ls.map((l) => { cut.push(l.box); return { text: `行${cut.length}`, conf: 0.9 }; }) };
  const { lines } = await readRegion(rec, P, f, 'preview_own', P.previewOwn);
  assert.deepEqual(lines.map((l) => l.text), Array.from({ length: 12 }, (_, i) => `行${i + 1}`));
  // Measured on a frame of the session of 2026-12-23, 23:08: middles of the first and last card's lines.
  for (const [i, y] of [[0, 126], [1, 156], [10, 546], [11, 577]]) assert.ok(cut[i][1] < y - 8 && cut[i][1] + cut[i][3] > y + 8, `line ${i}: ${cut[i]}`);
  assert.deepEqual(lines.map((l) => l.y), lines.map((l) => l.y).toSorted((a, b) => a - b));
});

test('HP on a plate is told from scenery: a percentage, or points of a maximum', () => {
  for (const t of ['87%', '100％', '5 %']) assert.ok(readsAsPlateHp(t, true), t);
  for (const t of ['87', '46/159', 'TOP']) assert.ok(!readsAsPlateHp(t, true), t);
  for (const t of ['46/159', '191191', '1807180', '4/ 97', '176 / 176']) assert.ok(readsAsPlateHp(t, false), t);
  for (const t of ['7', '87%', 'R12', '回合 3', '2026-12-23 20:36']) assert.ok(!readsAsPlateHp(t, false), t);
});

// Glyph-like strokes: bars at the top and bottom of each glyph and a few pixels between, as a soft picture leaves them.
function frameWithLines(width, height, lines) {
  const data = new Uint8Array(width * height * 3).fill(30);
  for (const [x0, y0, glyphs, h] of lines) for (let g = 0; g < glyphs; g++) for (let y = 0; y < h; y++) {
    const w = y < 3 || y >= h - 3 ? 24 : y % 6 < 3 ? 5 : 0;
    for (let x = 0; x < w; x++) data.set([255, 255, 255], ((y0 + y) * width + x0 + g * 30 + x) * 3);
  }
  return { data, width, height };
}

test('a short line under a long one is cut as one whole line, not as its two halves', () => {
  for (const glyphs of [3, 5, 8]) {
    const ls = splitLines(frameWithLines(640, 160, [[20, 20, 20, 40], [20, 90, glyphs, 40]]), [0, 0, 640, 160]);
    assert.equal(ls.length, 2, `${glyphs} glyphs`);
    const [, y, , h] = ls[1].box;
    assert.ok(y <= 90 && y + h >= 130, `cut at ${y}, ${h} high`);
  }
});

test('two crops of one line are read once, the surer; two lines are both kept', () => {
  const crop = (text, conf, y, h) => ({ text, conf, box: [0, y, 300, h] });
  const texts = (...crops) => oncePerLine(crops).map((l) => l.text);
  assert.deepEqual(texts(crop('對手的風妖精使出了', 0.9, 0, 60), crop('順風！', 0.8, 50, 60)), ['對手的風妖精使出了', '順風！']);
  assert.deepEqual(texts(crop('對手的耿鬼和', 0.9, 0, 70), crop('對手的快龍的', 0.8, 55, 70)), ['對手的耿鬼和', '對手的快龍的']);
  assert.deepEqual(texts(crop('順国！', 0.6, 50, 40), crop('順風！', 0.9, 76, 40)), ['順風！']);
  assert.deepEqual(texts(crop('體力回復了！', 0.9, 0, 70), crop('體力回复了！', 0.8, 60, 70)), ['體力回復了！']);
  assert.deepEqual(texts(crop('順風！', 0.9, 50, 40), crop('ー', 0.6, 60, 20)), ['順風！']);
});

test('a plate not read, or read as another Pokémon, on one choose screen is no faint and no switch', () => {
  const unread = opening();
  unread.say(24, '對手的烈咬陸鯊使出了地震！');
  unread.choose(40, { ...START, you_left: ['_', '150/202'] });
  unread.say(50, '皮可西使出了月亮之力！');
  unread.choose(60, { ...START, you_left: ['皮可西', '150/202'] });
  assert.deepEqual([...of(unread.log(), 'faint'), ...of(unread.log(), 'switch')], []);
  assert.equal(of(unread.log(), 'move').find((e) => e.species === 'Clefable').slot, 'left');
  const misread = opening();
  misread.say(24, '對手的烈咬陸鯊使出了地震！');
  misread.choose(40, { ...START, you_left: ['巨沼怪', '150/202'] });
  misread.say(50, '皮可西使出了月亮之力！');
  misread.choose(60, { ...START, you_left: ['皮可西', '150/202'] });
  assert.deepEqual([...of(misread.log(), 'faint'), ...of(misread.log(), 'switch')], []);
});

test('partners that changed places by a line not read are not taken for a faint and a newcomer', () => {
  const b = opening();
  b.say(20, '熾焰咆哮虎倒下了！'); b.say(30, '上吧！巨沼怪！');
  b.choose(40, { you_left: ['巨沼怪', '207/207'], you_right: ['皮可西', '202/202'], opp_left: START.opp_left, opp_right: START.opp_right });
  assert.deepEqual(of(b.log(), 'faint').map((e) => e.species), ['Incineroar']);
  assert.deepEqual(of(b.log(), 'switch').map((e) => [e.out, e.in, e.src]), [[null, 'Swampert', 'ocr']]);
});

test('a pivot move that was blocked, its user then fainting, does not hand its place on as a switch', () => {
  const b = opening();
  b.say(18, '熾焰咆哮虎使出了拋下狠話！'); b.say(24, '熾焰咆哮虎倒下了！'); b.say(30, '上吧！賽富豪！');
  b.choose(40, { ...START, you_right: ['賽富豪', '164/164'] });
  assert.deepEqual(of(b.log(), 'switch').map((e) => [e.slot, e.out, e.in]), [['right', null, 'Gholdengo']]);
});

// The cases of review M-20261224-08.
const moved = (log) => log.filter((e) => e.type === 'switch' || e.type === 'faint').map((e) => (e.type === 'faint' ? ['faint', e.slot, e.species] : [e.slot, e.out, e.in]));

test('a Pokémon that came in with no line and leaves in the next turn still gets its switch', () => {
  const b = opening();
  b.say(24, '對手的烈咬陸鯊使出了地震！');
  b.choose(40, { ...START, you_left: ['巨沼怪', '120/207'] });
  b.say(50, '巨沼怪使出了地震！'); b.say(56, '巨沼怪倒下了！'); b.say(62, '上吧！賽富豪！');
  b.choose(70, { ...START, you_left: ['賽富豪', '164/164'] });
  assert.deepEqual(moved(b.log()), [['left', 'Clefable', 'Swampert'], ['faint', 'left', 'Swampert'], ['left', null, 'Gholdengo']]);
});

test('with both called back, send-outs take the ways out in order when the next screen no longer shows them', () => {
  const b = opening();
  b.say(14, '皮可西，回來！'); b.say(16, '熾焰咆哮虎，回來！');
  b.say(18, '上吧！巨沼怪！'); b.say(20, '上吧！賽富豪！');
  b.say(26, '對手的烈咬陸鯊使出了地震！'); b.say(30, '巨沼怪倒下了！'); b.say(36, '上吧！皮可西！');
  b.choose(44, { ...START, you_right: ['賽富豪', '164/164'] });
  assert.deepEqual(moved(b.log()), [['left', 'Clefable', 'Swampert'], ['right', 'Incineroar', 'Gholdengo'], ['faint', 'left', 'Swampert'], ['left', null, 'Clefable']]);
});

test('a pivot move with its way back unread is a way out in the last turn, and when its user is back by the next screen', () => {
  const last = opening();
  last.say(18, '熾焰咆哮虎使出了拋下狠話！'); last.say(24, '上吧！賽富豪！');
  assert.deepEqual(moved(last.log()), [['right', 'Incineroar', 'Gholdengo']]);
  const back = opening();
  back.say(18, '熾焰咆哮虎使出了拋下狠話！'); back.say(22, '上吧！賽富豪！');
  back.say(26, '對手的烈咬陸鯊使出了地震！'); back.say(30, '賽富豪倒下了！'); back.say(36, '上吧！熾焰咆哮虎！');
  back.choose(44, START);
  assert.deepEqual(moved(back.log()), [['right', 'Incineroar', 'Gholdengo'], ['faint', 'right', 'Gholdengo'], ['right', null, 'Incineroar']]);
  const unread = opening(); // the replacement's send-out not read either: its faint shows it had come in
  unread.say(18, '熾焰咆哮虎使出了拋下狠話！');
  unread.say(26, '對手的烈咬陸鯊使出了地震！'); unread.say(30, '賽富豪倒下了！'); unread.say(36, '上吧！熾焰咆哮虎！');
  unread.choose(44, START);
  assert.deepEqual(moved(unread.log()), [['right', 'Incineroar', 'Gholdengo'], ['faint', 'right', 'Gholdengo'], ['right', null, 'Incineroar']]);
});

test('partners changing places take an open way out with them', () => {
  const b = opening();
  b.say(18, '熾焰咆哮虎使出了拋下狠話！'); // its replacement's send-out was not read
  b.say(26, '皮可西和巨沼怪互換了位置！');
  b.choose(40, { ...START, you_left: ['巨沼怪', '207/207'], you_right: ['皮可西', '202/202'] });
  assert.deepEqual(moved(b.log()), [['right', 'Incineroar', 'Swampert']]);
});

test('after a plate misread for one screen, a real change in that place is still written', () => {
  const b = opening();
  b.say(24, '對手的烈咬陸鯊使出了地震！');
  b.choose(40, { ...START, you_left: ['巨沼怪', '150/202'] }); // Clefable's plate, misread
  b.say(50, '對手的烈咬陸鯊使出了地震！');
  b.choose(60, { ...START, you_left: ['賽富豪', '164/164'] });
  b.say(70, '賽富豪使出了力量寶石！');
  b.choose(80, { ...START, you_left: ['賽富豪', '164/164'] });
  assert.deepEqual(moved(b.log()), [['left', 'Clefable', 'Gholdengo']]);
});

test('a replacement is no switch because the next turn, its choose screen missed, has moves after it', () => {
  const b = opening();
  b.say(18, '熾焰咆哮虎使出了閃焰衝鋒！'); b.say(24, '對手的烈咬陸鯊使出了地震！'); // Clefable faints, the line not read
  b.say(32, '上吧！巨沼怪！');
  b.say(50, '熾焰咆哮虎使出了閃焰衝鋒！'); // the next turn
  b.choose(60, { ...START, you_left: ['巨沼怪', '207/207'] });
  assert.deepEqual(moved(b.log()), [['faint', 'left', 'Clefable'], ['left', null, 'Swampert']]);
});
