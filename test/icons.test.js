// The icon matcher (reader/icons.mjs): which Pokémon a small on-screen picture shows, by comparing it with a
// library of sprites. No game art is used here: the sprites are generated shapes, drawn into generated frames.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crc32, deflateSync } from 'node:zlib';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildLibrary, decodePNG, fetchIcons, iconsComplete, LAYOUTS, loadLibrary, matchIcon, readIcons, slotBoxes, spriteId, spritesOf } from '../reader/icons.mjs';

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

// Two sprites with the same outline, each a mosaic of fine pixels: every 2×2 block (one coarse pixel) holds two red
// and two blue in an order of its own. Averaged to the coarse size they are the same picture, so only the fine pass
// can tell them apart.
function mosaic(seed) {
  const r = rng(seed), size = 144, data = new Uint8Array(size * size * 4), order = new Map(); // 4 source pixels per fine pixel
  const red = (fx, fy) => {
    const block = `${fx >> 1},${fy >> 1}`;
    if (!order.has(block)) order.set(block, [[1, 1, 0, 0], [1, 0, 1, 0], [1, 0, 0, 1], [0, 1, 1, 0], [0, 1, 0, 1], [0, 0, 1, 1]][Math.floor(r() * 6)]);
    return order.get(block)[(fy & 1) * 2 + (fx & 1)];
  };
  for (let y = 24; y < 120; y++) for (let x = 24; x < 120; x++) {
    data.set(red(Math.floor(x * 36 / size), Math.floor(y * 36 / size)) ? [230, 60, 40, 255] : [40, 90, 230, 255], (y * size + x) * 4);
  }
  return { width: size, height: size, data };
}

// The same sprite with every colour moved by `by`.
const tinted = (s, by) => ({ ...s, data: s.data.map((v, i) => (i % 4 === 3 ? v : Math.max(0, Math.min(255, v + by)))) });

test('layout places are the measured 720-line positions, scaled by the frame height', () => {
  const at720 = slotBoxes(LAYOUTS['player-16x9'], 1280, 720), at1080 = slotBoxes(LAYOUTS['player-16x9'], 1920, 1080);
  assert.deepEqual([at720.opp_left, at720.you_right, at720.preview_own_1, at720.preview_opp_6], [[728, 30, 72], [296, 618, 72], [331, 97, 72], [1079, 517, 72]]);
  assert.deepEqual([at1080.opp_left, at1080.you_right, at1080.preview_opp_6], [[1092, 45, 108], [444, 927, 108], [1619, 776, 108]]);
});

test('an icon in the frame corner, partly past the edge, is still read with confidence', () => {
  const f = frame(1280, 720, 9);
  const s = sprite(100 + 2);
  // The canvas starts 10 pixels left of the frame: only what is on screen gets drawn.
  for (let y = 0; y < 72; y++) for (let x = 10; x < 72; x++) {
    const sp = (Math.floor(y * 120 / 72) * 120 + Math.floor(x * 120 / 72)) * 4;
    if (s.data[sp + 3] >= 128) f.data.set(s.data.subarray(sp, sp + 3), (y * 1280 + x - 10) * 3);
  }
  const m = matchIcon(library, f, [0, 0, 72]);
  assert.deepEqual([m.species, m.confident], ['Mon2', true]);
});

test('with nothing to compare against, a poor fit alone is not a match', () => {
  const alone = buildLibrary([{ species: 'Solo', shiny: false, ...sprite(500) }]);
  assert.equal(matchIcon(alone, frame(1280, 720, 5), [728, 30, 72]).confident, false);
  const f = frame(1280, 720, 5);
  draw(f, sprite(500), 728, 30, 72);
  assert.equal(matchIcon(alone, f, [728, 30, 72]).confident, true);
});

test('two species whose sprites differ only a little are not told apart', () => {
  const close = buildLibrary([{ species: 'A', shiny: false, ...sprite(600) }, { species: 'B', shiny: false, ...tinted(sprite(600), 3) }, ...SPECIES.slice(0, 6).map((species, i) => ({ species, shiny: false, ...sprite(100 + i) }))]);
  const f = frame(1280, 720, 11);
  draw(f, sprite(600), 728, 30, 72);
  const m = matchIcon(close, f, [728, 30, 72]);
  assert.ok(['A', 'B'].includes(m.species));
  assert.ok(m.score < 15 && m.margin < 6, `score ${m.score}, margin ${m.margin}`);
  assert.equal(m.confident, false);
});

