// What the overlay on the Battle page goes by (ui/overlay-model.mjs): which menu the game's picture shows, and how the
// numbers are put.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SCREENS, hardest, hitView, itemsShown, menuOf, speedText } from '../ui/overlay-model.mjs';

const VIOLET = [88, 52, 240], GREEN = [200, 250, 50], BAR = [90, 225, 60];
// A dark picture with rectangles of one colour on it, each [x, y, w, h] in fractions.
function picture(width, height, painted) {
  const data = new Uint8ClampedArray(width * height * 4).fill(20);
  for (const [[x, y, w, h], colour] of painted) for (let py = Math.floor(y * height); py < (y + h) * height; py++) for (let px = Math.floor(x * width); px < (x + w) * width; px++) data.set(colour, (py * width + px) * 4);
  return { data, width, height };
}
const sizes = { 'ipad-zh': [960, 667], 'player-zh': [960, 540] };
for (const [name, screen] of Object.entries(SCREENS)) {
  const see = (...painted) => menuOf(picture(...sizes[name], painted), screen);
  const { plates, moves } = screen, list = (picked) => moves.map((place, i) => [place, i === picked ? GREEN : VIOLET]);

  test(`${name}: the lit plate says who chooses, and the buttons that the move list is open`, () => {
    assert.deepEqual(see([plates.left, GREEN], ...list(0)), { chooser: 'left', rows: 4 });
    assert.deepEqual(see([plates.right, GREEN], ...list(2)), { chooser: 'right', rows: 4 });
    assert.deepEqual(see([plates.right, GREEN], ...list(0).slice(0, 2)), { chooser: 'right', rows: 2 });
  });

  test(`${name}: on the first menu, whose round buttons are violet too, no move list is open`, () => {
    assert.deepEqual(see([plates.left, GREEN], [moves[1], VIOLET]), { chooser: 'left', rows: 0 });
  });

  test(`${name}: with no plate lit there is nothing to help with, whatever else is on the picture`, () => {
    assert.equal(see(), null);
    assert.equal(see(...list(0)), null);
    assert.equal(see([plates.left, BAR], ...list(0)), null, 'the green of an HP bar is not the light');
  });
}

test('a hit is told as its range, the chance of a knock-out and what stays of the HP', () => {
  assert.deepEqual(hitView({ low: 35.4, high: 53.2, ko: 0, left: 100 }), { text: '35–53', ko: '', bar: { stays: 100 - 53.2, may: 100 - 35.4, had: 100, tone: '' } });
  assert.deepEqual(hitView({ low: 38, high: 45, ko: 0.29, left: 44 }), { text: '38–45', ko: '29', bar: { stays: 0, may: 6, had: 44, tone: 'warn' } });
  assert.deepEqual(hitView({ low: 118, high: 251, ko: 1, left: 100 }), { text: '118–251', ko: 'sure', bar: { stays: 0, may: 0, had: 100, tone: 'dead' } });
  assert.deepEqual(hitView({ low: 0, high: 0, ko: 0, left: 60 }), { text: '0', ko: '', bar: null });
  assert.equal(hitView({ low: 40, high: 50, ko: 0, left: null, unsure: true }).bar, null, 'HP nobody read');
  assert.deepEqual([0.999, 0.002].map((ko) => hitView({ low: 40, high: 50, ko, left: 45 }).ko), ['99', '<1'], 'neither sure nor nothing');
  assert.equal(hitView({ low: 10, high: 10.2, ko: 0, left: 45, unsure: true }).text, '~10');
});

test('one item is shown when it is all but sure, two while it is open', () => {
  const items = (...shares) => shares.map((share, i) => ({ name: `item ${i}`, share }));
  assert.deepEqual([items(0.52, 0.42, 0.03), items(0.89, 0.09), items(0.33), items(0.5, 0.1), []].map((list) => itemsShown(list).length), [2, 1, 1, 1, 0]);
});

test('the hardest move on each target is marked, and Speed that is known is one number', () => {
  const h = (low, high) => ({ low, high });
  assert.deepEqual(hardest([{ hits: [h(16, 25), h(18, 21)] }, { hits: [h(35, 53), h(38, 45)] }, { status: true }, { hits: [h(58, 87), null] }]), { 0: 3, 1: 1 });
  assert.deepEqual(hardest([{ hits: [h(0, 0)] }]), {});
  assert.deepEqual([speedText({ low: 108, high: 108 }), speedText({ low: 111, high: 113 })], ['108', '111–113']);
});
