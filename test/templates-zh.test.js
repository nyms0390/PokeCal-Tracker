// zh-TW message templates: lines from the template audit of 2026-12-17 (review M-20261217-03) and the
// Chinese videos it ran each match the intended kind, and a live fixture with some of them added logs
// the expected events.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TEMPLATES, STAT_AMOUNTS } from '../templates.mjs';

const trackerDir = fileURLToPath(new URL('../', import.meta.url));
const kindOf = (s) => TEMPLATES.find((tp) => tp.re.test(s))?.kind ?? null;

const CASES = [
  // seen in the fixtures or the audit's videos
  ['八爪武師畏縮了，無法使出招式！', 'flinch'],
  ['訓練家派出了大狃拉和烈咬陸鯊！', 'leads'],
  ['派出了很早就醒來的暴飛龍和賽富豪！', 'leads'],
  ['烏賊王拍落了對手的賽富豪的生命寶珠！', 'item-remove'],
  ['對手的暴飛龍的暴飛龍進化石和的全一環生了反應！', 'mega-trigger'],
  ['對手的大狃拉中毒了！', 'status'],
  ['對手的大狃拉受到了毒的傷害！', 'status-damage'],
  ['從對手身後吹起了順風！', 'tailwind'],
  ['對手的順風停止了！', 'tailwind-end'],
  ['對手的仆斬將軍擺出了幫助對手的大狃拉的架勢！', 'helping-hand'],
  ['沙暴襲擊了對手的大狃拉！', 'weather-damage'],
  ['對手腳下散落著毒菱！', 'hazard'],
  ['沒有擊中對手的大狃拉！', 'miss'],
  ['但是，沒有效果！！', 'fail'],
  ['我方受到了廣域防守的保護！', 'guard-up'],
  ['我方周圍正受到廣域防守的保護！', 'guard-up'],
  ['打破了熾焰咆哮虎的防守！', 'protect-end'],
  ['奪取了熾焰咆哮虎的腰木果！', 'item-steal'],
  ['腳下的青草消失不見了！', 'terrain-end'],
  ['賽富豪互換了各自的道具！', 'item-swap'],
  ['訓練家派出了一起接受過試煉的加拉哈德！', 'sendout-opp'],
  ['上吧！皮可西！熾焰咆哮虎！', 'leads'],
  ['對手的大狃拉受到了廣域防守的保護！', 'protected'],
  ['對手的大狃拉的攻擊防禦降低了！', 'stat'],
  ['對手的大狃拉和對手的烈咬陸鯊的攻擊降低了！', 'stat'],
  ['無法降低對手的大狃拉的攻擊！', 'stat-block'],
  ['複製了對手的熾焰咆哮虎的威嚇！', 'ability-note'],
  ['對對手的大狃拉效果無比絕佳！！', 'effect'],
  ['對對手的大狃拉效果相當不好。', 'effect'],
  // status
  ['對手的大狃拉被灼傷了！', 'status'],
  ['對手的大狃拉受到了灼傷的傷害！', 'status-damage'],
  ['大狃拉的灼傷痊癒了！', 'status-end'],
  ['大狃拉凍住了！', 'status'],
  ['大狃拉因凍住了而無法行動！', 'cant-move'],
  ['大狃拉的冰凍融化了！', 'status-end'],
  ['大狃拉麻痺了，不易使出招式！', 'status'],
  ['大狃拉因身體麻痺而無法行動！', 'cant-move'],
  ['大狃拉中劇毒了！', 'status'],
  ['大狃拉因劇毒寶珠而中劇毒了！', 'status'],
  ['大狃拉中的毒徹底清除了！', 'status-end'],
  ['大狃拉睡著了！', 'status'],
  ['大狃拉正在呼呼大睡。', 'cant-move'],
  ['大狃拉醒過來了！', 'status-end'],
  ['大狃拉已經睡著了。', 'status-already'],
  ['大狃拉混亂了！', 'volatile'],
  ['大狃拉正在混亂中！', 'confused'],
  ['不知所以地攻擊了自己！', 'confusion-damage'],
  ['大狃拉中了挑釁！', 'volatile'],
  ['大狃拉受到了挑釁，無法使出守住！', 'cant-move'],
  ['將種子種植在了對手的大狃拉身上！', 'volatile'],
  ['寄生植物奪取了對手的大狃拉的體力！', 'volatile-damage'],
  ['大狃拉的滅亡計時變成２了！', 'perish-count'],
  ['大狃拉接受了再來一次！', 'volatile'],
  ['大狃拉的替身出現了！', 'volatile'],
  // field
  ['腳下電流飛閃！', 'terrain'],
  ['腳下電光飛閃！', 'terrain'],
  ['雪不下了！', 'weather-end'],
  ['大狃拉正受到精神場地的保護！', 'terrain-block'],
  ['反射壁使我方的物理抗性提高了！', 'screen'],
  ['極光幕使對手的物理和特殊抗性提高了！', 'screen'],
  ['對手的極光幕消失了！', 'screen-end'],
  ['重力變強了！', 'gravity'],
  ['尖銳的岩石扎進了大狃拉的體內！', 'hazard-damage'],
  ['對手腳下的毒菱消失不見了！', 'hazard-end'],
  // abilities
  ['大狃拉挺住了攻擊！', 'endured'],
  ['大狃拉察覺到了對手的烈咬陸鯊的氣勢披帶！', 'frisk'],
  ['大狃拉釋放著壓迫感！', 'ability'],
  ['對手因太緊張而無法食用樹果！', 'ability-note'],
  ['對手的烈咬陸鯊無法使用擊掌奇襲！', 'cant-move'],
  ['大狃拉的攻擊被提高到了最大！', 'stat-max'],
  ['大狃拉的速度升高了！', 'stat'],
  // items
  ['大狃拉用氣勢披帶撐住了！', 'item-endure'],
  ['大狃拉用弱點保險大幅提高了攻擊！', 'item-stat'],
  ['大狃拉靠著氣球浮在了空中！', 'item'],
  ['大狃拉用吃剩的東西回復了少許ＨＰ。', 'heal'],
  ['大狃拉因凸凸頭盔而受到了傷害！', 'item-damage'],
  ['大狃拉用逃脫按鍵回去了！', 'item-switch'],
  ['巧可果減輕了對大狃拉造成的傷害！', 'item-reveal'],
  // moves
  ['擊中了３次！', 'hit-count'],
  ['大狃拉因攻擊的反作用力而無法動彈！', 'cant-move'],
  ['大狃拉被拖出來戰鬥了！', 'drag-out'],
  ['大狃拉和烈咬陸鯊互換了位置！', 'ally-switch'],
  ['所有能力都復原了！', 'stat-clear'],
  ['大狃拉飛向了高空！', 'charging'],
  // simplified forms are mapped before matching (see parse.mjs), the traditional ones match here
  ['烏賊王使出了巨龍威能！', 'move'],
  ['成功戰勝了RivalTwo！', 'win'],
];

