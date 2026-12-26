// Finding the game in a shared picture (reader/locate.mjs): the rectangles its lines give, and the choice among them
// by what a profile reads. CI has no OCR model, so the recogniser is a stand-in that knows two colours: the made-up
// game has strokes of one where a screen draws its HP, and the stand-in "reads" such strokes as that HP. Everything
// else is the real code: the lines, the places a profile reads, the cut-outs, the choice.
// The app's side (ui/locator.mjs, the routes) is at the end. Real pictures were measured by hand (docs/DECISIONS.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { allProfiles } from '../reader/gates.mjs';
import { areaToBox, boxToArea, byLikelihood, candidates, jpegSize, locate, profileByReading, reads, teamIn } from '../reader/locate.mjs';
import { SHEET } from '../reader/sheet.mjs';
import { TEAM_SCREEN } from '../reader/team-screen.mjs';
import { createLocator } from '../ui/locator.mjs';
import { createApp } from '../ui/server.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const profiles = allProfiles(join(root, 'profiles'));
const profile = (name) => profiles.find((p) => p.name === name);
const RATIOS = [...new Set(profiles.map((p) => p.aspect))];

// ---------- made-up pictures ----------
const PCT = [255, 0, 255], HP = [0, 255, 255]; // "100%" and "177/177"
function picture(width, height, fill = 0) { return { data: new Uint8Array(width * height * 3).fill(fill), width, height }; }
function paint(f, [x, y, w, h], colour) {
  for (let j = Math.max(0, Math.round(y)); j < Math.min(f.height, Math.round(y + h)); j++) {
    for (let i = Math.max(0, Math.round(x)); i < Math.min(f.width, Math.round(x + w)); i++) f.data.set(typeof colour === 'function' ? colour(i, j) : colour, (j * f.width + i) * 3);
  }
}
// A game at `box`: a smooth scene (no lines of its own) and, when `P` is given, that screen's HP in their places.
function game(f, box, P = null) {
  paint(f, box, (i, j) => { const v = Math.round(110 + 50 * Math.sin(i / 41) + 40 * Math.cos(j / 29)); return [v, v, Math.round(v * 0.8)]; });
  if (!P) return;
  const sx = box[2] / P.refW, sy = box[3] / P.refH;
  for (const [name, [x, y, w, h], isHp] of P.plates) if (isHp) write(f, [box[0] + x * sx, box[1] + y * sy, w * sx, h * sy], P.ownHp === 'pct' || name.startsWith('opp') ? PCT : HP);
}
// Strokes like a row of letters in a box, in `colour` on dark, so that the reader's line splitting finds a line there.
function write(f, [x, y, w, h], colour) {
  paint(f, [x, y, w, h], [20, 20, 20]);
  const top = y + h * 0.25, tall = h * 0.5;
  for (let gx = x + w * 0.15; gx + 8 < x + w * 0.85; gx += 10) {
    paint(f, [gx, top, 2, tall], colour);
    for (let by = top; by < top + tall; by += 5) paint(f, [gx, by, 8, 2], colour);
  }
}
// A browser window: a light bar with an address field on top, the game under it over the whole width.
function browserWindow(width, bar, ratio, P) {
  const f = picture(width, bar + Math.round(width / ratio));
  paint(f, [0, 0, width, bar], [235, 235, 235]);
  paint(f, [100, bar * 0.4, width - 250, bar * 0.3], [252, 252, 252]);
  const box = [0, bar, width, f.height - bar];
  game(f, box, P);
  return { f, box };
}
// The stand-in recogniser: a cut-out with strokes in one of the two colours reads as that HP, anything else as nothing.
const rec = {
  async read(items) {
    return items.map(({ rgb }) => {
      const count = (c) => { let n = 0; for (let p = 0; p < rgb.length; p += 3) if (c.every((v, k) => Math.abs(rgb[p + k] - v) < 60)) n++; return n; };
      return count(PCT) > 20 ? { text: '100%', conf: 0.99 } : count(HP) > 20 ? { text: '177/177', conf: 0.99 } : { text: '', conf: 0 };
    });
  },
};
const off = (got, want) => Math.max(...got.map((v, i) => Math.abs(v - want[i]) / want[i < 2 ? i + 2 : i]));

