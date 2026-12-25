// The portable reader's pixel code (no model needed): line splitting, profiles and the gates.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { splitLines } from '../reader/lines.mjs';
import { loadProfile, pickProfile, rect, Sampler, textGrid } from '../reader/gates.mjs';
import { seesChooseLabel } from '../reader/read.mjs';

const profiles = fileURLToPath(new URL('../profiles/', import.meta.url));

// A dark frame with glyph-like strokes: rows of "E"s (a 2 px stem and 2 px bars every 5 rows), 10 px apart.
function frameWithLines(width, height, lines) {
  const data = new Uint8Array(width * height * 3).fill(30);
  const px = (x, y) => data.set([255, 255, 255], (y * width + x) * 3);
  for (const [x0, y0, w, h] of lines) {
    for (let gx = x0; gx + 8 <= x0 + w; gx += 10) {
      for (let y = y0; y < y0 + h; y++) { px(gx, y); px(gx + 1, y); }
      for (let y = y0; y < y0 + h; y += 5) for (let x = gx; x < gx + 8; x++) { px(x, y); px(x, Math.min(y0 + h - 1, y + 1)); }
    }
  }
  return { data, width, height };
}

test('splitLines finds each text line and splits chunks far apart on one row', () => {
  const f = frameWithLines(400, 120, [[20, 15, 200, 24], [20, 60, 120, 24], [300, 60, 60, 24]]);
  const ls = splitLines(f, [0, 0, 400, 120]);
  assert.equal(ls.length, 3);
  assert.deepEqual(ls.map((l) => [l.x < 0.1 ? 'left' : l.x > 0.7 ? 'right' : 'middle', l.y < 0.4 ? 'top' : 'bottom']), [['left', 'top'], ['left', 'bottom'], ['right', 'bottom']]);
  assert.ok(ls.every((l) => l.rgb.length === l.w * l.h * 3));
});

test('splitLines returns nothing for an empty box', () => {
  assert.deepEqual(splitLines(frameWithLines(200, 60, []), [0, 0, 200, 60]), []);
});

test('profiles load with their choose templates; boxes scale with the frame', () => {
  for (const name of ['ipad-zh', 'broadcast-en', 'player-zh']) {
    const P = loadProfile(`${profiles}${name}.json`);
    assert.ok(P.signature.mean.length > 0 && P.signature.threshold > 0, name);
    assert.deepEqual(rect(P, { width: P.refW, height: P.refH }, P.msg), P.msg);
    assert.deepEqual(rect(P, { width: P.refW / 2, height: P.refH / 2 }, [100, 100, 40, 20]), [50, 50, 20, 10]);
  }
});

test('the gates read nothing on blank frames and never count a choose screen', () => {
  const P = loadProfile(`${profiles}broadcast-en.json`);
  const s = new Sampler(P);
  const f = { data: new Uint8Array(P.refW * P.refH * 3).fill(20), width: P.refW, height: P.refH };
  for (let i = 0; i < 6; i++) {
    const r = s.next(f, i / 4);
    assert.equal(r.choose, false);
    assert.deepEqual(r.jobs, []);
  }
});

// Eight samples in two seconds. A text that stays is looked at again every 2 s, which this run does not reach.
test('a message on a broadcast is read on every sample until three reads agree, then not on the next ones', () => {
  const P = loadProfile(`${profiles}broadcast-en.json`);
  const s = new Sampler(P);
  const blank = { data: new Uint8Array(P.refW * P.refH * 3).fill(20), width: P.refW, height: P.refH };
  const [x, y, w, h] = P.msgText;
  const msg = frameWithLines(P.refW, P.refH, [[x + 10, y + 10, w - 200, 26]]);
  msg.data.forEach((v, i) => { if (v === 30) msg.data[i] = 20; });
  const reads = [blank, msg, msg, msg, msg, msg, msg, msg].map((f, i) => { const jobs = s.next(f, i / 4).jobs.filter((j) => j[0] === 'msg'); for (const j of jobs) s.read(j, ['Floette used Protect!']); return jobs.length; });
  assert.deepEqual(reads, [0, 1, 1, 1, 0, 0, 0, 0]);
});

test('a 16:9 picture is still read as a broadcast unless the player view is asked for', () => {
  assert.equal(pickProfile(profiles, 'auto', 16 / 9).name, 'broadcast-en');
  assert.equal(pickProfile(profiles, undefined, 1.44).name, 'ipad-zh');
  const P = pickProfile(profiles, 'player-zh', 16 / 9);
  assert.deepEqual([P.name, P.icons, P.language], ['player-zh', 'player-16x9', 'zh-TW']);
  assert.equal(loadProfile(`${profiles}broadcast-en.json`).icons, null);
});

test('the player view\'s choose screen is told by the word COMMAND, not by strokes at its place', async () => {
  const P = loadProfile(`${profiles}player-zh.json`), [x, y, w, h] = P.chooseLabel.box;
  const rec = (text) => ({ read: async (ls) => ls.map(() => ({ text, conf: 0.9 })) }); // stands in for the OCR model
  const blank = { data: new Uint8Array(P.refW * P.refH * 3).fill(20), width: P.refW, height: P.refH };
  const drawn = (dx, dy) => { const f = frameWithLines(P.refW, P.refH, [[x + 12 + dx, y + 16 + dy, w - 26, 20]]); f.data.forEach((v, i) => { if (v === 30) f.data[i] = 20; }); return f; };
  for (const text of ['COMMAND', 'COMMANO', 'C0MMAND', 'OMMAND']) assert.equal(await seesChooseLabel(rec(text), P, drawn(0, 0)), true, text);
  // A game box some pixels off, and what else can stand there: a wall edge, another word, nothing.
  for (const [dx, dy] of [[-9, 0], [9, 0], [0, -9], [0, 9]]) assert.equal(await seesChooseLabel(rec('COMMAND'), P, drawn(dx, dy)), true, `${dx},${dy}`);
  for (const text of ['', '一', 'WIN', 'COMBO']) assert.equal(await seesChooseLabel(rec(text), P, drawn(0, 0)), false, text);
  assert.equal(await seesChooseLabel(rec('COMMAND'), P, blank), false);

  const s = new Sampler(P);
  assert.deepEqual([false, true, true, false].map((seen, i) => s.next(drawn(0, 0), i / 4, seen)).map((r) => [r.choose, r.jobs.some((j) => j[0] === 'opp_left')]), [[false, false], [true, false], [true, true], [false, false]]);
});

test('the iPad choose screen is told by COMMAND too, also where the word is too pale for the stroke count', async () => {
  const P = loadProfile(`${profiles}ipad-zh.json`), [x, y, w] = P.chooseLabel.box;
  const f = frameWithLines(P.refW, P.refH, [[x + 20, y + 30, w - 40, 40]]);
  f.data.forEach((v, i) => { f.data[i] = v === 30 ? 125 : 200; }); // light word on a light background
  assert.equal(textGrid(P, f, P.chooseLabel.box, 1, 1)[0], 0);
  const rec = (text) => ({ read: async (ls) => ls.map(() => ({ text, conf: 0.9 })) });
  assert.equal(await seesChooseLabel(rec('COMMAND'), P, f), true);
  assert.equal(await seesChooseLabel(rec('WIN'), P, f), false);
});
