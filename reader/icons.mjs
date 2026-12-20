// Which Pokémon a small on-screen picture shows. The game draws the same icon for a Pokémon on its HP plate and on
// the team select screen, whatever its nickname, so the picture identifies what the text cannot. An icon is found
// by comparing the frame with every sprite of a library at the place and size the screen draws it.
//
// The sprites are the game's own icons, normal and shiny, 120×120 PNGs named by Showdown name. They are downloaded
// on request into a cache folder and never kept in git:
//   node reader/icons.mjs fetch        (POKECAL_ICONS=<dir> overrides the folder)
// Source: a public collection (its README: "sourced from Bulbapedia"), read at one fixed commit.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { modelsDir } from './models.mjs';

export const SOURCE = { repo: 'KevinToodlepoot/pokemon-champions-sprites', commit: 'fcec89878b963d58f6d0185df4a6847c09e55bde' };
const RAW = `https://raw.githubusercontent.com/${SOURCE.repo}/${SOURCE.commit}/sprites`;

// "Mr. Rime" -> "mr-rime": lowercase, spaces and underscores to hyphens, punctuation dropped.
export const spriteId = (name) => name.toLowerCase().replace(/[ _]/g, '-').replace(/[^a-z0-9-]/g, '');

export function iconsDir() {
  return process.env.POKECAL_ICONS ?? join(dirname(modelsDir()), 'icons');
}

// ---------- PNG ----------
// 8-bit RGB or RGBA, not interlaced: what the sprite files and ffmpeg's frame grabs are. -> { width, height, data (RGBA) }
export function decodePNG(buf) {
  if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(4) !== 0x0d0a1a0a) throw new Error('not a PNG file');
  let width = 0, height = 0, channels = 0;
  const idat = [];
  for (let p = 8; p + 8 <= buf.length;) {
    const len = buf.readUInt32BE(p), type = buf.toString('latin1', p + 4, p + 8), body = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0); height = body.readUInt32BE(4);
      channels = { 2: 3, 6: 4 }[body[9]];
      if (body[8] !== 8 || !channels || body[12] !== 0) throw new Error(`PNG kind not read here (depth ${body[8]}, colour type ${body[9]}, interlace ${body[12]})`);
    } else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    p += 12 + len;
  }
  if (!width || !idat.length) throw new Error('not a PNG file');
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels, rows = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const ft = raw[y * (stride + 1)], src = y * (stride + 1) + 1, dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? rows[dst + x - channels] : 0, b = y ? rows[dst + x - stride] : 0, c = x >= channels && y ? rows[dst + x - stride - channels] : 0;
      let pred = 0;
      if (ft === 1) pred = a;
      else if (ft === 2) pred = b;
      else if (ft === 3) pred = (a + b) >> 1;
      else if (ft === 4) { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      rows[dst + x] = (raw[src + x] + pred) & 255;
    }
  }
  if (channels === 4) return { width, height, data: rows };
  const data = new Uint8Array(width * height * 4).fill(255);
  for (let i = 0; i < width * height; i++) data.set(rows.subarray(i * 3, i * 3 + 3), i * 4);
  return { width, height, data };
}

// ---------- library ----------
// Icons are compared at two sizes: a quick pass over every sprite at COARSE pixels, then the best few at FINE.
const FINE = 36, COARSE = 18, KEEP = 12;
// How far the icon may sit from its expected place, as a share of its drawn size (the selected plate and the
// selected team row are drawn shifted).
const SEARCH = 16 / 72;
// Mean colour difference per channel (0–255) over a sprite's opaque pixels. Measured on ten 1280×720 screenshots
// of a commentary video (2026-12-21, 56 icon places): 51 matches inside these limits, all right, scoring 9–24 and
// 17 or more ahead of the next species. Outside them: three plates that were fading in (the right sprite at 27–29
// on two, 40 on one) and two plates under a caption. A match counts when it is this close and this far ahead.
const MAX_SCORE = 26, MIN_MARGIN = 6;