// ---------- the rectangles ----------
test('a 16:9 game under a browser bar is found as 16:9, though the window is nearer to the iPad\'s shape', () => {
  for (const [width, bar] of [[800, 80], [1000, 80], [1200, 80], [1600, 100]]) {
    const { f, box } = browserWindow(width, bar, 16 / 9);
    // The case of review M-20261223-02: by its own shape this window is the iPad's.
    if (width <= 1200) assert.ok(Math.abs(f.width / f.height - 1.439) < Math.abs(f.width / f.height - 1.778), `${width}: nearer to 1.44`);
    const first = byLikelihood(candidates(f, RATIOS))[0];
    assert.equal(first.ratio, 1.778, `${width}`);
    assert.ok(off(first.box, box) < 0.005, `${width}: ${first.box} for ${box}`);
  }
});

test('a game that is part of the picture is found by the lines around it, in a light page and a dark one', () => {
  for (const page of [255, 15]) {
    const f = picture(1470, 882, page), box = [24, 70, 1029, 579];
    paint(f, [300, 12, 500, 36], page > 100 ? [240, 240, 240] : [34, 34, 34]); // a search field
    game(f, box);
    const first = byLikelihood(candidates(f, RATIOS))[0];
    assert.equal(first.ratio, 1.778);
    assert.ok(off(first.box, box) < 0.005, `page ${page}: ${first.box}`);
  }
});

test('an iPad game under a title bar is 1.44:1, and a picture that is the game is the whole picture', () => {
  const { f, box } = browserWindow(1000, 100, 1.439); // a bar over 12% of the height, which the old guess centred
  const first = byLikelihood(candidates(f, RATIOS))[0];
  assert.equal(first.ratio, 1.439);
  assert.ok(off(first.box, box) < 0.005, String(first.box));
  const whole = picture(1280, 720);
  game(whole, [0, 0, 1280, 720]);
  assert.deepEqual(byLikelihood(candidates(whole, RATIOS))[0].box, [0, 0, 1280, 720]);
});

test('a picture with no rectangle of a game\'s shape gives none', () => {
  assert.deepEqual(candidates(picture(1000, 900, 20), RATIOS), []);
});

// ---------- the choice by reading ----------
test('the box and the screen are the ones that read: the player\'s view, a broadcast, the iPad', async () => {
  for (const [name, ratio] of [['player-zh', 16 / 9], ['broadcast-en', 16 / 9], ['ipad-zh', 1.439]]) {
    const { f, box } = browserWindow(1200, 80, ratio, profile(name));
    // Asked to prefer another screen, and offered a box that is 5% off: what reads wins over both.
    const wrong = [box[0], box[1] - Math.round(box[3] * 0.05), box[2], box[3]];
    const { found } = await locate({ rec, profiles, frame: f, also: [wrong], first: name === 'player-zh' ? 'broadcast-en' : 'player-zh' });
    assert.equal(found?.profile, name);
    assert.ok(off(found.box, box) < 0.005, `${name}: ${found.box} for ${box}`);
  }
});

test('a box that reads is kept, also when the lines give another a pixel off', async () => {
  const P = profile('player-zh'), { f, box } = browserWindow(1200, 80, 16 / 9, P);
  const mine = [box[0] + 2, box[1] + 1, box[2] - 3, box[3] - 2];
  assert.deepEqual((await locate({ rec, profiles, frame: f, also: [mine] })).found.box, mine);
});

test('with no battle on screen nothing is found, and the guess is the likeliest rectangle', async () => {
  const { f, box } = browserWindow(1200, 80, 16 / 9);
  const { found, guess } = await locate({ rec, profiles, frame: f });
  assert.equal(found, null);
  assert.equal(guess.ratio, 1.778);
  assert.ok(off(guess.box, box) < 0.005);
});