test('species that share one picture are read as "one of these"', () => {
  const twins = buildLibrary([{ species: 'Curly', shiny: false, ...sprite(700) }, { species: 'Droopy', shiny: false, ...sprite(700) }, ...SPECIES.slice(0, 6).map((species, i) => ({ species, shiny: false, ...sprite(100 + i) }))]);
  const f = frame(1280, 720, 12);
  draw(f, sprite(700), 296, 618, 72);
  const m = matchIcon(twins, f, [296, 618, 72]);
  assert.deepEqual([[m.species, ...m.alike].sort(), m.confident], [['Curly', 'Droopy'], true]);
  // Each names the other, and nothing else is grouped: not a different shape of the same size and colour, not
  // the other colouring of another species.
  assert.deepEqual(twins.filter((e) => e.alike.length).map((e) => [e.species, e.alike]), [['Curly', ['Droopy']], ['Droopy', ['Curly']]]);
  const disc = (cx) => { const d = new Uint8Array(120 * 120 * 4); for (let y = 0; y < 120; y++) for (let x = 0; x < 120; x++) if ((x - cx) ** 2 + (y - 60) ** 2 < 900) d.set([200, 80, 40, 255], (y * 120 + x) * 4); return { width: 120, height: 120, data: d }; };
  const apart = buildLibrary([{ species: 'Left', shiny: false, ...disc(40) }, { species: 'Right', shiny: false, ...disc(80) }, { species: 'Odd', shiny: true, ...disc(40) }]);
  assert.deepEqual(apart.map((e) => e.alike), [[], [], []]);
});

test('normal or shiny is left open when the library has only one of the two', () => {
  const f = frame(1280, 720, 12);
  draw(f, sprite(100 + 3), 296, 618, 72);
  const lone = buildLibrary(SPECIES.slice(0, 8).map((species, i) => ({ species, shiny: false, ...sprite(100 + i) })));
  const m = matchIcon(lone, f, [296, 618, 72]);
  assert.deepEqual([m.species, m.confident, m.shiny], ['Mon3', true, null]);
});

test('a washed-out icon is too far from its sprite to count, even with nothing else near', () => {
  const alone = buildLibrary([{ species: 'Solo', shiny: false, ...sprite(500) }, { species: 'Solo', shiny: true, ...sprite(500, 1) }]);
  const f = frame(1280, 720, 5);
  draw(f, sprite(500), 728, 30, 72);
  for (let i = 0; i < f.data.length; i++) f.data[i] = f.data[i] * 0.82 + 46; // a plate fading in
  const m = matchIcon(alone, f, [728, 30, 72]);
  assert.ok(m.score > 26 && m.score < 40, `score ${m.score}`);
  assert.equal(m.confident, false);
});

test('a frame size that does not divide evenly (854×480) is sampled by pixel share', () => {
  const boxes = slotBoxes(LAYOUTS['player-16x9'], 854, 480);
  const f = frame(854, 480, 15);
  draw(f, sprite(100 + 17), boxes.opp_left[0], boxes.opp_left[1], boxes.opp_left[2]);
  const m = matchIcon(library, f, boxes.opp_left);
  assert.deepEqual([m.species, m.confident], ['Mon17', true]);
  assert.ok(m.score < 9, `score ${m.score}`);
});

test('two near-equal sprites of one species do not make it uncertain, but the colouring is left open', () => {
  const forms = buildLibrary([{ species: 'Twice', shiny: false, ...sprite(800) }, { species: 'Twice', shiny: true, ...tinted(sprite(800), 2) }, ...SPECIES.slice(0, 6).map((species, i) => ({ species, shiny: false, ...sprite(100 + i) }))]);
  const f = frame(1280, 720, 13);
  draw(f, sprite(800), 296, 618, 72);
  const m = matchIcon(forms, f, [296, 618, 72]);
  assert.deepEqual([m.species, m.confident, m.shiny], ['Twice', true, null]);
});