// Area average of an RGBA picture down to size×size: opaque pixels' colours and where they are.
function shrink(s, size) {
  const idx = [], rgb = [];
  const fx = s.width / size, fy = s.height / size;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let r = 0, g = 0, b = 0, a = 0, n = 0;
    for (let v = Math.floor(y * fy); v < Math.max(Math.floor(y * fy) + 1, Math.floor((y + 1) * fy)); v++) {
      for (let u = Math.floor(x * fx); u < Math.max(Math.floor(x * fx) + 1, Math.floor((x + 1) * fx)); u++) {
        const p = (v * s.width + u) * 4, w = s.data[p + 3];
        r += s.data[p] * w; g += s.data[p + 1] * w; b += s.data[p + 2] * w; a += w; n++;
      }
    }
    if (a / n > 200) { idx.push(y * size + x); rgb.push(r / a, g / a, b / a); }
  }
  return { idx: Uint16Array.from(idx), rgb: Uint8Array.from(rgb.map(Math.round)) };
}

// sprites: [{ species, shiny, width, height, data (RGBA) }]
export function buildLibrary(sprites) {
  return sprites.map((s) => ({ species: s.species, shiny: Boolean(s.shiny), fine: shrink(s, FINE), coarse: shrink(s, COARSE) }))
    .filter((e) => e.fine.idx.length >= 40);
}

// The library from the downloaded sprites. names: catalog names to look for (default: every file in the folder).
export function loadLibrary({ dir = iconsDir(), names } = {}) {
  if (!existsSync(dir)) throw new Error(`no icons in ${dir}: run "node reader/icons.mjs fetch" first`);
  const want = names ? new Map(names.map((n) => [spriteId(n), n])) : null;
  const sprites = [];
  for (const [sub, shiny] of [['', false], ['shiny', true]]) {
    const folder = join(dir, sub);
    if (!existsSync(folder)) continue;
    for (const file of readdirSync(folder).filter((f) => f.endsWith('.png')).sort()) {
      const id = file.slice(0, -4);
      if (want && !want.has(id)) continue;
      sprites.push({ species: want?.get(id) ?? id, shiny, ...decodePNG(readFileSync(join(folder, file))) });
    }
  }
  if (!sprites.length) throw new Error(`no icons in ${dir}: run "node reader/icons.mjs fetch" first`);
  return buildLibrary(sprites);
}

// ---------- matching ----------
// The frame's square [x0, y0, side] (frame pixels, may reach past the edge) as an out×out RGB picture, area averaged.
function sample(f, x0, y0, side, out) {
  const px = new Float32Array(out * out * 3), step = side / out;
  const clampX = (x) => Math.max(0, Math.min(f.width - 1, x)), clampY = (y) => Math.max(0, Math.min(f.height - 1, y));
  for (let y = 0; y < out; y++) for (let x = 0; x < out; x++) {
    const u0 = Math.floor(x0 + x * step), u1 = Math.max(u0 + 1, Math.floor(x0 + (x + 1) * step));
    const v0 = Math.floor(y0 + y * step), v1 = Math.max(v0 + 1, Math.floor(y0 + (y + 1) * step));
    let r = 0, g = 0, b = 0;
    for (let v = v0; v < v1; v++) for (let u = u0; u < u1; u++) {
      const p = (clampY(v) * f.width + clampX(u)) * 3;
      r += f.data[p]; g += f.data[p + 1]; b += f.data[p + 2];
    }
    const n = (u1 - u0) * (v1 - v0), q = (y * out + x) * 3;
    px[q] = r / n; px[q + 1] = g / n; px[q + 2] = b / n;
  }
  return px;
}

// The sprite's best fit anywhere in the window: lowest mean colour difference over its opaque pixels.
function fit(sprite, size, win, winSize) {
  const { idx, rgb } = sprite, n = idx.length;
  let best = Infinity;
  for (let oy = 0; oy <= winSize - size; oy++) for (let ox = 0; ox <= winSize - size; ox++) {
    let d = 0;
    const limit = best * n * 3;
    for (let i = 0; i < n && d < limit; i++) {
      const at = idx[i], q = ((oy + Math.floor(at / size)) * winSize + ox + (at % size)) * 3, s = i * 3;
      d += Math.abs(win[q] - rgb[s]) + Math.abs(win[q + 1] - rgb[s + 1]) + Math.abs(win[q + 2] - rgb[s + 2]);
    }
    if (d < limit) best = d / (n * 3);
  }
  return best;
}