test('your own team menu, open before any battle, tells the box and the screen', async () => {
  for (const [name, ratio] of [['player-zh', 16 / 9], ['ipad-zh', 1.439]]) {
    const { f, box } = browserWindow(1200, 80, ratio), P = profile(name);
    const [ax, ay, aw] = P.teamScreen, s = box[2] / P.refW, k = (aw * s) / 1280;
    const menu = ([x, y, w, h], colour) => paint(f, [box[0] + ax * s + x * k, box[1] + ay * s + y * k, w * k, h * k], colour);
    menu(TEAM_SCREEN.tabs.ability, [184, 233, 15]); menu(TEAM_SCREEN.tabs.status, [150, 161, 225]);
    for (const y of TEAM_SCREEN.rows) for (const x of TEAM_SCREEN.cols) menu([x, y, 497, 126], [131, 119, 188]);
    // Started as a broadcast, the menu shows it is the player's own screen. The box in use, 1% off, still shows the
    // menu's colours, and the middle of the iPad's screen is the Switch's menu: the right box wins over both.
    const low = [box[0], box[1] - Math.round(box[3] * 0.008), box[2], box[3]], middle = [box[0], Math.round(box[1] + ay * s), box[2], Math.round((box[2] * 9) / 16)];
    for (const [also, first] of [[[], 'broadcast-en'], [[low], name], [[middle], 'player-zh']]) {
      const { found } = await locate({ rec, profiles, frame: f, also, first });
      assert.equal(found?.profile, name);
      assert.ok(found.menu);
      assert.ok(off(found.box, box) < 0.004, `${name}, ${also}: ${found.box} for ${box}`);
    }
  }
});

// 2026-12-26: a video showed the menu 13 px lower than its battles stand. The menu says which screen it is and is read
// where it stands; the game's box, which the battles are read in, does not follow it.
test('a menu a little off its place is read there and leaves the game\'s box where it is', async () => {
  const { f, box } = browserWindow(1200, 80, 16 / 9), k = box[2] / 1280, down = 13;
  const menu = ([x, y, w, h], colour) => paint(f, [box[0] + x * k, box[1] + (y + down) * k, w * k, h * k], colour);
  menu([403, 134, 247, 29], [184, 233, 15]); menu([650, 134, 225, 29], [150, 161, 225]);
  for (const y of TEAM_SCREEN.rows) for (const x of TEAM_SCREEN.cols) menu([x, y, 497, 126], [131, 119, 188]);
  const { found } = await locate({ rec, profiles, frame: f, also: [box], first: 'broadcast-en' });
  assert.deepEqual([found?.profile, found?.menu, found?.box], ['player-zh', true, box]);
  const seen = await teamIn(rec, profiles, f, found);
  assert.deepEqual([seen.teamScreen.tab, seen.teamScreen.mons.length], ['ability', 6]);
});

// Review M-20261223-06: on a real menu a card's own lines and the next row's cards made steps as strong as the borders,
// so each screen's box settled at a different place and the iPad went for the Switch.
test('an iPad menu with lines inside its cards is the iPad, whichever of its boxes is in use', async () => {
  const P = profile('ipad-zh');
  for (const width of [800, 1200]) {
    const { f, box } = browserWindow(width, 80, 1.439), s = box[2] / P.refW, k = box[2] / 1280, top = box[1] + P.teamScreen[1] * s;
    const menu = ([x, y, w, h], colour) => paint(f, [box[0] + x * k, top + y * k, w * k, h * k], colour);
    paint(f, box, [255, 235, 205]);
    menu(TEAM_SCREEN.tabs.ability, [184, 233, 15]); menu(TEAM_SCREEN.tabs.status, [150, 161, 225]);
    for (const y of TEAM_SCREEN.rows) for (const x of TEAM_SCREEN.cols) {
      menu([x, y, 497, 126], [131, 119, 188]);
      menu([x + 300, y + 5, 190, 4], [250, 250, 255]); // a light line under the card's upper edge
      menu([x + 30, y + 114, 400, 4], [60, 40, 150]); // and a dark one above its lower edge
    }
    const middle = [box[0], Math.round(top), box[2], Math.round((box[2] * 9) / 16)];
    for (const [also, first] of [[[], null], [[box], 'ipad-zh'], [[middle], 'player-zh']]) {
      const { found } = await locate({ rec, profiles, frame: f, also, first });
      assert.equal(found?.profile, 'ipad-zh', `${width}, ${also}`);
      assert.ok(off(found.box, box) < 0.005, `${width}, ${also}: ${found.box} for ${box}`);
    }
  }
});

