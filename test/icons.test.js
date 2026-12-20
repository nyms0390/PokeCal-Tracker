// The icon matcher (reader/icons.mjs): which Pokémon a small on-screen picture shows, by comparing it with a
// library of sprites. No game art is used here: the sprites are generated shapes, drawn into generated frames.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crc32, deflateSync } from 'node:zlib';
import { buildLibrary, decodePNG, LAYOUTS, matchIcon, slotBoxes, spriteId } from '../reader/icons.mjs';

// A small seeded generator, so every run draws the same pictures.
function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; };
}

// A 120×120 RGBA sprite: a few overlapping discs. `palette` 1 recolours the same shape (a shiny).
function sprite(seed, palette = 0) {
  const r = rng(seed), size = 120, data = new Uint8Array(size * size * 4);
  const discs = Array.from({ length: 5 }, () => ({ x: 30 + r() * 60, y: 30 + r() * 60, rad: 12 + r() * 22, c: [r() * 255, r() * 255, r() * 255] }));
  for (const d of discs) {
    const c = palette ? [d.c[1], d.c[2], 255 - d.c[0]] : d.c;
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      if ((x - d.x) ** 2 + (y - d.y) ** 2 > d.rad ** 2) continue;
      const p = (y * size + x) * 4;
      data[p] = c[0]; data[p + 1] = c[1]; data[p + 2] = c[2]; data[p + 3] = 255;
    }
  }
  return { width: size, height: size, data };
}

const SPECIES = Array.from({ length: 40 }, (_, i) => `Mon${i}`);
const library = buildLibrary(SPECIES.flatMap((species, i) => [
  { species, shiny: false, ...sprite(100 + i) },
  { species, shiny: true, ...sprite(100 + i, 1) },
]));

// A frame with a two-colour gradient and noise, like a plate over a moving scene.
function frame(width, height, seed = 1) {
  const r = rng(seed), data = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const p = (y * width + x) * 3, n = r() * 30;
    data[p] = 150 + (x / width) * 80 + n; data[p + 1] = 20 + n; data[p + 2] = 90 + (y / height) * 60 + n;
  }
  return { width, height, data };
}

// Draws a sprite scaled to `drawn` pixels with its canvas corner at (x0, y0), with a little noise as video has.
function draw(f, s, x0, y0, drawn, seed = 7) {
  const r = rng(seed);
  for (let y = 0; y < drawn; y++) for (let x = 0; x < drawn; x++) {
    const sp = (Math.floor(y * s.height / drawn) * s.width + Math.floor(x * s.width / drawn)) * 4;
    if (s.data[sp + 3] < 128) continue;
    const p = ((y0 + y) * f.width + x0 + x) * 3;
    for (let k = 0; k < 3; k++) f.data[p + k] = Math.max(0, Math.min(255, s.data[sp + k] + (r() - 0.5) * 24));
  }
}

test('an icon drawn off its expected place, on a noisy background, is matched to its species', () => {
  const f = frame(1280, 720);
  draw(f, sprite(100 + 17), 728 + 9, 30 - 7, 72);
  const m = matchIcon(library, f, [728, 30, 72]);
  assert.equal(m.species, 'Mon17');
  assert.equal(m.shiny, false);
  assert.equal(m.confident, true);
});

test('the shiny of the same shape is told apart by its colours', () => {
  const f = frame(1280, 720, 3);
  draw(f, sprite(100 + 5, 1), 296, 618, 72);
  const m = matchIcon(library, f, [296, 618, 72]);
  assert.deepEqual([m.species, m.shiny, m.confident], ['Mon5', true, true]);
});

test('a place with no icon, or one mostly covered, gives no confident match', () => {
  const empty = frame(1280, 720, 5);
  assert.equal(matchIcon(library, empty, [728, 30, 72]).confident, false);
  const covered = frame(1280, 720, 6);
  draw(covered, sprite(100 + 9), 728, 30, 72);
  // A caption bar over the lower two thirds of the icon.
  for (let y = 54; y < 110; y++) for (let x = 700; x < 830; x++) covered.data.fill(245, (y * 1280 + x) * 3, (y * 1280 + x) * 3 + 3);
  assert.equal(matchIcon(library, covered, [728, 30, 72]).confident, false);
});

test('the layout scales with the frame: the same screen at 1920×1080 matches too', () => {
  const boxes = slotBoxes(LAYOUTS['player-16x9'], 1920, 1080);
  assert.deepEqual(Object.keys(boxes).filter((k) => !/^preview/.test(k)).sort(), ['opp_left', 'opp_right', 'you_left', 'you_right']);
  assert.equal(Object.keys(boxes).filter((k) => /^preview_own_/.test(k)).length, 6);
  assert.equal(Object.keys(boxes).filter((k) => /^preview_opp_/.test(k)).length, 6);
  const [x, y, drawn] = boxes.you_right;
  assert.equal(drawn, 108);
  const f = frame(1920, 1080, 8);
  draw(f, sprite(100 + 31), x, y, drawn);
  const m = matchIcon(library, f, boxes.you_right);
  assert.deepEqual([m.species, m.confident], ['Mon31', true]);
});

test('an icon at the very edge of the frame is still read', () => {
  const f = frame(1280, 720, 9);
  draw(f, sprite(100 + 2), 0, 648, 72);
  assert.equal(matchIcon(library, f, [0, 648, 72]).species, 'Mon2');
});

test('sprite file names follow the Showdown form of the catalog name', () => {
  assert.deepEqual(['Pikachu', 'Raichu-Alola', 'Charizard-Mega-X', 'Mr. Rime', "Farfetch'd", 'Tapu Koko'].map(spriteId),
    ['pikachu', 'raichu-alola', 'charizard-mega-x', 'mr-rime', 'farfetchd', 'tapu-koko']);
});

// PNG as the sprite files are stored: 8-bit RGBA, each row with one of the five filters.
function png(width, height, rgba, filterOf) {
  const bpp = 4, stride = width * bpp, raw = Buffer.alloc((stride + 1) * height);
  const at = (x, y) => (x < 0 || y < 0 ? 0 : rgba[y * stride + x]);
  const paeth = (a, b, c) => { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };
  for (let y = 0; y < height; y++) {
    const ft = filterOf(y);
    raw[y * (stride + 1)] = ft;
    for (let x = 0; x < stride; x++) {
      const a = at(x - bpp, y), b = at(x, y - 1), c = x < bpp ? 0 : at(x - bpp, y - 1);
      const pred = [0, a, b, (a + b) >> 1, paeth(a, b, c)][ft];
      raw[y * (stride + 1) + 1 + x] = (rgba[y * stride + x] - pred) & 255;
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  const z = deflateSync(raw);
  // The image data may come in several IDAT chunks.
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', z.subarray(0, 40)), chunk('IDAT', z.subarray(40)), chunk('IEND', Buffer.alloc(0))]);
}

test('a sprite PNG decodes to the same pixels, whatever row filters it was saved with', () => {
  const s = sprite(321);
  for (const filterOf of [() => 0, (y) => y % 5]) {
    const got = decodePNG(png(s.width, s.height, s.data, filterOf));
    assert.deepEqual([got.width, got.height], [120, 120]);
    assert.ok(Buffer.from(got.data).equals(Buffer.from(s.data)));
  }
  assert.throws(() => decodePNG(Buffer.from('not a png at all')), /not a PNG/);
});
