// Where the overlay floats in the desktop app (desktop/game-window.mjs): which window is the shared one, where the game
// stands on it, and that this system's own program lists its windows. The floating window itself needs Electron.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { idOf, isScreen, placeOver, watchWindows, windowOf } from '../desktop/game-window.mjs';

const win = (id, x, y, width, height) => ({ id, x, y, width, height });
const WHOLE = { x: 0, y: 0, w: 1, h: 1 };

test('the shared window goes by the id its share names; a screen has none', () => {
  assert.equal(idOf('window:6291459:0'), 6291459);
  assert.equal(idOf('screen:1:0'), null);
  assert.equal(idOf(null), null);
  assert.equal(idOf('window:-4:-1'), null, 'a pick in the macOS list'); // what Electron names every one of those
});

test('a share that names no window is told by the shape of its picture', () => {
  const windows = [win(1, 0, 0, 1280, 900), win(2, 50, 50, 590, 424), win(3, 10, 10, 1180, 848)];
  // At the screen's scale of 2, the picture is an exact copy of window 3, though window 2 of the same shape is in front.
  assert.equal(windowOf(windows, { width: 2360, height: 1696 }, 2).id, 3);
  // No window of its size: the frontmost of its shape.
  assert.equal(windowOf(windows, { width: 800, height: 575 }, 2).id, 2);
  assert.equal(windowOf(windows, { width: 1920, height: 1080 }, 2), null);
});

test('a picture as large as a whole screen is taken for one', () => {
  const displays = [{ size: { width: 1512, height: 982 }, scaleFactor: 2 }, { size: { width: 1920, height: 1080 }, scaleFactor: 1 }];
  assert.equal(isScreen({ width: 3024, height: 1964 }, displays), true);
  assert.equal(isScreen({ width: 1920, height: 1080 }, displays), true);
  assert.equal(isScreen({ width: 1280, height: 720 }, displays), false, 'a smaller window of the same shape');
});

test('the overlay stands on the game\'s box in the window, wherever the window is', () => {
  const area = { x: 0, y: 0.1, w: 0.5, h: 0.9 };
  assert.deepEqual(placeOver([win(3, 100, 200, 1000, 500)], 3, area, 9), { x: 100, y: 250, width: 500, height: 450 });
  assert.deepEqual(placeOver([win(3, -1500, 20, 1000, 500)], 3, area, 9), { x: -1500, y: 70, width: 500, height: 450 });
});

test('the overlay goes away with the window, and when other windows cover the game', () => {
  const game = win(3, 0, 0, 1000, 600);
  assert.equal(placeOver([win(1, 0, 0, 900, 600)], 3, WHOLE, 9), null, 'closed or minimized');
  assert.equal(placeOver([win(1, 0, 0, 900, 600), game], 3, WHOLE, 9), null, 'covered');
  assert.ok(placeOver([win(1, 900, 0, 900, 600), game], 3, WHOLE, 9), 'a corner covered');
  assert.ok(placeOver([game, win(1, 0, 0, 900, 600)], 3, WHOLE, 9), 'the other window is behind');
  assert.ok(placeOver([win(9, 0, 0, 1000, 600), game], 3, WHOLE, 9), 'the overlay itself does not cover it');
});

// Nothing is open on a test machine, perhaps: that a list comes, and comes again, is what counts.
test('this system lists its windows again and again, until it is told to end', async () => {
  const lists = [];
  await new Promise((res, rej) => {
    const late = setTimeout(() => { end(); rej(new Error('no list came')); }, 60_000);
    const end = watchWindows((windows) => { lists.push(windows); if (lists.length === 2) { clearTimeout(late); end(); res(); } }, () => { clearTimeout(late); rej(new Error('the program ended by itself')); });
  });
  for (const w of lists.flat()) for (const k of ['id', 'x', 'y', 'width', 'height']) assert.equal(typeof w[k], 'number', k);
});