// The iPad's list of teams, with its pop-up open, has the tabs' and cards' colours at their places in a box that is off:
// it was taken for the menu, and the box moved there just before the menu opened.
test('the menu\'s colours without its cards are not the menu', async () => {
  const { f, box } = browserWindow(1200, 80, 16 / 9), k = box[2] / 1280;
  const patch = ([x, y, w, h], colour) => paint(f, [box[0] + x * k, box[1] + y * k, w * k, h * k], colour);
  paint(f, box, [131, 119, 188]); // violet all over, so no border stands where a card's should
  patch(TEAM_SCREEN.tabs.ability, [184, 233, 15]); patch(TEAM_SCREEN.tabs.status, [150, 161, 225]);
  assert.equal((await locate({ rec, profiles, frame: f })).found, null);
});

test('a broadcast\'s open team sheet tells the screen before any battle, and is read where it was found', async () => {
  const { f, box } = browserWindow(1200, 80, 16 / 9), k = box[2] / 1280;
  for (const y of SHEET.rows) for (const x of SHEET.cols) {
    paint(f, [box[0] + (x + 1) * k, box[1] + (y + 4) * k, 295 * k, 21 * k], SHEET.headerColour); // as on the stills
    const [nx, ny, nw, nh] = SHEET.fields.nature;
    paint(f, [box[0] + (x + nx) * k, box[1] + (y + ny) * k, nw * k, nh * k], [250, 250, 250]);
  }
  const { found } = await locate({ rec, profiles, frame: f, first: 'player-zh' });
  assert.equal(found?.profile, 'broadcast-en');
  assert.ok(found.sheet && off(found.box, box) < 0.005);
  // Review M-20261224-17: a box in use a few pixels off still has the sheet's colours, and gave garbled text.
  const low = [box[0], box[1] - 8, box[2], box[3]];
  const again = (await locate({ rec, profiles, frame: f, also: [low], first: 'broadcast-en' })).found;
  assert.ok(again.sheet && Math.abs(again.box[1] - box[1]) <= 3, `${again.box} for ${box}`);
  const { sheet } = await teamIn(rec, profiles, f, found);
  assert.deepEqual([sheet.side, sheet.mons.length], ['right', 6]);
  assert.equal(await teamIn(rec, profiles, f, null), null);
});

test('a picture that is the game cut a little short is found whole, though no line gives that rectangle', async () => {
  // A broadcast still of 1280x714: 16:9 does not fit it to the pixel, and the game has panels with lines of their own.
  const P = profile('broadcast-en'), f = picture(1280, 714), box = [0, 0, 1280, 714];
  game(f, box, P);
  paint(f, [660, 92, 600, 3], [250, 250, 250]); paint(f, [660, 92, 3, 417], [250, 250, 250]); paint(f, [1257, 92, 3, 417], [250, 250, 250]); paint(f, [660, 506, 600, 3], [250, 250, 250]);
  const { found, guess } = await locate({ rec, profiles, frame: f });
  assert.equal(found?.profile, 'broadcast-en');
  assert.ok(off(found.box, box) < 0.01, `${found.box}`);
  assert.deepEqual(guess.box, box);
});