// f: { data (packed RGB), width, height }. box: [x, y, drawn], the icon's square as the screen draws it.
// -> { species, shiny, score, margin, confident }: the best sprite, how close it is, and how far ahead of the best
// sprite of another species.
export function matchIcon(library, f, [x, y, drawn]) {
  const r = Math.round(drawn * SEARCH), side = drawn + 2 * r;
  const pass = (key, size, entries) => {
    const winSize = Math.round(size * side / drawn);
    const win = sample(f, x - r, y - r, side, winSize);
    return entries.map((e) => ({ e, score: fit(e[key], size, win, winSize) })).sort((a, b) => a.score - b.score);
  };
  const ranked = pass('fine', FINE, pass('coarse', COARSE, library).slice(0, KEEP).map((c) => c.e));
  const top = ranked[0];
  const other = ranked.find((c) => c.e.species !== top.e.species);
  const margin = other ? other.score - top.score : MAX_SCORE;
  return { species: top.e.species, shiny: top.e.shiny, score: +top.score.toFixed(1), margin: +margin.toFixed(1),
    confident: top.score <= MAX_SCORE && margin >= MIN_MARGIN };
}

// ---------- where the icons are ----------
// Positions as shares of the frame height (the screen keeps its shape, so x too), measured on a 1280×720 frame.
// size: the icon's square. plates: the four HP plates. previewOwn/previewOpp: the team select screen's two columns,
// six rows `previewStep` apart.
export const LAYOUTS = {
  // Player view, 16:9 (Switch capture, commentary videos).
  'player-16x9': {
    size: 72 / 720,
    plates: { opp_left: [728, 30], opp_right: [978, 30], you_left: [46, 618], you_right: [296, 618] },
    previewOwn: [331, 97], previewOpp: [1079, 97], previewStep: 84,
    ref: 720,
  },
};

// A layout's boxes for a frame of this size: { opp_left: [x, y, drawn], …, preview_own_1…6, preview_opp_1…6 }.
export function slotBoxes(layout, width, height) {
  const k = height / layout.ref, drawn = Math.round(layout.size * height);
  const at = ([x, y]) => [Math.round(x * k), Math.round(y * k), drawn];
  const boxes = Object.fromEntries(Object.entries(layout.plates).map(([name, xy]) => [name, at(xy)]));
  for (const [side, [x, y]] of [['own', layout.previewOwn], ['opp', layout.previewOpp]]) {
    for (let i = 0; i < 6; i++) boxes[`preview_${side}_${i + 1}`] = at([x, y + i * layout.previewStep]);
  }
  return boxes;
}

// ---------- download ----------
// Fetches the sprite of every catalog name that has one, normal and shiny. A name with no sprite is skipped.
export async function fetchIcons(names, { dir = iconsDir(), log = (s) => process.stderr.write(`${s}\n`) } = {}) {
  mkdirSync(join(dir, 'shiny'), { recursive: true });
  const ids = [...new Set(names.map(spriteId))];
  let got = 0, had = 0;
  const missing = [];
  const one = async (id) => {
    for (const sub of ['', 'shiny']) {
      const path = join(dir, sub, `${id}.png`);
      if (existsSync(path)) { had++; continue; }
      const res = await fetch(`${RAW}/${sub ? 'shiny/' : ''}${id}.png`);
      if (res.status === 404) { if (!sub) missing.push(id); return; }
      if (!res.ok) throw new Error(`${res.status} ${res.url}`);
      const buf = Buffer.from(await res.arrayBuffer());
      decodePNG(buf); // refuse anything that is not a picture we can read
      writeFileSync(`${path}.part`, buf);
      renameSync(`${path}.part`, path);
      got++;
    }
  };
  const queue = [...ids];
  await Promise.all(Array.from({ length: 12 }, async () => { while (queue.length) await one(queue.shift()); }));
  log(`icons in ${dir}: ${got} downloaded, ${had} already there, ${missing.length} catalog names have no sprite`);
  return { dir, got, had, missing };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] !== 'fetch') { console.error('usage: node reader/icons.mjs fetch'); process.exit(1); }
  const { loadLexicon } = await import('../lexicon.mjs');
  await fetchIcons(loadLexicon().allPokemon.map((p) => p.name));
}