test('every audited zh-TW line matches its kind', () => {
  const wrong = CASES.map(([s, want]) => [s, want, kindOf(s)]).filter(([, want, got]) => want !== got);
  assert.deepEqual(wrong, []);
});

test('zh-TW stat wording: 極大幅 is ±3, and 已經無法再 changes nothing', () => {
  const amount = (change) => STAT_AMOUNTS.find(([re]) => re.test(change))?.[1];
  assert.equal(amount('極大幅提高了'), 3);
  assert.equal(amount('顯著降低了'), -3);
  assert.equal(amount('大幅降低了'), -2);
  assert.equal(amount('已經無法再提高了'), 0);
});

// Game 2 of live-2 (turn 2 at 958.5 s, turn 3 at 1009.8 s) with extra lines, one of them in Simplified.
test('added zh-TW lines log status, Tailwind, screens, items and two-stat drops', () => {
  const rows = readFileSync(join(trackerDir, 'fixtures', 'live-2', 'ocr.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const add = [
    [990.1, '對手的轟擂金剛猩中毒了！'],
    [991.1, '從對手身後吹起了順風！'],
    [992.1, '極光幕使我方的物理和特殊抗性提高了！'],
    [993.1, '八爪武師用氣勢披帶撐住了！'],
    [994.1, '对手的轟擂金剛猩的攻擊防禦降低了！'],
  ];
  for (const [t, text] of add) rows.push({ t, frame: `x${t}`, i: 0, regions: { msg: [{ text, conf: 1, x: 0.1, y: 0.85 }] } });
  rows.sort((a, b) => (a.profile ? -1 : b.profile ? 1 : a.t - b.t));
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-tracker-'));
  try {
    const inPath = join(dir, 'ocr.jsonl'), out = join(dir, 'turn-log.jsonl');
    writeFileSync(inPath, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    execFileSync(process.execPath, ['parse.mjs', inPath, out], { cwd: trackerDir, stdio: 'pipe' });
    const log = readFileSync(out, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const near = log.filter((e) => e.t >= 990 && e.t < 995);
    assert.ok(near.some((e) => e.type === 'reveal' && e.species === 'Grapploct' && e.item === 'Focus Sash'));
    assert.ok(near.some((e) => e.type === 'stat' && e.side === 'opp' && e.species === 'Rillaboom' && e.stages.atk === -1 && e.stages.def === -1));
    const t3 = log.find((e) => e.type === 'turn' && e.n === 3 && e.t > 1000);
    assert.deepEqual(t3.field.tailwind, { opp: true });
    assert.deepEqual(t3.field.screens, { you: ['Aurora Veil'] });
    assert.equal(t3.active.opp.left.status, 'psn');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