test('sprites that look the same at the coarse size are settled by the fine pass', () => {
  const lib = buildLibrary([{ species: 'MosaicA', shiny: false, ...mosaic(1) }, { species: 'MosaicB', shiny: false, ...mosaic(2) }, ...SPECIES.slice(0, 6).map((species, i) => ({ species, shiny: false, ...sprite(100 + i) }))]);
  for (const [seed, want] of [[1, 'MosaicA'], [2, 'MosaicB']]) {
    const f = frame(1280, 720, 14);
    draw(f, mosaic(seed), 720, 22, 72); // 8 pixels off the expected place: a whole number of coarse pixels
    const m = matchIcon(lib, f, [728, 30, 72]);
    assert.deepEqual([m.species, m.confident], [want, true], JSON.stringify(m));
  }
});

test('sprite file names follow the Showdown form of the catalog name', () => {
  assert.deepEqual(['Pikachu', 'Raichu-Alola', 'Charizard-Mega-X', 'Mr. Rime', "Farfetch'd", 'Tapu Koko'].map(spriteId),
    ['pikachu', 'raichu-alola', 'charizard-mega-x', 'mr-rime', 'farfetchd', 'tapu-koko']);
  assert.deepEqual(['Basculegion-F', 'Indeedee-F'].map(spriteId), ['basculegion-female', 'indeedee-female']);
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
  // A header that promises more pixels than the data holds.
  assert.throws(() => decodePNG(png(120, 2, s.data.subarray(0, 120 * 2 * 4), () => 0).fill(0, 16, 24).fill(120, 19, 20).fill(120, 23, 24)), /cut short|not a PNG/);
  assert.throws(() => decodePNG(png(4, 1, s.data.subarray(0, 16), () => 7)), /unknown row filter/);
});

// M-20261221-02: a sprite file damaged on disk (a download cut off, a full disk).
test('a damaged sprite in the cache is named when loading and replaced by the next download', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-icons-'));
  const good = png(120, 120, sprite(900).data, () => 0);
  const realFetch = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url) => { asked.push(String(url)); return { ok: true, status: 200, url, arrayBuffer: async () => good.buffer.slice(good.byteOffset, good.byteOffset + good.length) }; };
  try {
    mkdirSync(join(dir, 'shiny'), { recursive: true });
    writeFileSync(join(dir, 'pikachu.png'), good.subarray(0, 60));
    writeFileSync(join(dir, 'shiny', 'pikachu.png'), good);
    assert.throws(() => loadLibrary({ dir }), (e) => e.message.includes(join(dir, 'pikachu.png')) && /node reader\/icons\.mjs fetch/.test(e.message));
    const res = await fetchIcons(['Pikachu'], { dir, log: () => {} });
    assert.deepEqual([res.got, res.had], [1, 1]);
    assert.equal(asked.length, 1);
    assert.ok(readFileSync(join(dir, 'pikachu.png')).equals(good));
    assert.deepEqual(loadLibrary({ dir, names: ['Pikachu'] }).map((e) => [e.species, e.shiny]), [['Pikachu', false], ['Pikachu', true]]);
  } finally {
    globalThis.fetch = realFetch;
    rmSync(dir, { recursive: true, force: true });
  }
});

// M-20261221-02: the frame is packed RGB, three bytes a pixel. Anything else is refused, not misread.
test('a frame that is not packed RGB of the stated size is refused', () => {
  const rgba = { width: 1280, height: 720, data: new Uint8Array(1280 * 720 * 4) };
  assert.throws(() => matchIcon(library, rgba, [728, 30, 72]), /packed RGB.*1280×720/);
  assert.throws(() => matchIcon(library, { width: 1280, height: 720 }, [728, 30, 72]), /packed RGB/);
});

// ---------- the reader's use: which places to look at for a sample, and what goes into its output line ----------
const L = LAYOUTS['player-16x9'];

test('when the plates are read, the reader writes the Pokémon each plate icon shows and leaves empty places out', () => {
  const f = frame(1280, 720, 11);
  draw(f, sprite(100 + 3), 728, 30, 72);
  draw(f, sprite(100 + 21, 1), 296 + 5, 618 - 4, 72);
  draw(f, sprite(100 + 30), 1079, 97, 72); // a team select place: not looked at on a battle sample
  const icons = readIcons(library, L, f, ['opp_left', 'opp_left_hp', 'opp_right', 'you_left', 'you_right', 'field', 'msg']);
  assert.deepEqual(Object.keys(icons).sort(), ['opp_left', 'you_right']);
  assert.deepEqual([icons.opp_left.species, icons.opp_left.shiny], ['Mon3', false]);
  assert.deepEqual([icons.you_right.species, icons.you_right.shiny], ['Mon21', true]);
  assert.deepEqual(Object.keys(icons.opp_left).sort(), ['margin', 'score', 'shiny', 'species']);
  assert.ok(icons.opp_left.score <= 26 && icons.opp_left.margin >= 6);
});

