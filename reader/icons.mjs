// Which Pokémon a small on-screen picture shows. The game draws the same icon for a Pokémon on its HP plate and on
// the team select screen, whatever its nickname, so the picture identifies what the text cannot. An icon is found
// by comparing the frame with every sprite of a library at the place and size the screen draws it.
//
// The sprites are the game's own icons, normal and shiny, 120×120 PNGs named by Showdown name. They are downloaded
// on request into a cache folder and never kept in git:
//   node reader/icons.mjs fetch        (POKECAL_ICONS=<dir> overrides the folder)
// Source: a public collection (its README: "sourced from Bulbapedia"), read at one fixed commit.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { cacheDir } from './models.mjs';

export const SOURCE = { repo: 'KevinToodlepoot/pokemon-champions-sprites', commit: 'fcec89878b963d58f6d0185df4a6847c09e55bde' };
const RAW = `https://raw.githubusercontent.com/${SOURCE.repo}/${SOURCE.commit}/sprites`;

// The sprite set names a few pictures otherwise than the catalog names the Pokémon. Its "maushold" is the family of
// four, which the catalog calls Maushold-Four (the plain name is the family of three).
const FILE = { Maushold: 'maushold-three', 'Maushold-Four': 'maushold', 'Gourgeist-Super': 'gourgeist-jumbo', 'Meowstic-M-Mega': 'meowstic-mega' };
// "Mr. Rime" -> "mr-rime": lowercase, spaces and underscores to hyphens, punctuation dropped.
// The catalog's "-F" forms (Basculegion-F, Indeedee-F, Meowstic-F), whose females look different, are "-female" there.
export const spriteId = (name) => FILE[name] ?? name.toLowerCase().replace(/[ _]/g, '-').replace(/[^a-z0-9-]/g, '').replace(/-f$/, '-female');

// Other pictures of one catalog Pokémon: looks that are the same in battle and so have no catalog name of their own
// (a Florges of another colour, a female Pyroar). Without them such a Pokémon matches no sprite at all. Every sprite
// of the set at SOURCE.commit is either a catalog name's or listed here (checked 2026-12-25: 424 sprites).
const LOOKS = {
  Alcremie: ['caramel-swirl', 'lemon-cream', 'matcha-cream', 'mint-cream', 'rainbow-swirl', 'ruby-cream', 'ruby-swirl', 'salted-cream'],
  Florges: ['blue', 'orange', 'white', 'yellow'],
  Furfrou: ['dandy', 'debutante', 'diamond', 'heart', 'kabuki', 'la-reine', 'matron', 'pharaoh', 'star'],
  Pyroar: ['female'],
  Vivillon: ['archipelago', 'continental', 'elegant', 'garden', 'high-plains', 'icy-snow', 'jungle', 'marine', 'modern', 'monsoon', 'ocean', 'polar', 'river', 'sandstorm', 'savanna', 'sun', 'tundra'],
};
// Every sprite file of these catalog names: [[sprite id, catalog name]], a name's own picture and its other looks.
export function spritesOf(names) {
  const out = new Map();
  for (const n of names) {
    out.set(spriteId(n), n);
    for (const look of LOOKS[n] ?? []) out.set(`${spriteId(n)}-${look}`, n);
  }
  return [...out];
}

