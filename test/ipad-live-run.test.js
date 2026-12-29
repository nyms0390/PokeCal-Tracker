// What the owner's first live run from an iPad (2026-12-24) read wrong or not at all: the opponent's ability and item
// pop-ups, the sex of an Indeedee, hits before a Mega Evolution, draining moves, Telepathy, and the texts read once, half typed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadProfile, Sampler } from '../reader/gates.mjs';
import { LAYOUTS, slotBoxes } from '../reader/icons.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const lines = (...texts) => texts.map((text, i) => ({ conf: 1, x: 0, y: i / 2, ...(typeof text === 'string' ? { text } : text) }));

// One battle as the iPad's ocr.jsonl lines -> its turn log.
function parsed(build, profile = 'ipad-zh') {
  const rows = [], add = (t, regions, more = {}) => rows.push({ t, choose: false, regions, ...more });
  build({
    say: (t, ...msg) => add(t, { msg: lines(...msg) }),
    popup: (t, side, ...text) => add(t, { [side === 'opp' ? 'ability_opp' : 'ability']: lines(...text) }),
    popupIn: (t, region, ...text) => add(t, { [region]: lines(...text) }),
    plate: (t, slot, name, ...hps) => hps.forEach((hp, i) => add(t + i / 4, { [slot]: lines(name), [`${slot}_hp`]: lines(hp) })),
    choose: (t, mons, icons) => { for (const at of [t, t + 0.25]) add(at, Object.fromEntries(Object.entries(mons).flatMap(([slot, [name, hp]]) => [[slot, lines(name)], [`${slot}_hp`, lines(hp)]])), { choose: true, ...(icons ? { icons } : {}) }); },
  });
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-tracker-'));
  try {
    const input = join(dir, 'ocr.jsonl'), out = join(dir, 'turn-log.jsonl');
    writeFileSync(input, [{ profile }, ...rows.sort((a, b) => a.t - b.t).map((r, i) => ({ frame: `s${i}`, i, ...r }))].map((r) => JSON.stringify(r)).join('\n') + '\n');
    execFileSync(process.execPath, ['parse.mjs', input, out], { cwd: root, stdio: 'pipe' });
    return readFileSync(out, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const of = (log, type) => log.filter((e) => e.type === type);
const reveals = (log) => of(log, 'reveal').map((e) => `${e.side} ${e.species}: ${e.ability ?? e.item}`);
const hps = (log, species) => of(log, 'hp').filter((e) => e.species === species).map((e) => [e.from, e.to, e.cause]);

const START = { you_left: ['智揮猩', '197/197'], you_right: ['電肚蛙', '208/208'], opp_left: ['愛管侍', '100%'], opp_right: ['紅蓮鎧騎', '100%'] };
const opening = (b, start = START, icons) => { b.say(1, 'RIVAL03派出了', '愛管侍和紅蓮鎧騎！'); b.say(4, '上吧！', '智揮猩！電肚蛙！'); b.choose(10, start, icons); };

test("the pop-up on the right names the opponent's ability and item, also of a Pokémon you have too", () => {
  const log = parsed((b) => {
    opening(b, { ...START, you_left: ['愛管侍', '177/177'] });
    b.popup(20, 'opp', '愛管侍的', '精神製造者');
    b.popup(24, 'opp', '紅蓮鎧騎的', '碎裂鎧甲');
    b.plate(28, 'opp_left', '愛管侍', '40%', '40%', '40%');
    b.popup(30, 'opp', '愛管侍使用了', '文柚果！');
    b.plate(31, 'opp_left', '愛管侍', '55%', '65%', '65%', '65%');
    b.choose(40, { ...START, you_left: ['愛管侍', '177/177'], opp_left: ['愛管侍', '65%'] });
  });
  assert.deepEqual(reveals(log), ['opp Indeedee: Psychic Surge', 'opp Armarouge: Weak Armor', 'opp Indeedee: Sitrus Berry']);
  assert.ok(of(log, 'hp').some((e) => e.side === 'opp' && e.item === 'Sitrus Berry' && e.from === 40 && e.to === 65));
  assert.ok(of(log, 'hp').every((e) => e.side === 'opp'));
});

test('the last letter of a pop-up line can be lost at the edge of its box', () => {
  const log = parsed((b) => { opening(b); b.popup(20, 'you', '智揮猩使用', '文柚果！'); b.choose(40, START); });
  assert.deepEqual(reveals(log), ['you Oranguru: Sitrus Berry']);
});

test('the pop-up on the left stays yours', () => {
  const log = parsed((b) => { opening(b); b.popup(20, 'you', '電肚蛙的', '電力轉換'); b.choose(40, START); });
  assert.deepEqual(reveals(log), ['you Bellibolt: Electromorphosis']);
});

test('an item is shown by its pop-up, not guessed from what it did', () => {
  const boosted = (...popup) => reveals(parsed((b) => { opening(b); b.say(18, '智揮猩使出了', '精神衝擊！'); if (popup.length) b.popup(19.5, 'opp', ...popup); b.say(20, '對手的紅蓮鎧騎的', '攻擊、特攻大幅提高了！'); b.choose(40, START); }));
  assert.deepEqual(boosted('紅蓮鎧騎使用了', '弱點保險！'), ['opp Armarouge: Weakness Policy']);
  assert.deepEqual(boosted(), []);
});

// A pop-up slides in, stands for a second or two and goes: it is read on every sample of that.
test('a pop-up read many times is one showing, worded as most reads have it', () => {
  const log = parsed((b) => {
    opening(b);
    b.popup(20, 'opp', '紅蓮鎧騎使用了', '弱點'); b.popup(20.25, 'opp', '紅蓮鎧騎使用了', '弱點保險！'); b.popup(20.5, 'opp', '紅蓮鎧騎使用了', '弱點保險！'); b.popup(20.75, 'opp', '紅蓮鎧騎使用了', '弱點保險！'); b.popup(21, 'opp', '紅蓮鎧騎使用了', '弱點保');
    b.choose(40, START);
  });
  assert.deepEqual(of(log, 'reveal').map((e) => [e.t, e.species, e.item, e.raw]), [[20, 'Armarouge', 'Weakness Policy', '紅蓮鎧騎使用了 / 弱點保險！']]);
});

test('a pop-up that stands for long is one showing', () => {
  const log = parsed((b) => {
    opening(b);
    for (const t of [20, 20.25, 20.5, 22.5, 24.5, 24.75]) b.popup(t, 'opp', '紅蓮鎧騎使用了', '文柚果！'); // the reader looks again every 2 s
    b.choose(40, START);
  });
  assert.deepEqual(of(log, 'hp').filter((e) => e.item === 'Sitrus Berry').map((e) => e.t), [20]);
});

test('one read of a pop-up that names nothing does not hide the reads that do', () => {
  const shown = (...reads) => reveals(parsed((b) => { opening(b); reads.forEach((r, i) => b.popup(20 + i / 4, 'you', ...r)); b.choose(40, START); }));
  assert.deepEqual(shown(['智揮猩使用了', '文袖呆！'], ['智揮猩使用了', '文柚果！']), ['you Oranguru: Sitrus Berry']);
  assert.deepEqual(shown(['智揮猩使用了', '文柚果！'], ['智揮猩使用了', '文袖呆！']), ['you Oranguru: Sitrus Berry']);
});

test('the same ability shown for two Pokémon, one after the other, is two showings', () => {
  const log = parsed((b) => {
    opening(b, { ...START, you_left: ['暴鯉龍', '197/197'], you_right: ['暴飛龍', '208/208'] });
    for (const t of [12, 12.25, 12.5]) b.popup(t, 'you', '暴鯉龍的', '威嚇');
    for (const t of [14.5, 14.75, 15]) b.popup(t, 'you', '暴飛龍的', '威嚇');
    b.choose(40, { ...START, you_left: ['暴鯉龍', '197/197'], you_right: ['暴飛龍', '208/208'] });
  });
  assert.deepEqual(reveals(log), ['you Gyarados: Intimidate', 'you Salamence: Intimidate']);
});

test('the same berry eaten twice in a game is two showings', () => {
  const log = parsed((b) => {
    opening(b);
    for (const t of [20, 20.25, 20.5, 60, 60.25, 60.5]) b.popup(t, 'opp', '紅蓮鎧騎使用了', '文柚果！');
    b.choose(40, START); b.choose(80, START);
  });
  assert.deepEqual(of(log, 'hp').filter((e) => e.item === 'Sitrus Berry').map((e) => e.t), [20, 60]);
});

test('a berry that weakens a hit is shown, and the hit keeps its damage', () => {
  const log = parsed((b) => {
    opening(b);
    b.say(20, '智揮猩使出了', '真氣彈！');
    b.popup(22, 'opp', '紅蓮鎧騎使用了', '蓮蒲果！');
    b.plate(23, 'opp_right', '紅蓮鎧騎', '100%', '60%', '30%', '30%', '30%');
    b.say(25, '對對手的紅蓮鎧騎', '效果絕佳！');
    b.choose(40, { ...START, opp_right: ['紅蓮鎧騎', '30%'] });
  });
  assert.deepEqual(reveals(log), ['opp Armarouge: Chople Berry']);
  assert.deepEqual(hps(log, 'Armarouge'), [[100, 30, 'move']]);
});

test('the icon tells the female from the male where they are two forms', () => {
  const icon = (species) => ({ opp_left: { species, shiny: false, score: 9, margin: 12 } });
  const lead = (icons) => of(parsed((b) => { opening(b, START, icons); b.choose(40, START, icons); }), 'turn')[0].active.opp.left.species;
  assert.equal(lead(icon('Indeedee-F')), 'Indeedee-F');
  assert.equal(lead(icon('Indeedee')), 'Indeedee');
  assert.equal(lead({ preview_opp_3: icon('Indeedee-F').opp_left }), 'Indeedee-F'); // on the team select screen
});

test('a hit before the Mega Evolution is on the Pokémon as it was then, one after it on the Mega', () => {
  const at = (hp) => ({ ...START, you_right: ['三首惡龍', '169/169'], opp_left: ['姆克鷹', hp] });
  const log = parsed((b) => {
    b.say(1, 'Rival派出了', '姆克鷹和紅蓮鎧騎！'); b.say(4, '上吧！', '智揮猩！三首惡龍！');
    b.choose(10, at('100%'));
    b.say(20, '三首惡龍使出了', '大聲咆哮！');
    b.plate(22, 'opp_left', '姆克鷹', '100%', '85%', '71%', '71%', '71%');
    b.choose(40, at('71%'));
    b.say(50, '對手的姆克鷹超級進化成了', '超級姆克鷹！');
    b.say(60, '三首惡龍使出了', '大聲咆哮！');
    b.plate(62, 'opp_left', '姆克鷹', '71%', '65%', '60%', '60%', '60%');
    b.choose(80, at('60%'));
  });
  assert.deepEqual(hps(log, 'Staraptor'), [[100, 71, 'move']]);
  assert.deepEqual(hps(log, 'Staraptor-Mega'), [[71, 60, 'move']]);
});

test('a draining attack heals its user, and Telepathy keeps the partner out of it', () => {
  const low = { ...START, you_right: ['電肚蛙', '58/208'] };
  const log = parsed((b) => {
    opening(b, low);
    b.say(20, '電肚蛙使出了', '抛物面充電！');
    b.say(24, '智揮猩', '不會受到同伴的攻擊！');
    b.plate(28, 'opp_left', '愛管侍', '100%', '80%', '57%', '57%', '57%');
    b.plate(31, 'you_right', '電肚蛙', '58/208', '80/208', '104/208', '104/208', '104/208');
    b.say(33, '從對手的愛管侍那裡', '吸取了體力！');
    b.choose(40, { ...low, you_right: ['電肚蛙', '104/208'], opp_left: ['愛管侍', '57%'] });
  });
  assert.deepEqual(hps(log, 'Bellibolt'), [[58, 104, 'heal']]);
  assert.deepEqual(hps(log, 'Oranguru'), []);
  assert.deepEqual(reveals(log), ['you Oranguru: Telepathy']);
});

test('a heal nothing explains stays unknown: the last move was another Pokémon\'s', () => {
  const log = parsed((b) => {
    opening(b, { ...START, opp_left: ['愛管侍', '15%'] });
    b.say(20, '智揮猩使出了', '戲法空間！');
    b.plate(24, 'opp_left', '愛管侍', '15%', '29%', '40%', '40%', '40%');
    b.choose(40, { ...START, opp_left: ['愛管侍', '40%'] });
  });
  assert.deepEqual(hps(log, 'Indeedee'), [[15, 40, 'unknown']]);
});

// Every message is read on several samples now, also the ones where it is still being drawn.
test('a message that scrolls is one message, however often each half was read', () => {
  const log = parsed((b) => {
    opening(b);
    b.popup(19, 'you', '電肚蛙的', '威嚇');
    for (const t of [20, 20.25, 20.5, 20.75]) b.say(t, '對手的愛管侍和', '對手的紅蓮鎧騎的');
    b.say(21, '到手的受管待和', '對手的紅蓮鎧騎的'); // the box as it starts to move
    for (const t of [21.25, 21.5, 21.75, 22, 22.25]) b.say(t, '對手的紅蓮鎧騎的', '攻擊降低了！');
    b.choose(40, START);
  });
  assert.deepEqual(of(log, 'stat').map((e) => [e.species, e.stages]), [['Indeedee', { atk: -1 }], ['Armarouge', { atk: -1 }]]);
});

test('a stroke of the scene read above the message on one sample does not make a second message', () => {
  const log = parsed((b) => {
    opening(b);
    for (const t of [20, 20.25, 20.5, 20.75]) b.say(t, '智揮猩使出了', '重踏！');
    b.say(21, { text: '一一', conf: 0.79, y: -0.3 }, '智揮猩使出了', '重踏！');
    b.say(21.25, '智揮猩使出了', '重踏！');
    b.choose(40, START);
  });
  assert.deepEqual(of(log, 'move').map((e) => e.move), ['Bulldoze']);
});

test('a row of the message box read as two lines while it is drawn is one line, the surer one', () => {
  const log = parsed((b) => {
    opening(b);
    b.say(19.25, '智揮猩使出了', '暗影球！'); b.say(19.5, '智揮猩使出了', '暗影球！');
    b.plate(19.25, 'opp_right', '紅蓮鎧騎', '100%', '80%', '60%', '48%', '48%', '48%');
    b.say(20.5, '對對手的紅蓮鎧騎', { text: '效用经传', conf: 0.87, y: 0.45 }, { text: '效果絕佳！', y: 0.5 }); // the second row, split in two as it is drawn
    for (const t of [20.75, 21, 21.25, 21.5, 21.75, 22]) b.say(t, '對對手的紅蓮鎧騎', '效果絕佳！');
    b.choose(40, { ...START, opp_right: ['紅蓮鎧騎', '48%'] });
  });
  assert.deepEqual(hps(log, 'Armarouge'), [[100, 48, 'move']]);
});

test('another message read once beside a settled one is kept: it differs in its letters, not by missing ones', () => {
  const after = (first, second, start = START) => parsed((b) => {
    opening(b);
    b.say(18, '智揮猩使出了', '精神衝擊！');
    for (const t of [20, 20.25, 20.5, 20.75]) b.say(t, ...first);
    b.say(21, ...second);
    b.choose(40, start);
  });
  assert.deepEqual(of(after(['對手的愛管侍倒下了！'], ['對手的紅蓮鎧騎倒下了！'], { you_left: START.you_left, you_right: START.you_right }), 'faint').map((e) => e.species), ['Indeedee', 'Armarouge']);
  assert.deepEqual(of(after(['對手的紅蓮鎧騎的', '防禦降低了！'], ['對手的紅蓮鎧騎的', '速度提高了！']), 'stat').map((e) => e.stages), [{ def: -1, spe: 1 }]);
  assert.deepEqual(of(after(['對對手的紅蓮鎧騎', '效果絕佳！'], ['對對手的愛管侍', '效果絕佳！']), 'hp').map((e) => e.species).sort(), ['Armarouge', 'Indeedee']);
});

test('a scrolled message whose last mark was never read still ends where the next message starts', () => {
  const log = parsed((b) => {
    opening(b);
    for (const t of [20, 20.25, 20.5]) b.say(t, '對手的愛管侍和', '對手的紅蓮鎧騎的');
    for (const t of [21, 21.25, 21.5]) b.say(t, '對手的紅蓮鎧騎的', '攻擊降低了');
    for (const t of [22.5, 22.75, 23]) b.say(t, '對手的紅蓮鎧騎的', '速度提高了！');
    b.choose(40, START);
  });
  assert.deepEqual(of(log, 'stat').map((e) => [e.species, e.stages]), [['Indeedee', { atk: -1 }], ['Armarouge', { atk: -1, spe: 1 }]]);
});

test('the message after a scrolled one is its own, though it starts with the same line', () => {
  const log = parsed((b) => {
    opening(b);
    for (const t of [20, 20.25, 20.5, 20.75]) b.say(t, '對手的愛管侍和', '對手的紅蓮鎧騎的');
    for (const t of [21, 21.25, 21.5]) b.say(t, '對手的紅蓮鎧騎的', '攻擊降低了！');
    for (const t of [23, 23.25, 23.5]) b.say(t, '對手的紅蓮鎧騎的', '速度提高了！');
    b.choose(40, START);
  });
  assert.deepEqual(of(log, 'stat').map((e) => [e.species, e.stages]), [['Indeedee', { atk: -1 }], ['Armarouge', { atk: -1, spe: 1 }]]);
});

test("the opponent's send-out counts though the trainer's name was not read", () => {
  const log = parsed((b) => {
    opening(b);
    b.say(20, '對手的紅蓮鎧騎倒下了！');
    for (const t of [24, 24.25, 24.5]) b.say(t, '派出了', '烈咬陸鯊！');
    b.choose(40, { ...START, opp_right: ['烈咬陸鯊', '100%'] });
  });
  assert.deepEqual(of(log, 'switch').map((e) => [e.side, e.in, e.src]), [['opp', 'Garchomp', 'ocr']]);
});

// A shared window's picture is soft, and a name on a plate can come out with two letters wrong on every sample.
test('a plate whose name is read badly is still the Pokémon of that side it is nearest to', () => {
  const hit = (name) => {
    const log = parsed((b) => {
      opening(b);
      b.say(20, '對手的紅蓮鎧騎使出了', '精神強念！');
      b.plate(22, 'you_right', name, '208/208', '170/208', '131/208', '131/208', '131/208');
      b.say(26, '對手的愛管侍使出了', '魔法閃耀！');
      b.plate(28, 'you_right', name, '131/208', '100/208', '77/208', '77/208', '77/208');
      b.choose(40, { ...START, you_right: ['電肚蛙', '77/208'] });
    });
    return hps(log, 'Bellibolt');
  };
  const each = [[208, 131, 'move'], [131, 77, 'move']];
  assert.deepEqual(hit('電肚蛙'), each);
  assert.deepEqual(hit('电肚娃'), each); // no species of the catalog is near, but one of the two on the field is
  assert.notDeepEqual(hit('級別V'), each); // not a name at all
});

// ---------- reader ----------
// A frame of strokes in the given boxes (reference pixels).
function strokes(P, ...boxes) {
  const f = { width: P.refW, height: P.refH, data: new Uint8Array(P.refW * P.refH * 3).fill(20) };
  for (const [x, y, w, h] of boxes) for (let v = y; v < y + h; v++) for (let u = x; u < x + w; u++) if (v % 12 < 5) f.data.fill(250, (v * P.refW + u) * 3, (v * P.refW + u) * 3 + 3);
  return f;
}
const ipad = () => loadProfile(`${root}profiles/ipad-zh.json`);

test("the iPad reads both sides' pop-ups, each from its own place", () => {
  const P = ipad();
  // The text of a pop-up as measured on the recording of 2026-12-22: right-aligned on the right side.
  for (const [name, box] of [['ability', [200, 625, 240, 90]], ['ability_opp', [1926, 620, 240, 90]]]) {
    const s = new Sampler(P), f = strokes(P, box);
    const read = [0, 0.25, 0.5].flatMap((t) => s.next(f, t, false).jobs.map((j) => j[0])).filter((r) => r.startsWith('ability'));
    assert.deepEqual([...new Set(read)], [name]);
  }
});

test("the Switch player view reads the pop-ups of all four places, each from its own box", () => {
  const P = loadProfile(`${root}profiles/player-zh.json`);
  // The text of a pop-up as measured on 1080p player-view videos, here at 1280×720: two lines beside the picture of the
  // item or Pokémon, left-aligned on the own side and right-aligned on the opponent's. A side's two Pokémon have their
  // pop-ups at two heights, 96 px apart: the upper one is your left Pokémon's and the opponent's right one's. The
  // third box has as few strokes as the shortest seen, an ability of two characters (about 130, under the iPad's
  // limit of 300).
  const places = [
    ['ability', [105, 268, 106, 48]], ['ability_opp', [1045, 267, 127, 50]], ['ability_opp', [1130, 300, 43, 20]],
    ['ability_low', [106, 364, 126, 49]], ['ability_low_opp', [1089, 364, 85, 49]], ['ability_low_opp', [1130, 396, 43, 20]],
  ];
  for (const [name, box] of places) {
    const s = new Sampler(P), f = strokes(P, box);
    const read = [0, 0.25, 0.5].flatMap((t) => s.next(f, t, false).jobs.map((j) => j[0])).filter((r) => r.startsWith('ability'));
    assert.deepEqual([...new Set(read)], [name]);
  }
});

test("on the Switch player view a pop-up in a side's lower place is that side's too", () => {
  const log = parsed((b) => {
    opening(b);
    b.popupIn(20, 'ability_low', '電肚蛙使用了', '吃剩的東西！');
    b.popupIn(24, 'ability_low_opp', '愛管侍的', '精神製造者');
    b.choose(40, START);
  }, 'player-zh');
  assert.deepEqual(reveals(log), ['you Bellibolt: Leftovers', 'opp Indeedee: Psychic Surge']);
});

// The message box and the pop-ups are read until what was read stands still, then left alone until their strokes change.
test('a text is read on every sample until three reads in a row agree, and again when it changes', () => {
  const P = ipad(), s = new Sampler(P), [x, y] = P.msgText;
  const half = strokes(P, [x, y, 400, 60]), whole = strokes(P, [x, y, 400, 60], [x, y + 80, 90, 60]);
  let t = 0;
  // One sample: the message box's read, handed back with `text` as the recogniser's answer.
  const sample = (f, ...text) => { const jobs = s.next(f, t += 0.25, false).jobs.filter((j) => j[0] === 'msg'); for (const j of jobs) s.read(j, text); return jobs.length; };
  // Typed in: the first line alone, read as it is each time. Two reads that agree do not settle it.
  assert.deepEqual([sample(half, '對手的紅蓮鎧騎使出'), sample(half, '對手的紅蓮鎧騎使出了'), sample(half, '對手的紅蓮鎧騎使出了')], [1, 1, 1]);
  // The move comes under it, three letters wide: read again, and until three reads agree.
  assert.deepEqual([sample(whole, '對手的紅蓮鎧騎使出了', '守'), sample(whole, '對手的紅蓮鎧騎使出了', '守住！'), sample(whole, '對手的紅蓮鎧騎使出了', '守住！'), sample(whole, '對手的紅蓮鎧騎使出了', '守住！')], [1, 1, 1, 1]);
  // It stands: left alone for the next 2 s.
  assert.equal(Array.from({ length: 7 }, () => sample(whole, 'never asked for')).reduce((a, b) => a + b), 0);
  // A first line that stood still long enough to settle is still read again when the second comes.
  const s2 = new Sampler(P);
  const settle = (f, ...text) => { const jobs = s2.next(f, t += 0.25, false).jobs.filter((j) => j[0] === 'msg'); for (const j of jobs) s2.read(j, text); return jobs.length; };
  assert.deepEqual([1, 2, 3, 4, 5].map(() => settle(half, '智揮猩使出了')), [1, 1, 1, 0, 0]);
  assert.equal(settle(whole, '智揮猩使出了', '號令！'), 1);
});

test('strokes that read as no words are scenery: looked at twice a second, and left once they stand', () => {
  const P = ipad(), [x, y] = P.msgText;
  const scene = (k) => strokes(P, [x + 40 * k, y, 300, 60]); // a scene that moves behind the empty box
  const run = (frames, ...text) => { const s = new Sampler(P); return frames.map((f, i) => { const jobs = s.next(f, i / 4, false).jobs.filter((j) => j[0] === 'msg'); for (const j of jobs) s.read(j, text); return jobs.length; }); };
  assert.deepEqual(run([1, 2, 3, 4, 5, 6, 7, 8].map(scene), '1', ':'), [1, 0, 1, 0, 1, 0, 1, 0]);
  assert.deepEqual(run([1, 2, 3, 4, 5, 6, 7, 8].map(scene), '上吧！耿鬼！'), [1, 1, 1, 1, 1, 1, 1, 1]); // words over a moving scene: every sample
  assert.deepEqual(run(Array(10).fill(scene(1)), '06:48'), [1, 0, 1, 0, 1, 0, 0, 0, 0, 0]);
});

test('a text that stands is looked at again every two seconds, so the log can tell standing from gone', () => {
  const P = ipad(), s = new Sampler(P), [x, y] = P.msgText, f = strokes(P, [x, y, 400, 60]);
  const asked = [];
  for (let t = 0; t <= 6; t += 0.25) { const jobs = s.next(f, t, false).jobs.filter((j) => j[0] === 'msg'); for (const j of jobs) s.read(j, ['智揮猩使出了', '精神衝擊！']); if (jobs.length) asked.push(t); }
  assert.deepEqual(asked, [0, 0.25, 0.5, 2.5, 4.5]);
});

test('a read that is slow to come back does not stop the reading', () => {
  const P = ipad(), s = new Sampler(P), [x, y] = P.msgText, f = strokes(P, [x, y, 400, 60]);
  const first = s.next(f, 0.25, false).jobs.find((j) => j[0] === 'msg');
  s.read(first, ['電肚蛙使出了']);
  const asked = [0.5, 0.75, 1, 1.25].map((t) => s.next(f, t, false).jobs.find((j) => j[0] === 'msg'));
  assert.ok(asked.every(Boolean)); // nothing more was handed back yet: every sample asks
  for (const j of asked.slice(0, 3)) s.read(j, ['電肚蛙使出了', '拋物面充電！']);
  assert.equal(s.next(f, 1.5, false).jobs.some((j) => j[0] === 'msg'), false);
});

test('the iPad has a place for every icon, inside the screen or cut by its edge', () => {
  const P = ipad(), boxes = slotBoxes(LAYOUTS[P.icons], P.refW, P.refH);
  assert.equal(Object.keys(boxes).length, 16);
  for (const [slot, [x, y, drawn]] of Object.entries(boxes)) assert.ok(x >= 0 && y >= 0 && x + drawn <= P.refW && y + drawn <= P.refH, slot);
});

// Many reads of one message: a slip of the reader in some of them is no new message and no better wording.
test('a read with a stray mark in it is the message that stands, not a second one', () => {
  const good = '對手的愛管侍倒下了！';
  // The slip in the middle read, as the first read, without its last mark, and with one more character misread.
  for (const reads of [[good, '對手的。愛管侍倒下了！', good], ['對手的。愛管侍倒下了！', good, good], [good, '對手的。愛管侍倒下了', good], [good, '對手的。愛管待倒下了！', good]]) {
    const log = parsed((b) => {
      opening(b);
      reads.forEach((r, i) => b.say(20 + i / 4, r));
      b.choose(30, { ...START, opp_left: ['', ''] });
    });
    assert.deepEqual(of(log, 'faint').map((e) => `${e.side} ${e.species}`), ['opp Indeedee'], reads.join(' | '));
  }
});

test('two messages in one box stay two when one read loses the mark between them', () => {
  const log = parsed((b) => {
    opening(b);
    b.say(20, '對手的愛管侍使出了守住！');
    b.say(22, '對手的紅蓮鎧騎使出了守住！', '但是，招式失敗了！'); b.say(22.25, '對手的紅蓮鎧騎使出了守住', '但是，招式失敗了！'); b.say(22.5, '對手的紅蓮鎧騎使出了守住！', '但是，招式失敗了！');
    b.choose(30, START);
  });
  assert.deepEqual(of(log, 'move').map((e) => `${e.species} ${e.move}`), ['Indeedee Protect', 'Armarouge Protect']);
});

test('of the reads of one message, one the game can say goes before a slip made more often', () => {
  const log = parsed((b) => {
    opening(b);
    b.say(20, '對手的愛管侍使出了守住！');
    for (const t of [20.25, 20.5, 20.75]) b.say(t, '對手的愛管侍使岀了守住！');
    b.choose(30, START);
  });
  assert.deepEqual(of(log, 'move').map((e) => `${e.side} ${e.species} ${e.move}`), ['opp Indeedee Protect']);
});

test('the two slips seen on an English broadcast: a stray mark, and a slip made more often than the good read', () => {
  const log = parsed((b) => {
    b.say(1, 'lan sent out Froslass and Incineroar!'); b.say(4, 'ragi sent out Venusaur and Torkoal!');
    b.choose(10, { you_left: ['Venusaur', '100%'], you_right: ['Torkoal', '100%'], opp_left: ['Froslass', '100%'], opp_right: ['Incineroar', '100%'] });
    b.say(20, 'The opposing Froslass fainted!'); b.say(20.25, 'The opposing. Froslass fainted!'); b.say(20.5, 'The opposing Froslass fainted!');
    b.say(30, 'The opposing Incineroar was damaged by the recoil!');
    for (const t of [30.25, 30.5, 30.75]) b.say(t, 'The opposing Incineroar wasdamaged by the recoil!');
  }, 'broadcast-en');
  assert.deepEqual(of(log, 'faint').map((e) => `${e.side} ${e.species}`), ['opp Froslass']);
  assert.deepEqual(of(log, 'hp').filter((e) => e.cause === 'recoil').map((e) => e.species), ['Incineroar']);
});

test('a weather label misread on one choose screen does not change the weather', () => {
  const log = parsed((b) => {
    opening(b);
    b.say(6, '開始下雪了！');
    b.choose(10, { ...START, field: ['下雪狀態5/5', ''] });
    b.say(20, '對手的愛管侍使出了守住！');
    // As on the live run of 2026-12-25: 下雪狀態 read once as 下雨能, once as 下雪状熊.
    b.choose(30, { ...START, field: ['下雨能4/5', ''] }); b.choose(30.5, { ...START, field: ['下雪状熊4/5', ''] });
  });
  assert.deepEqual(of(log, 'turn').map((e) => [e.field.weather, e.field.weatherTurns]), [['snow', 5], ['snow', 4]]);
});

test('most reads of the weather label decide, with no message to go by', () => {
  const log = parsed((b) => {
    opening(b);
    b.choose(10, { ...START, field: ['下雨能5/5', ''] }); b.choose(10.5, { ...START, field: ['下雪狀態5/5', ''] }); b.choose(11, { ...START, field: ['下雪狀態5/5', ''] });
  });
  assert.deepEqual(of(log, 'turn').map((e) => e.field.weather), ['snow']);
});