test('when the team select list is read, the opponent\'s six places are looked at; the own six and the plates are not', () => {
  const f = frame(1280, 720, 12);
  draw(f, sprite(100 + 14), 331, 97 + 84 * 2, 72);
  draw(f, sprite(100 + 9), 1079, 97 + 84 * 5, 72);
  draw(f, sprite(100 + 3), 728, 30, 72);
  const icons = readIcons(library, L, f, ['preview_own']);
  assert.equal(icons.preview_opp_6?.species, 'Mon9');
  assert.ok(Object.keys(icons).every((k) => k.startsWith('preview_opp_')), Object.keys(icons).join());
});

test('a sample whose read has no plates and no team select looks at no icon', () => {
  const f = frame(1280, 720, 13);
  draw(f, sprite(100 + 3), 728, 30, 72);
  assert.deepEqual(readIcons(library, L, f, ['msg', 'ability']), {});
  assert.deepEqual(readIcons(library, L, f, []), {});
});

test('in a live capture the places follow the game picture inside the frame', () => {
  // The game picture is 1280×720 inside a 1400×800 capture, at (60, 40).
  const f = { ...frame(1400, 800, 14), cx: 60, cy: 40, cw: 1280, ch: 720 };
  draw(f, sprite(100 + 12), 60 + 46, 40 + 618, 72);
  assert.deepEqual(Object.entries(readIcons(library, L, f, ['you_left'])).map(([k, v]) => [k, v.species]), [['you_left', 'Mon12']]);
});

test('an icon that could be several Pokémon is written with the others it could be', () => {
  const twins = buildLibrary([
    ...SPECIES.slice(0, 6).map((species, i) => ({ species, shiny: false, ...sprite(100 + i) })),
    { species: 'Twin', shiny: false, ...sprite(100 + 2) },
  ]);
  const f = frame(1280, 720, 15);
  draw(f, sprite(100 + 2), 978, 30, 72);
  const { opp_right: m } = readIcons(twins, L, f, ['opp_right']);
  assert.deepEqual([m.species, ...m.alike].sort(), ['Mon2', 'Twin']);
});

test('on a picture that is not exactly 16:9 the icon places keep to the plate text: x by width, y by height', () => {
  // A capture stretched to 1400×720: text boxes scale x by 1400/1280 (reader/gates.mjs rect), and so do the icons.
  const boxes = slotBoxes(L, 1400, 720);
  assert.deepEqual(boxes.opp_right, [Math.round(978 * 1400 / 1280), 30, 72]);
  assert.deepEqual(slotBoxes(L, 1280, 720).opp_right, [978, 30, 72]);
});