test('a picture of a game\'s shape is guessed to be the game, not a panel in it; less a bar it is the part under the bar', async () => {
  const f = picture(1280, 720);
  game(f, [0, 0, 1280, 720]);
  // A panel of the iPad's shape with a line all around, as a broadcast shows between games.
  for (const b of [[660, 92, 600, 3], [660, 92, 3, 417], [1257, 92, 3, 417], [660, 506, 600, 3]]) paint(f, b, [250, 250, 250]);
  assert.ok(candidates(f, RATIOS).some((c) => c.ratio === 1.439), 'the panel is a rectangle the lines give');
  const { found, guess } = await locate({ rec, profiles, frame: f });
  assert.equal(found, null);
  assert.deepEqual(guess, { box: [0, 0, 1280, 720], ratio: 1.778 });
  // 800 wide with a bar of 100 has nearly the iPad's shape itself: the guess is still the 16:9 game under the bar.
  const { f: w, box } = browserWindow(800, 100, 16 / 9);
  assert.ok(Math.abs(w.width / w.height / 1.439 - 1) < 0.03);
  const under = (await locate({ rec, profiles, frame: w })).guess;
  assert.equal(under.ratio, 1.778);
  assert.ok(off(under.box, box) < 0.005, `${under.box}`);
});

test('a box in use that reads only part of the HP gives way to one that reads all of them', async () => {
  const P = profile('player-zh'), { f, box } = browserWindow(1200, 80, 16 / 9, P);
  // A box a twentieth too low, where three numbers happen to stand in HP places as well.
  const loose = [box[0], box[1] + Math.round(box[3] * 0.05), box[2], box[3]], sx = loose[2] / P.refW, sy = loose[3] / P.refH;
  for (const [name, [x, y, w, h]] of P.plates.filter(([, , isHp]) => isHp).slice(0, 3)) write(f, [loose[0] + x * sx, loose[1] + y * sy, w * sx, h * sy], name.startsWith('opp') ? PCT : HP);
  const there = await reads(rec, P, f, loose);
  assert.ok(there.sure && there.hp === 3, `the box in use reads three: ${JSON.stringify(there)}`);
  const { found } = await locate({ rec, profiles, frame: f, also: [loose] });
  assert.ok(off(found.box, box) < 0.005, `${found.box} for ${box}`);
});

test('a JPEG\'s size is read from its header, and areas turn into pixels and back', () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xc0, 0, 17, 8, 1080 >> 8, 1080 & 255, 1920 >> 8, 1920 & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  assert.deepEqual(jpegSize(jpeg), { width: 1920, height: 1080 });
  assert.equal(jpegSize(Buffer.from([0xff, 0xd8, 0xff, 0xd9])), null);
  assert.deepEqual(jpegSize(Buffer.concat([jpeg.subarray(0, 8), Buffer.from([0xff, 0xff]), jpeg.subarray(8)])), { width: 1920, height: 1080 }, 'fill bytes before a marker');
  const frame = { width: 2938, height: 1734 }, box = [102, 90, 2701, 1520];
  assert.deepEqual(areaToBox(boxToArea(box, frame), frame), box);
  assert.deepEqual(areaToBox({ x: 0, y: 0.5, w: 1, h: 0.5 }, frame), [0, 867, 2938, 867]);
});

test('two HP in their places are not enough, three are', async () => {
  const P = profile('player-zh'), box = [0, 0, 1280, 720];
  const some = (n) => { const f = picture(1280, 720); game(f, box); P.plates.filter(([, , isHp]) => isHp).slice(0, n).forEach(([name, b]) => write(f, b, name.startsWith('opp') ? PCT : HP)); return f; };
  assert.equal((await reads(rec, P, some(2), box)).sure, false);
  assert.equal((await reads(rec, P, some(3), box)).sure, true);
  // The opponent's HP in the form of one's own is no HP.
  const f = picture(1280, 720); game(f, box); for (const [, b, isHp] of P.plates) if (isHp) write(f, b, HP);
  assert.equal((await reads(rec, P, f, box)).hp, 2);
});