export function iconsDir() {
  return process.env.POKECAL_ICONS ?? join(cacheDir(), 'icons');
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
  if (raw.length < (stride + 1) * height) throw new Error('not a PNG file: the picture data is cut short');
  for (let y = 0; y < height; y++) {
    const ft = raw[y * (stride + 1)], src = y * (stride + 1) + 1, dst = y * stride;
    if (ft > 4) throw new Error('not a PNG file: unknown row filter');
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
// of a commentary video (2026-12-21, 56 icon places): 52 matches inside these limits, all right, scoring 9–24 and
// 16 or more ahead of the next species. Outside them: two plates that were fading in (the right sprite at 27.5 on
// one, 38 on the other) and two plates under a caption. A match counts when it is this close and this far ahead.
// The same screenshots scaled: 53 at 854×480, 52 at 1366×768 and 1920×1080, 47 at 640×360 (too blurred for these
// limits), none wrong at any size.
const MAX_SCORE = 26, MIN_MARGIN = 6;
// Two sprites closer than this to each other are one picture (some forms share their icon), and the normal and
// shiny scores of a match must differ by this much for the colouring to be called.
const SAME = 2;

// For one axis of an area average: per output cell, the source pixels it covers and the share of each. A cell that
// reaches past the picture repeats the edge pixel.
function spans(start, step, out, limit) {
  return Array.from({ length: out }, (_, i) => {
    const a = start + i * step, b = a + step, cells = [];
    for (let u = Math.floor(a); u < b; u++) cells.push([Math.max(0, Math.min(limit - 1, u)), Math.min(b, u + 1) - Math.max(a, u)]);
    return cells;
  });
}

// Area average of an RGBA picture down to size×size: opaque pixels' colours and where they are.
function shrink(s, size) {
  const idx = [], rgb = [];
  const xs = spans(0, s.width / size, size, s.width), ys = spans(0, s.height / size, size, s.height);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let r = 0, g = 0, b = 0, a = 0, n = 0;
    for (const [v, wy] of ys[y]) for (const [u, wx] of xs[x]) {
      const p = (v * s.width + u) * 4, w = wx * wy, alpha = s.data[p + 3] * w;
      r += s.data[p] * alpha; g += s.data[p + 1] * alpha; b += s.data[p + 2] * alpha; a += alpha; n += w;
    }
    if (a / n > 200) { idx.push(y * size + x); rgb.push(r / a, g / a, b / a); }
  }
  return { idx: Uint16Array.from(idx), rgb: Uint8Array.from(rgb.map(Math.round)) };
}

// Whether two shrunk sprites are the same picture: the same opaque pixels, and colours within SAME on average.
function samePicture(a, b) {
  if (a.idx.length !== b.idx.length || a.idx.some((v, i) => v !== b.idx[i])) return false;
  let d = 0;
  for (let i = 0; i < a.rgb.length; i++) d += Math.abs(a.rgb[i] - b.rgb[i]);
  return d / a.rgb.length < SAME;
}

// sprites: [{ species, shiny, width, height, data (RGBA), look? }]; look: which of a species' pictures this is, where it
// has several. Each entry lists under `alike` the other species
// whose sprite of the same colouring is the same picture: an icon can say no more than "one of these".
export function buildLibrary(sprites) {
  const library = sprites.map((s) => ({ species: s.species, look: s.look ?? s.species, shiny: Boolean(s.shiny), fine: shrink(s, FINE), coarse: shrink(s, COARSE), alike: [] }))
    .filter((e) => e.fine.idx.length >= 40);
  const bySize = new Map();
  for (const e of library) bySize.set(e.fine.idx.length, [...(bySize.get(e.fine.idx.length) ?? []), e]);
  for (const group of bySize.values()) {
    for (const a of group) for (const b of group) {
      if (a.species !== b.species && a.shiny === b.shiny && !a.alike.includes(b.species) && samePicture(a.fine, b.fine)) a.alike.push(b.species);
    }
  }
  return library;
}

// The library from the downloaded sprites. names: catalog names to look for (default: every file in the folder).
export function loadLibrary({ dir = iconsDir(), names } = {}) {
  if (!existsSync(dir)) throw new Error(`no icons in ${dir}: run "node reader/icons.mjs fetch" first`);
  const want = names ? new Map(spritesOf(names)) : null;
  const sprites = [];
  for (const [sub, shiny] of [['', false], ['shiny', true]]) {
    const folder = join(dir, sub);
    if (!existsSync(folder)) continue;
    for (const file of readdirSync(folder).filter((f) => f.endsWith('.png')).sort()) {
      const id = file.slice(0, -4);
      if (want && !want.has(id)) continue;
      let picture;
      try { picture = decodePNG(readFileSync(join(folder, file))); } catch (e) {
        throw new Error(`${join(folder, file)} is damaged (${e.message}): run "node reader/icons.mjs fetch" to download it again`);
      }
      sprites.push({ species: want?.get(id) ?? id, look: id, shiny, ...picture });
    }
  }
  if (!sprites.length) throw new Error(`no icons in ${dir}: run "node reader/icons.mjs fetch" first`);
  return buildLibrary(sprites);
}

// ---------- matching ----------
// The frame's square [x0, y0, side] (frame pixels, may reach past the edge, where the edge pixel repeats) as an
// out×out RGB picture. Each output pixel is the area average of the frame pixels it covers, part pixels by their share.
function sample(f, x0, y0, side, out) {
  const px = new Float32Array(out * out * 3), step = side / out;
  const xs = spans(x0, step, out, f.width), ys = spans(y0, step, out, f.height);
  for (let y = 0; y < out; y++) for (let x = 0; x < out; x++) {
    let r = 0, g = 0, b = 0, n = 0;
    for (const [v, wy] of ys[y]) for (const [u, wx] of xs[x]) {
      const p = (v * f.width + u) * 3, w = wx * wy;
      r += f.data[p] * w; g += f.data[p + 1] * w; b += f.data[p + 2] * w; n += w;
    }
    const q = (y * out + x) * 3;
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
// -> { species, alike, shiny, score, margin, confident }: the best sprite, how close it is, and how far ahead of the
// best sprite that is another picture. `alike` names the other species that share this picture (some forms do).
// `shiny` is null when the normal and shiny sprites fit about equally, or the library has only one of the two.
export function matchIcon(library, f, [x, y, drawn]) {
  if (!f?.data || f.data.length !== f.width * f.height * 3) {
    throw new Error(`matchIcon needs a frame of packed RGB bytes (3 per pixel): got ${f?.data?.length ?? 'no'} bytes for ${f?.width}×${f?.height}`);
  }
  const r = Math.round(drawn * SEARCH), side = drawn + 2 * r;
  const window = (size) => { const winSize = Math.round(size * side / drawn); return { win: sample(f, x - r, y - r, side, winSize), winSize }; };
  const coarse = window(COARSE), fine = window(FINE);
  const fineScore = (e) => fit(e.fine, FINE, fine.win, fine.winSize);
  const kept = library.map((e) => ({ e, score: fit(e.coarse, COARSE, coarse.win, coarse.winSize) })).sort((a, b) => a.score - b.score).slice(0, KEEP);
  const ranked = kept.map(({ e }) => ({ e, score: fineScore(e) })).sort((a, b) => a.score - b.score);
  const top = ranked[0];
  const other = ranked.find((c) => c.e.species !== top.e.species && !top.e.alike.includes(c.e.species));
  const margin = other ? other.score - top.score : MAX_SCORE;
  const twin = library.find((e) => e.species === top.e.species && e.look === top.e.look && e.shiny !== top.e.shiny);
  const shiny = twin && fineScore(twin) - top.score >= SAME ? top.e.shiny : null;
  return { species: top.e.species, alike: top.e.alike, shiny, score: +top.score.toFixed(1), margin: +margin.toFixed(1),
    confident: top.score <= MAX_SCORE && margin >= MIN_MARGIN };
}

// ---------- where the icons are ----------
// Positions measured on a 1280×720 frame (refW × ref).
// size: the icon's square. plates: the four HP plates. previewOwn/previewOpp: the team select screen's two columns,
// six rows `previewStep` apart.
export const LAYOUTS = {
  // Player view, 16:9 (Switch capture, commentary videos).
  'player-16x9': {
    size: 72 / 720,
    plates: { opp_left: [728, 30], opp_right: [978, 30], you_left: [46, 618], you_right: [296, 618] },
    previewOwn: [331, 97], previewOpp: [1079, 97], previewStep: 84,
    ref: 720, refW: 1280,
  },
  // The iPad's own screen, measured on one recording (2026-12-22). The own team stands left of its place here once
  // the four are chosen, and the opposing one too: this is the screen while choosing.
  ipad: {
    size: 132 / 1640,
    plates: { opp_left: [1387, 42], opp_right: [1877, 42], you_left: [15, 1435], you_right: [505, 1435] },
    previewOwn: [611, 324], previewOpp: [1990, 324], previewStep: 155.4,
    ref: 1640, refW: 2360,
  },
};

// A layout's boxes for a frame of this size: { opp_left: [x, y, drawn], …, preview_own_1…6, preview_opp_1…6 }.
export function slotBoxes(layout, width, height) {
  // x by the width and y by the height, as the profile's text boxes are (reader/gates.mjs rect): on a picture that
  // is not exactly the layout's shape the icon places stay beside the plate text.
  const ky = height / layout.ref, kx = width / layout.refW, drawn = Math.round(layout.size * height);
  const at = ([x, y]) => [Math.round(x * kx), Math.round(y * ky), drawn];
  const boxes = Object.fromEntries(Object.entries(layout.plates).map(([name, xy]) => [name, at(xy)]));
  for (const [side, [x, y]] of [['own', layout.previewOwn], ['opp', layout.previewOpp]]) {
    for (let i = 0; i < 6; i++) boxes[`preview_${side}_${i + 1}`] = at([x, y + i * layout.previewStep]);
  }
  return boxes;
}

// ---------- the reader's use ----------
// What goes on a sample's ocr.jsonl line under `icons`. regions: the regions this sample reads. The four plate
// icons are looked at when any plate is read (the reader reads them together), the opponent's six on the team select screen when its list (preview_own) is read, so
// icons cost nothing on other samples. Only confident matches are written:
// { opp_left: { species, shiny, score, margin, alike? }, … }; `alike` only when the picture is shared.
// A live frame carries the game picture's place in the capture (cx, cy, cw, ch).
export function readIcons(library, layout, f, regions) {
  const plates = regions.some((name) => name in layout.plates), preview = regions.includes('preview_own');
  if (!plates && !preview) return {};
  const out = {};
  for (const [slot, [x, y, drawn]] of Object.entries(slotBoxes(layout, f.cw || f.width, f.ch || f.height))) {
    // The own six are not looked at: nothing reads them yet (the own team list is not parsed), and they are half the cost.
    if (!(slot.startsWith('preview_') ? preview && slot.startsWith('preview_opp_') : plates)) continue;
    const m = matchIcon(library, f, [x + (f.cx || 0), y + (f.cy || 0), drawn]);
    if (m.confident) out[slot] = { species: m.species, shiny: m.shiny, score: m.score, margin: m.margin, ...(m.alike.length ? { alike: m.alike } : {}) };
  }
  return out;
}

// ---------- download ----------
// Written when a download ran to its end: a folder without it (a first download that was cut off) is not a whole
// library, and matching against part of one makes wrong matches look certain.
const COMPLETE = '.complete';
const NAMING = 3; // goes up when spriteId names a sprite differently, so that a folder from before is filled up
const stamp = (names) => `${SOURCE.commit} ${spritesOf(names).length} ${NAMING}`;
// names: the catalog names the folder should cover. A folder from another sprite commit or a smaller catalog is not whole.
export function iconsComplete(names, dir = iconsDir()) {
  try { return readFileSync(join(dir, COMPLETE), 'utf8').trim() === stamp(names); } catch { return false; }
}
const readable = (path) => { try { decodePNG(readFileSync(path)); return true; } catch { return false; } };

// Fetches the sprite of every catalog name that has one, and its other looks, normal and shiny. A name with no sprite is skipped, and
// a file already there is kept unless it no longer decodes.
export async function fetchIcons(names, { dir = iconsDir(), log = (s) => process.stderr.write(`${s}\n`) } = {}) {
  mkdirSync(join(dir, 'shiny'), { recursive: true });
  const ids = spritesOf(names).map(([id]) => id);
  let got = 0, had = 0;
  const missing = [];
  const one = async (id) => {
    for (const sub of ['', 'shiny']) {
      const path = join(dir, sub, `${id}.png`);
      if (existsSync(path) && readable(path)) { had++; continue; }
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
  // One failure ends the download: the other workers stop at their next file and are waited for, so nothing is
  // still writing or holding the process open when the caller carries on without icons.
  const queue = [...ids];
  let failed = null;
  await Promise.all(Array.from({ length: 12 }, async () => {
    while (queue.length && !failed) { try { await one(queue.shift()); } catch (e) { failed ??= e; } }
  }));
  if (failed) throw failed;
  writeFileSync(join(dir, COMPLETE), `${stamp(names)}\n`);
  log(`icons in ${dir}: ${got} downloaded, ${had} already there, ${missing.length} catalog names have no sprite`);
  return { dir, got, had, missing };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] !== 'fetch') { console.error('usage: node reader/icons.mjs fetch'); process.exit(1); }
  const { loadLexicon } = await import('../lexicon.mjs');
  await fetchIcons(loadLexicon().allPokemon.map((p) => p.name));
}