test('a sprite folder counts as whole only after a download ran to its end', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-icons-'));
  const realFetch = globalThis.fetch;
  try {
    assert.equal(iconsComplete(['Pikachu', 'Eevee'], dir), false);
    // The second file fails: the download stops and the folder stays marked unfinished.
    let n = 0;
    globalThis.fetch = async (url) => (n++ ? { ok: false, status: 503, url } : { ok: true, status: 200, url, arrayBuffer: async () => { const b = png(120, 120, sprite(1).data, () => 0); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); } });
    await assert.rejects(fetchIcons(['Pikachu', 'Eevee'], { dir, log: () => {} }));
    // A failure stops the whole download: with forty more names, the workers finish the file they are on and
    // start no other, and nothing is still downloading once the call has failed.
    let asked = 0;
    const ok = async (url) => ({ ok: true, status: 200, url, arrayBuffer: async () => { const b = png(120, 120, sprite(1).data, () => 0); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); } });
    globalThis.fetch = async (url) => (asked++ === 0 ? { ok: false, status: 503, url } : ok(url));
    await assert.rejects(fetchIcons(Array.from({ length: 40 }, (_, k) => `Mon${k}`), { dir, log: () => {} }));
    const atFailure = asked;
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(asked, atFailure, 'no request after the download has failed');
    assert.ok(asked <= 24, `${asked} requests`);
    assert.equal(iconsComplete(['Pikachu', 'Eevee'], dir), false);
    globalThis.fetch = async (url) => ({ ok: true, status: 200, url, arrayBuffer: async () => { const b = png(120, 120, sprite(1).data, () => 0); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); } });
    await fetchIcons(['Pikachu', 'Eevee'], { dir, log: () => {} });
    assert.equal(iconsComplete(['Pikachu', 'Eevee'], dir), true);
    // A folder filled when some sprites had another file name (no naming number in the mark) lacks those.
    const mark = readFileSync(join(dir, '.complete'), 'utf8');
    writeFileSync(join(dir, '.complete'), mark.trim().split(' ').slice(0, 2).join(' '));
    assert.equal(iconsComplete(['Pikachu', 'Eevee'], dir), false);
    writeFileSync(join(dir, '.complete'), mark);
    // A catalog that has grown since needs another download.
    assert.equal(iconsComplete(['Pikachu', 'Eevee', 'Mew'], dir), false);
  } finally {
    globalThis.fetch = realFetch;
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- one Pokémon, several pictures ----------
test('a Pokémon with looks the catalog does not name is matched by any of them, as that Pokémon', async () => {
  // Where the sprite set and the catalog name a picture differently.
  assert.deepEqual(['Maushold', 'Maushold-Four', 'Gourgeist-Super', 'Meowstic-M-Mega'].map(spriteId), ['maushold-three', 'maushold', 'gourgeist-jumbo', 'meowstic-mega']);
  assert.deepEqual(spritesOf(['Pyroar', 'Pikachu']), [['pyroar', 'Pyroar'], ['pyroar-female', 'Pyroar'], ['pikachu', 'Pikachu']]);
  assert.ok(spritesOf(['Florges']).some(([id]) => id === 'florges-blue') && spritesOf(['Vivillon']).length === 18);
  const dir = mkdtempSync(join(tmpdir(), 'pokecal-icons-'));
  const pictures = { 'pyroar': sprite(700), 'pyroar-female': sprite(701), 'shiny/pyroar': sprite(700, 1), 'shiny/pyroar-female': sprite(701, 1), 'pikachu': sprite(702), 'shiny/pikachu': sprite(702, 1) };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const s = pictures[String(url).split('/sprites/')[1].replace(/\.png$/, '')];
    if (!s) return { ok: false, status: 404, url };
    const buf = png(s.width, s.height, s.data, () => 0);
    return { ok: true, status: 200, url, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) };
  };
  try {
    // The download asks for the other looks too.
    assert.equal((await fetchIcons(['Pyroar', 'Pikachu'], { dir, log: () => {} })).got, 6);
    const lib = loadLibrary({ dir, names: ['Pyroar', 'Pikachu'] });
    const f = frame(1280, 720);
    draw(f, pictures['pyroar-female'], 300, 200, 72);
    draw(f, pictures['shiny/pyroar-female'], 600, 200, 72);
    const female = matchIcon(lib, f, [300, 200, 72]), shiny = matchIcon(lib, f, [600, 200, 72]);
    // A look of its own species is not a rival: the match is as sure as any, and shiny goes by the same look's twin.
    assert.deepEqual([female.species, female.shiny, female.confident], ['Pyroar', false, true]);
    assert.deepEqual([shiny.species, shiny.shiny, shiny.confident], ['Pyroar', true, true]);
    // A look with no shiny picture of its own: its colouring is not called by another look's.
    const half = buildLibrary([{ species: 'Pyroar', look: 'pyroar', shiny: false, ...pictures.pyroar }, { species: 'Pyroar', look: 'pyroar', shiny: true, ...pictures['shiny/pyroar'] },
      { species: 'Pyroar', look: 'pyroar-female', shiny: false, ...pictures['pyroar-female'] }, { species: 'Pikachu', shiny: false, ...pictures.pikachu }]);
    assert.deepEqual([matchIcon(half, f, [300, 200, 72]).species, matchIcon(half, f, [300, 200, 72]).shiny], ['Pyroar', null]);
  } finally {
    globalThis.fetch = realFetch;
    rmSync(dir, { recursive: true, force: true });
  }
});