test('a video on Automatic is the screen that reads two of its pictures, or none', async () => {
  const two = [profile('broadcast-en'), profile('player-zh')];
  const pictures = async function* (list) { yield* list; };
  const read = (P, frame) => reads(rec, P, frame, [0, 0, frame.width, frame.height]);
  const shows = (P) => { const f = picture(1280, 720); game(f, [0, 0, 1280, 720], P); return f; };
  const menu = shows(null);
  assert.equal((await profileByReading(two, pictures([menu, shows(two[1]), menu, shows(two[1])]), read)).name, 'player-zh');
  assert.equal((await profileByReading(two, pictures([shows(two[0]), shows(two[0])]), read)).name, 'broadcast-en');
  assert.equal(await profileByReading(two, pictures([menu, shows(two[1]), menu]), read), null);
});

// ---------- the app's side ----------
test('the app looks at one picture at a time, and a newer one takes the place of one that waits', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-locate-'));
  // A stand-in for the finder's process: answers after 200 ms with the picture's own text as the screen.
  writeFileSync(join(dir, 'worker.mjs'), `process.on('message', (m) => setTimeout(() => process.send(Buffer.from(m.jpeg).toString() === 'bad' ? { id: m.id, error: 'not a JPEG picture' } : { id: m.id, found: { area: m.also[0] ?? null, profile: Buffer.from(m.jpeg).toString() }, guess: null }), 200));`);
  const locator = createLocator({ worker: join(dir, 'worker.mjs') });
  try {
    const area = { x: 0, y: 0.1, w: 1, h: 0.9 };
    const [a, b, c] = await Promise.all([locator.locate(Buffer.from('one'), { also: [area] }), locator.locate(Buffer.from('two')), locator.locate(Buffer.from('three'))]);
    assert.deepEqual(a, { id: 1, found: { area, profile: 'one' }, guess: null });
    assert.deepEqual(b, { skipped: true });
    assert.equal(c.found.profile, 'three');
    await assert.rejects(locator.locate(Buffer.from('bad')), /could not be looked at: not a JPEG picture/);
    // Closed while one picture is looked at and one waits: both get an answer, and nobody hangs.
    const open = [locator.locate(Buffer.from('four')), locator.locate(Buffer.from('five'))];
    await new Promise((r) => setTimeout(r, 50));
    locator.close();
    assert.deepEqual(await Promise.all(open), [{ skipped: true }, { skipped: true }]);
  } finally { locator.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('the page asks where the game is with the box and screen in use; what is no picture is refused', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-locate-')), asked = [];
  const answer = { found: { area: { x: 0, y: 0.1, w: 1, h: 0.9 }, profile: 'player-zh' }, guess: null };
  const server = createApp({ sessionsDir: dir, locator: { locate: async (jpeg, opts) => { asked.push([jpeg.length, opts]); return answer; }, close() {} } });
  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    const res = await fetch(`${base}/api/locate?also=0,0.05,1,0.9&first=ipad-zh`, { method: 'POST', body: jpeg });
    assert.deepEqual(await res.json(), answer);
    assert.deepEqual(asked, [[7, { also: [{ x: 0, y: 0.05, w: 1, h: 0.9 }], first: 'ipad-zh' }]]);
    await fetch(`${base}/api/locate?also=0,0,2,1`, { method: 'POST', body: jpeg }); // no area inside the picture
    assert.deepEqual(asked[1][1], { also: [], first: null });
    assert.equal((await fetch(`${base}/api/locate`, { method: 'POST', body: 'text' })).status, 400);
    assert.equal((await fetch(`${base}/api/locate?first=nope`, { method: 'POST', body: jpeg })).status, 400);
    assert.equal((await fetch(`${base}/api/locate`, { method: 'POST', body: jpeg, headers: { origin: 'https://example.com' } })).status, 403);
  } finally { await server.stopJobs(); server.closeAllConnections(); await new Promise((res) => server.close(res)); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('a video in a page is the guess also when the picture itself has a game\'s shape; a thin dark bar is left out by reading', async () => {
  // A whole 16:9 screen with a page: the game with a line on every side, two thirds of the width.
  const f = picture(1920, 1080, 250), box = [100, 150, 1280, 720];
  game(f, box);
  const { found, guess } = await locate({ rec, profiles, frame: f });
  assert.equal(found, null);
  assert.ok(off(guess.box, box) < 0.005, `${guess.box}`);
  // A dark game under a bar as dark as it: no line between them, so only reading tells where the game starts.
  const P = profile('player-zh'), g = picture(1280, 790), under = [0, 70, 1280, 720];
  game(g, under, P);
  paint(g, [0, 0, 1280, 110], [20, 20, 20]);
  const read = await locate({ rec, profiles, frame: g });
  assert.equal(read.found?.profile, 'player-zh');
  assert.ok(off(read.found.box, under) < 0.005, `${read.found.box}`);
});

// ---------- the game inside a video ----------
// 2026-12-26: a streamer's video shows the game smaller, with a layout around it. The lines give the video's own
// rectangle, and the game's inside it, which by its lines could as well be a panel: reading tells.
// A page with a video at `video`, a layout's colour in it and the game at `box`.
function streamerPage(box, P = null) {
  const f = picture(1600, 1000, 245), video = [40, 60, 1440, 810];
  paint(f, video, [30, 40, 90]);
  game(f, box, P);
  return { f, video };
}
test('a game shown smaller inside a video is found by reading; unread, the guess stays the video', async () => {
  for (const name of ['player-zh', 'broadcast-en']) {
    for (const box of [[40, 60, 1152, 648], [300, 190, 1120, 630], [328, 222, 1152, 648]]) {
      const { f, video } = streamerPage(box, profile(name));
      const { found, guess } = await locate({ rec, profiles, frame: f, also: [video], first: 'ipad-zh' });
      assert.equal(found?.profile, name, `${name} at ${box}`);
      assert.ok(off(found.box, box) < 0.005, `${name}: ${found.box} for ${box}`);
      assert.ok(off(guess.box, video) < 0.005, `the guess ${guess.box}`);
    }
  }
  const { f, video } = streamerPage([300, 190, 1120, 630]);
  const { found, guess } = await locate({ rec, profiles, frame: f });
  assert.equal(found, null);
  assert.ok(off(guess.box, video) < 0.005);
});

test('your own team menu inside a video tells the game\'s box there, and is the Switch\'s when lines end it above and below', async () => {
  const box = [300, 190, 1120, 630], { f } = streamerPage(box), k = box[2] / 1280;
  paint(f, box, [236, 232, 214]);
  const menu = ([x, y, w, h], colour) => paint(f, [box[0] + x * k, box[1] + y * k, w * k, h * k], colour);
  menu([403, 134, 247, 29], [184, 233, 15]); menu([650, 134, 225, 29], [150, 161, 225]);
  for (const y of TEAM_SCREEN.rows) for (const x of TEAM_SCREEN.cols) menu([x, y, 497, 126], [131, 119, 188]);
  // The iPad's box around the same menu is offered too: its screen would go on above and below the menu.
  const P = profile('ipad-zh'), s = box[2] / P.teamScreen[2], tall = [box[0], Math.round(box[1] - P.teamScreen[1] * s), box[2], Math.round(P.refH * s)];
  for (const also of [[], [tall]]) {
    const { found } = await locate({ rec, profiles, frame: f, also, first: 'ipad-zh' });
    assert.deepEqual([found?.profile, found?.menu], ['player-zh', true]);
    assert.ok(off(found.box, box) < 0.005, `${found.box} for ${box}`);
  }
});

test('a look gives the sides of the likeliest rectangles, for a box set by hand to be held to', async () => {
  const box = [300, 190, 1120, 630], { f, video } = streamerPage(box);
  const { lines } = await locate({ rec, profiles, frame: f });
  const has = (list, v) => list.some((l) => Math.abs(l - v) < 0.003);
  for (const [x, y, w, h] of [video, box]) {
    assert.ok(has(lines.x, x / f.width) && has(lines.x, (x + w) / f.width), `upright lines ${lines.x}`);
    assert.ok(has(lines.y, y / f.height) && has(lines.y, (y + h) / f.height), `level lines ${lines.y}`);
  }
});
