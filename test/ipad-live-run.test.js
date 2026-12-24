// What the owner's first live run from an iPad (2026-12-24) read wrong or not at all: the opponent's ability and item
// pop-ups, the sex of an Indeedee, hits before a Mega Evolution, draining moves, Telepathy, a Protect whose line was cut.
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
const lines = (...texts) => texts.map((text, i) => ({ text, conf: 1, x: 0, y: i / 2 }));

// One battle as the iPad's ocr.jsonl lines -> its turn log.
function parsed(build) {
  const rows = [], add = (t, regions, more = {}) => rows.push({ t, choose: false, regions, ...more });
  build({
    say: (t, ...msg) => add(t, { msg: lines(...msg) }),
    popup: (t, side, ...text) => add(t, { [side === 'opp' ? 'ability_opp' : 'ability']: lines(...text) }),
    plate: (t, slot, name, ...hps) => hps.forEach((hp, i) => add(t + i / 4, { [slot]: lines(name), [`${slot}_hp`]: lines(hp) })),
    choose: (t, mons, icons) => { for (const at of [t, t + 0.25]) add(at, Object.fromEntries(Object.entries(mons).flatMap(([slot, [name, hp]]) => [[slot, lines(name)], [`${slot}_hp`, lines(hp)]])), { choose: true, ...(icons ? { icons } : {}) }); },
  });
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-tracker-'));
  try {
    const input = join(dir, 'ocr.jsonl'), out = join(dir, 'turn-log.jsonl');
    writeFileSync(input, [{ profile: 'ipad-zh' }, ...rows.sort((a, b) => a.t - b.t).map((r, i) => ({ frame: `s${i}`, i, ...r }))].map((r) => JSON.stringify(r)).join('\n') + '\n');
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
const opening = (b, start = START, icons) => { b.say(1, 'DARIN49派出了', '愛管侍和紅蓮鎧騎！'); b.say(4, '上吧！', '智揮猩！電肚蛙！'); b.choose(10, start, icons); };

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

test('Attack and Sp. Atk sharply raised in one line show Weakness Policy, other boosts do not', () => {
  const boosted = (text) => reveals(parsed((b) => { opening(b); b.say(18, '智揮猩使出了', '精神衝擊！'); b.say(20, '對手的紅蓮鎧騎的', text); b.choose(40, START); }));
  assert.deepEqual(boosted('攻擊、特攻大幅提高了！'), ['opp Armarouge: Weakness Policy']);
  assert.deepEqual(boosted('攻擊、特攻提高了！'), []);
  assert.deepEqual(boosted('攻擊大幅提高了！'), []);
  assert.deepEqual(boosted('攻擊、特攻、速度大幅提高了！'), []);
});

test('Growth in the sun raises both as well, and shows no item', () => {
  const log = parsed((b) => { opening(b); b.say(18, '對手的紅蓮鎧騎使出了', '生長！'); b.say(20, '對手的紅蓮鎧騎的', '攻擊、特攻大幅提高了！'); b.choose(40, START); });
  assert.deepEqual(reveals(log), []);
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
    b.say(1, 'Trick派出了', '姆克鷹和紅蓮鎧騎！'); b.say(4, '上吧！', '智揮猩！三首惡龍！');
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

test('Protect is in the log once: from its own line, or from the stance where that line was cut', () => {
  const protects = (move) => of(parsed((b) => { opening(b); b.say(20, '對手的紅蓮鎧騎使出了', ...move); b.say(23, '對手的紅蓮鎧騎', '擺出了防守的架勢！'); b.choose(40, START); }), 'move').map((e) => `${e.side}.${e.slot} ${e.species} ${e.move}`);
  assert.deepEqual(protects(['守住！']), ['opp.right Armarouge Protect']);
  assert.deepEqual(protects([]), ['opp.right Armarouge Protect']);
});

test('Endure\'s stance is not Protect', () => {
  const log = parsed((b) => { opening(b); b.say(23, '對手的紅蓮鎧騎', '擺出了挺住攻擊的架勢！'); b.choose(40, START); });
  assert.deepEqual(of(log, 'move'), []);
});

test('a critical hit counts though the first line of its message was lost', () => {
  const log = parsed((b) => {
    opening(b);
    b.say(20, '智揮猩使出了', '重踏！'); b.say(24, '對電肚蛙', '效果絕佳！'); b.say(26, '電肚蛙的要害！');
    b.choose(40, { ...START, you_right: ['電肚蛙', '166/208'] });
  });
  assert.deepEqual(of(log, 'hp').filter((e) => e.species === 'Bellibolt').map((e) => [e.to, e.crit]), [[166, true]]);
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

test('a message read before its move had come is read again, but not for ever', () => {
  const P = ipad(), s = new Sampler(P), [x, y] = P.msgText;
  const f = strokes(P, [x, y, 400, 60]);
  let t = 0;
  const reads = (n) => Array.from({ length: n }, () => s.next(f, t += 0.25, false).jobs.filter((j) => j[0] === 'msg').length).reduce((a, b) => a + b);
  assert.equal(reads(4), 1);
  assert.equal(reads(4), 0);
  s.sawMessage(['對手的紅蓮鎧騎使出了']);
  assert.equal(reads(4), 1);
  for (let i = 0; i < 10; i++) { s.sawMessage(['對手的紅蓮鎧騎使出了']); reads(1); }
  assert.equal(reads(4), 0);
  s.sawMessage(['對手的紅蓮鎧騎使出了', '守住！']); // whole: the next message starts over
  s.sawMessage(['智揮猩使出了']);
  assert.equal(reads(4), 1);
});

test('the iPad has a place for every icon, inside the screen or cut by its edge', () => {
  const P = ipad(), boxes = slotBoxes(LAYOUTS[P.icons], P.refW, P.refH);
  assert.equal(Object.keys(boxes).length, 16);
  for (const [slot, [x, y, drawn]] of Object.entries(boxes)) assert.ok(x >= 0 && y >= 0 && x + drawn <= P.refW && y + drawn <= P.refH, slot);
});
