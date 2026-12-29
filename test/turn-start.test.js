// What the choose screens give: the start of turns, and HP on the plates.
// When a match's first turn begins: a menu can look like the choose screen, and a capture is usually started before
// the battle, so parse.mjs must not count such a screen as turn 1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const line = (text) => ({ text, conf: 0.95, x: 0.1, y: 0.4 });
const choose = (t, regions = {}) => ({ t, choose: true, regions: Object.fromEntries(Object.entries(regions).map(([k, v]) => [k, v ? [line(v)] : []])) });
const msg = (t, text) => ({ t, choose: false, regions: { msg: text ? [line(text)] : [] } });
const PLATES = { opp_left: '烈咬陸鯊', opp_right: '仆刀將軍', opp_left_hp: '100%', opp_right_hp: '100%', you_left: '愛管侍', you_right: '雷吉鐸拉戈', you_left_hp: '177/177', you_right_hp: '275/275' };
const EMPTY = Object.fromEntries(Object.keys(PLATES).map((k) => [k, '']));

function parse(frames, head = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-turn-start-'));
  try {
    const ocr = join(dir, 'ocr.jsonl'), out = join(dir, 'turn-log.jsonl');
    writeFileSync(ocr, `${[{ profile: 'ipad-zh', ...head }, ...frames.map((f, i) => ({ frame: `s${String(i).padStart(5, '0')}`, i, ...f }))].map((f) => JSON.stringify(f)).join('\n')}\n`);
    const r = spawnSync(process.execPath, [join(root, 'parse.mjs'), ocr, out], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return readFileSync(out, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const turns = (events) => events.filter((e) => e.type === 'turn').map((e) => e.t);

test('a menu taken for the choose screen before any battle starts no turn', () => {
  // As a capture of the iPad gave it: four samples of a menu, whose only text was the player's points.
  const menu = [choose(5.94), choose(6.2, EMPTY), choose(6.43, EMPTY), choose(6.68, { ...EMPTY, opp_right: '49,400VP' }), msg(20, '想打幾場寶可夢對戰都沒問題呢。')];
  assert.deepEqual(parse(menu).filter((e) => e.type !== 'match'), []);
});

test('a choose screen with its plates read starts a turn, also when no battle text came before it', () => {
  assert.deepEqual(turns(parse([msg(0.5, ''), choose(3), choose(3.25, PLATES), choose(3.5, PLATES), msg(9, '愛管侍使出了看我嘛！')])), [3]);
  assert.deepEqual(turns(parse([msg(0.5, ''), choose(3), choose(3.25, PLATES), choose(3.5, PLATES)])), [3]);
});

test('an HP read without its slash or percent sign still shows a battle, and a menu number does not', () => {
  const plates = (hp) => ({ ...PLATES, opp_left_hp: '', opp_right_hp: '', you_left_hp: '', you_right_hp: '', ...hp });
  const first = (hp) => turns(parse([msg(0.5, ''), choose(3), choose(3.25, plates(hp)), choose(3.5, plates(hp))]));
  // The slash comes back as a digit, as a letter, or not at all; a hurt Pokémon has no equal halves to go by.
  for (const own of ['1777177', '177n77', '177177', '1207177']) assert.deepEqual(first({ you_left_hp: own }), [3], own);
  assert.deepEqual(first({ opp_left_hp: '100' }), [3]);
  for (const other of ['49,400VP', '3', 'No.12']) assert.deepEqual(first({ opp_left_hp: other }), [], other);
});

test('a full HP shows a battle down to the lowest a Pokémon can have: the turn reads "110110" as 110 of 110', () => {
  // Nicknamed plates and no icons: only the HP can show the battle.
  const plates = (hp) => ({ ...EMPTY, opp_left: '小可愛', you_left: '阿呆', you_left_hp: hp });
  const first = (hp) => parse([msg(0.5, ''), choose(3), choose(3.25, plates(hp)), choose(3.5, plates(hp))]).filter((e) => e.type === 'turn');
  assert.deepEqual(first('110110').map((e) => e.t), [3]);
  assert.deepEqual(first('1777177').map((e) => e.t), [3]);
  assert.deepEqual(first('110185'), [], 'halves that differ are no full HP');
  // Below base HP + 75 of the lowest there is none: "95195" is 95 of 195 with its slash read as a digit.
  for (const low of ['95195', '9999', '101101', '109109']) assert.deepEqual(first(low), [], low);
});

test('a number no Pokémon has for its HP is no full HP, and a box read as a percentage is not read as points', () => {
  const plates = (hp) => ({ ...EMPTY, opp_left: '小可愛', you_left: '阿呆', ...hp });
  const first = (hp) => parse([msg(0.5, ''), choose(3), choose(3.25, plates(hp)), choose(3.5, plates(hp))]).filter((e) => e.type === 'turn');
  for (const own of ['1111', '2020', '1010', '11111']) assert.deepEqual(first({ you_left_hp: own }), [], own);
  assert.deepEqual(first({ opp_left_hp: '207207' }), [], 'the opponent shows a percentage: equal halves are no HP there');
  // On a battle's screen the same reads give no maximum either.
  const hp = (own) => parse([msg(0.5, ''), choose(3), choose(3.25, { ...PLATES, you_left_hp: own }), choose(3.5, { ...PLATES, you_left_hp: own })]).find((e) => e.type === 'turn').active.you.left.hp;
  for (const own of ['1111', '05/05', '09/09', '99/99', '109109']) assert.equal(hp(own), undefined, own);
});

test('a low percentage on the choose screen keeps its value, with a zero before it or not; "00" is none', () => {
  const pct = (raw) => parse([msg(0.5, ''), choose(3), choose(3.25, { ...PLATES, opp_left_hp: raw }), choose(3.5, { ...PLATES, opp_left_hp: raw })]).find((e) => e.type === 'turn').active.opp.left.hp;
  assert.deepEqual(pct('05%'), { pct: 5 });
  assert.deepEqual(pct('5%'), { pct: 5 });
  assert.deepEqual(pct('01%'), { pct: 1 });
  for (const raw of ['00%', '00']) assert.equal(pct(raw), undefined, `${raw}: 100 with its 1 lost, not 0`);
});

test('your own Pokémon first seen damaged gets its HP, once two samples agree on its maximum', () => {
  const hpOf = (...reads) => parse([msg(0.5, ''), choose(3), ...reads.map((hp, i) => choose(3.25 + i / 4, { ...PLATES, you_left_hp: hp }))]).find((e) => e.type === 'turn').active.you.left.hp;
  assert.deepEqual(hpOf('133/177', '133/177'), { cur: 133, max: 177 });
  assert.deepEqual(hpOf('133/177', '133/177', '1337177'), { cur: 133, max: 177 });
  // One read alone, two that differ, or more HP than the maximum prove no maximum.
  for (const reads of [['133/177'], ['133/177', '133/171'], ['177/133', '177/133']]) assert.equal(hpOf(...reads), undefined, reads.join());
});

test('a maximum learned from a hurt Pokémon invents no hit, and a later full read corrects it', () => {
  const at = (t, plates) => [0, 0.25, 0.5].map((d) => choose(t + d, { ...PLATES, ...plates }));
  // The capture starts mid-battle: Rillaboom was at 60 before it, comes in from the bench and is not hit.
  const bench = parse([msg(0.5, ''), ...at(3, {}), msg(8, '愛管侍，回來！'), msg(11, '上吧！轟擂金剛猩！'), msg(15, '對手的烈咬陸鯊使出了守住！'), ...at(25, { you_left: '轟擂金剛猩', you_left_hp: '60/207' })]);
  assert.deepEqual(bench.filter((e) => e.type === 'turn').at(-1).active.you.left, { species: 'Rillaboom', hp: { cur: 60, max: 207 } });
  assert.deepEqual(bench.filter((e) => e.type === 'hp'), []);
  // 177 misread as 171 on every sample of the first screen.
  const battle = parse([msg(0.5, ''), ...at(3, { you_left_hp: '133/171' }), msg(9, '愛管侍使出了看我嘛！'), ...at(20, { you_left_hp: '177/177' }), msg(29, '愛管侍使出了看我嘛！'), ...at(40, { you_left_hp: '77/177' })]);
  assert.deepEqual(battle.filter((e) => e.type === 'turn').map((e) => e.active.you.left.hp), [{ cur: 133, max: 171 }, { cur: 177, max: 177 }, { cur: 77, max: 177 }]);
  // One read of 77/177 (77 is also the end of 177) is no full HP: it neither replaces the maximum nor gives one.
  const tail = parse([msg(0.5, ''), ...at(3, { you_left_hp: '133/177' }), msg(9, '愛管侍使出了看我嘛！'), choose(20), choose(20.25, { ...PLATES, you_left_hp: '77/177' })]);
  assert.deepEqual(tail.filter((e) => e.type === 'turn').at(-1).active.you.left.hp, { cur: 77, max: 177 });
  for (const raw of ['77 7177', '7 7177']) {
    const noisy = parse([msg(0.5, ''), ...at(3, { you_left_hp: '133/177' }), msg(9, '愛管侍使出了看我嘛！'), ...at(20, { you_left_hp: raw }), msg(29, '愛管侍使出了看我嘛！'), ...at(40, { you_left_hp: '60/177' })]);
    assert.deepEqual(noisy.filter((e) => e.type === 'turn').at(-1).active.you.left.hp, { cur: 60, max: 177 }, raw);
  }
  // A maximum that lost its last digit is no full 13 either.
  const cut = parse([msg(0.5, ''), choose(3), choose(3.25, { ...PLATES, you_left_hp: '133/13' }), choose(3.5, { ...PLATES, you_left_hp: '133/137' }), msg(9, '愛管侍使出了看我嘛！'), ...at(20, { you_left_hp: '133/137' })]);
  assert.deepEqual(cut.filter((e) => e.type === 'turn').map((e) => e.active.you.left.hp), [undefined, { cur: 133, max: 137 }]);
  for (const full of ['177 7177', '1777 177']) assert.deepEqual(parse([msg(0.5, ''), ...at(3, { you_left_hp: full })]).find((e) => e.type === 'turn').active.you.left.hp, { cur: 177, max: 177 }, full);
  assert.equal(parse([msg(0.5, ''), choose(3), choose(3.25, { ...PLATES, you_left_hp: '77/177' })]).find((e) => e.type === 'turn').active.you.left.hp, undefined);
  assert.deepEqual(parse([msg(0.5, ''), ...at(3, { you_left_hp: '77/177' })]).find((e) => e.type === 'turn').active.you.left.hp, { cur: 77, max: 177 });
});

test('live, a turn is there as soon as its choose screen is, not only after the next battle message', () => {
  const at = (t) => [0, 0.25, 0.5].map((d) => choose(t + d, PLATES));
  const start = [msg(0.5, ''), msg(2, 'H派出了烈咬陸鯊和仆刀將軍！'), msg(5, '上吧！愛管侍和雷吉鐸拉戈！'), msg(9, '對手的烈咬陸鯊使出了守住！'), ...at(17), msg(30, '對手的烈咬陸鯊使出了守住！')];
  // The log as it stands just after the second choose screen, 10 s after the last message.
  const now = parse([...start, ...at(40)]).filter((e) => e.type === 'turn');
  assert.deepEqual(now.map((e) => [e.t, e.active.you.left.hp]), [[17, { cur: 177, max: 177 }], [40, { cur: 177, max: 177 }]]);
  // Without HP on its plates it may be a menu after a battle whose result line was missed.
  const menu = [0, 0.25, 0.5].map((d) => choose(40 + d, EMPTY));
  assert.deepEqual(turns(parse([...start, ...menu])), [17]);
  // Nicknames name no Pokémon: then the plate's icon does, or an own HP that reads as a full one.
  const nicknamed = (more, frame = {}) => [0, 0.25, 0.5].map((d) => ({ ...choose(40 + d, { ...EMPTY, opp_left: '阿寶', you_left: '小花', opp_left_hp: '100', ...more }), ...frame }));
  assert.deepEqual(turns(parse([...start, ...nicknamed({ you_left_hp: '1777177' })])), [17, 40]);
  assert.deepEqual(turns(parse([...start, ...nicknamed({}, { icons: { opp_left: { species: 'Garchomp', score: 0.9, margin: 0.2 } } })])), [17, 40]);
  // Nor is a menu whose numbers stand where the HP would.
  const numbers = [0, 0.25, 0.5].map((d) => choose(40 + d, { ...EMPTY, opp_right_hp: '12', you_left_hp: '49,400' }));
  assert.deepEqual(turns(parse([...start, ...numbers])), [17]);
  // A screen a minute or more after the last sign of the battle isn't part of it.
  assert.deepEqual(turns(parse([...start, ...at(95)])), [17]);
});

// A live run's lines: its first says it is a capture. Send-out lines, then the first choice of moves.
const LEADS = [msg(140, '小華派出了烈咬陸鯊和仆刀將軍！'), msg(142, '上吧！愛管侍！雷吉鐸拉戈！')];
const leads = (events) => events.filter((e) => e.type === 'lead').map((e) => [e.t, e.side, e.slot, e.species]);

test('a live game starts at the send-out lines, before its first choose screen, with who stands where', () => {
  const live = { live: true, liveStart: 1 };
  assert.deepEqual(leads(parse([msg(0.5, ''), msg(135, '')], live)), []);
  // The opponent faces you: the one named first stands on the right.
  const first = [[140, 'opp', 'right', 'Garchomp'], [140, 'opp', 'left', 'Kingambit']];
  assert.deepEqual(leads(parse([msg(0.5, ''), LEADS[0]], live)), first);
  assert.deepEqual(leads(parse([msg(0.5, ''), ...LEADS], live)), [...first, [142, 'you', 'left', 'Indeedee'], [142, 'you', 'right', 'Regidrago']]);
  // So does the next game of the capture, while the one before keeps its own.
  const next = [choose(150, PLATES), choose(150.25, PLATES), msg(160, '成功戰勝了小華！'), msg(240, '小華派出了仆刀將軍和烈咬陸鯊！')];
  const log = parse([msg(0.5, ''), ...LEADS, ...next], live);
  assert.deepEqual(log.filter((e) => e.type === 'match').map((e) => e.game), [1, 2]);
  assert.deepEqual(leads(log).slice(-2), [[240, 'opp', 'right', 'Kingambit'], [240, 'opp', 'left', 'Garchomp']]);
});

test('once the plates are read they say where a lead stands, and who it is when its name was not read', () => {
  const swapped = { ...PLATES, opp_left: PLATES.opp_right, opp_right: PLATES.opp_left };
  const after = (first, plates) => leads(parse([msg(0.5, ''), msg(140, first), choose(150, plates), choose(150.25, plates)])).map((l) => l.slice(2));
  assert.deepEqual(after('小華派出了烈咬陸鯊和仆刀將軍！', PLATES), [['left', 'Garchomp'], ['right', 'Kingambit']]);
  assert.deepEqual(after('小華派出了烈咬陸鯊和仆刀將軍！', swapped), [['right', 'Garchomp'], ['left', 'Kingambit']]);
  assert.deepEqual(after('小華派出了小可愛寶和仆刀將軍！', PLATES), [['left', 'Garchomp'], ['right', 'Kingambit']]);
});

test('two sent out at once later in a game are no leads', () => {
  const both = [choose(150, PLATES), choose(150.25, PLATES), msg(160, '愛管侍使出了看我嘛！'), msg(170, '小華派出了雷丘和賽富豪！')];
  assert.equal(leads(parse([msg(0.5, ''), ...LEADS, ...both])).length, 4);
  // Also when that side's own leads line was never read.
  const on = [msg(172, ''), choose(180, PLATES), choose(180.25, PLATES)];
  assert.deepEqual(leads(parse([msg(0.5, ''), LEADS[1], ...both, ...on])).map((l) => l[1]), ['you', 'you']);
});

test('a video with send-out lines and no choose screen has no game; a stopped capture keeps its leads', () => {
  assert.deepEqual(parse([msg(0.5, ''), ...LEADS]), []);
  assert.equal(leads(parse([msg(0.5, ''), ...LEADS], { live: true, liveStart: 1 })).length, 4);
  // Only the newest game of a capture: an earlier stretch with send-out lines and no choose screen stays no game.
  const later = [msg(300, '小華派出了仆刀將軍和烈咬陸鯊！'), choose(310, PLATES), choose(310.25, PLATES)];
  const log = parse([msg(0.5, ''), ...LEADS, msg(160, '成功戰勝了小華！'), ...later], { live: true, liveStart: 1 });
  assert.deepEqual(log.filter((e) => e.type === 'match').length, 1);
  assert.deepEqual(leads(log).map((l) => l[0]), [300, 300]);
});

test('a lead whose name was read stands though the first plates read show another there', () => {
  // Turn 1's choose screen was not read and Garchomp left in it: the first plates read have Raichu in its place.
  const later = { ...PLATES, opp_left: '雷丘' };
  const got = (line) => leads(parse([msg(0.5, ''), msg(140, line), choose(150, later), choose(150.25, later)])).map((l) => l[3]).sort();
  assert.deepEqual(got('小華派出了烈咬陸鯊和仆刀將軍！'), ['Garchomp', 'Kingambit']);
  assert.deepEqual(got('小華派出了烈咬陸沙和仆刀將軍！'), ['Garchomp', 'Kingambit'], 'one character off');
});

test("a result is read whatever the other player's name is made of", () => {
  // The box shows the name on its second row, and a name can be short or hold no letters at all.
  const end = (...rows) => {
    const said = { t: 160, choose: false, regions: { msg: rows.map((text, i) => ({ ...line(text), y: 0.3 + i * 0.4 })) } };
    const log = parse([msg(0.5, ''), ...LEADS, choose(150, PLATES), choose(150.25, PLATES), msg(158, '有一方選擇了投降。'), said, { ...said, t: 160.25 }]);
    return log.filter((e) => e.type === 'end').map((e) => [e.winner, e.forfeit]);
  };
  for (const name of ['5678', 'A1', '7', '明', 'ハル', '56!', '56 ', 'Ken']) {
    assert.deepEqual(end('成功戰勝了', `${name}！`), [['you', true]], name);
    assert.deepEqual(end('輸給了', `${name}！`), [['opp', true]], name);
  }
  // Without its closing mark the name may still be on its way, and a number under another line is no name.
  assert.deepEqual(end('成功戰勝了', '56'), [[null, true]]);
  assert.deepEqual(end('愛管侍使出了', '5678！'), [[null, true]]);
});
