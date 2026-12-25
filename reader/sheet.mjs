// Open team sheets on Play! Pokémon broadcasts: the official panel that shows one player's six sets (species,
// ability, nature, four moves, item; no stat points) for 20–40 s before a match. Same template at Gdańsk,
// Frankfurt, Baltimore and Stuttgart: six cards in 2 columns × 3 rows on the right half of the picture, or the
// same panel 640 px further left. Text is all caps at some events and mixed case at others.
//
// The reader writes what it read, as text; parse.mjs snaps it to catalog names and turns it into a paste.
//   const sheet = sheetAt(f);                  // { area, side: 'right' | 'left' } | null (null also while the cards animate in)
//   const read = await readSheet(rec, sheet.area, sheet.side); // { side, player, mons: [{ species, ability, nature, moves: [4], item }] }
// Frames are { data: packed RGB, width, height } plus an optional content rect (cx, cy, cw, ch), as in gates.mjs.
import { cropRGB } from './lines.mjs';
import { snap } from './snap.mjs';

// Measured on 1280×720 frames. Card origins for the right-hand panel; the left-hand panel is LEFT_SHIFT px left.
export const SHEET = {
  ref: [1280, 720],
  cols: [665, 968],
  rows: [103, 304, 505],
  leftShift: -640,
  player: [785, 36, 460, 44],
  // Inside a card, from its origin.
  fields: {
    species: [15, 3, 200, 28], ability: [3, 37, 92, 24], nature: [100, 37, 66, 24],
    move1: [36, 70, 130, 24], move2: [36, 101, 130, 24], move3: [36, 131, 130, 24], move4: [36, 162, 130, 24],
    item: [210, 157, 82, 24],
  },
  // The plain part of a card's title bar (right of the longest name, left of the type icons) and the nature box.
  header: [190, 8, 24, 12],
  natureBox: [108, 42, 48, 12],
  headerColour: [137, 21, 54],
};
// Mean colour distance (sum over R, G, B) a title bar may be from headerColour. Sheets measured 0–6; the nearest
// other picture (a red stage backdrop) was over 40.
const HEADER_MAX = 30;
// The nature box is white with dark text: its mean red stays above this on every sheet (lowest 173).
const NATURE_MIN_RED = 150;

function toFrame(f, [x, y, w, h]) {
  const cw = f.cw || f.width, ch = f.ch || f.height;
  const sx = cw / SHEET.ref[0], sy = ch / SHEET.ref[1];
  return [(f.cx || 0) + Math.round(x * sx), (f.cy || 0) + Math.round(y * sy), Math.max(1, Math.round(w * sx)), Math.max(1, Math.round(h * sy))];
}

function meanColour(f, box) {
  const [x, y, w, h] = toFrame(f, box);
  let r = 0, g = 0, b = 0, n = 0;
  for (let j = y; j < y + h && j < f.height; j++) for (let i = x; i < x + w && i < f.width; i++) {
    if (i < 0 || j < 0) continue;
    const p = (j * f.width + i) * 3;
    r += f.data[p]; g += f.data[p + 1]; b += f.data[p + 2]; n++;
  }
  return n ? [r / n, g / n, b / n] : [0, 0, 0];
}

const cardOrigins = (side) => SHEET.rows.flatMap((y) => SHEET.cols.map((x) => [x + (side === 'left' ? SHEET.leftShift : 0), y]));
const at = ([ox, oy], [x, y, w, h]) => [ox + x, oy + y, w, h];

// True when all six cards of that side's panel are fully drawn.
function panelShown(f, side) {
  return cardOrigins(side).every((o) => {
    const c = meanColour(f, at(o, SHEET.header));
    const d = c.reduce((s, v, k) => s + Math.abs(v - SHEET.headerColour[k]), 0);
    return d <= HEADER_MAX && meanColour(f, at(o, SHEET.natureBox))[0] >= NATURE_MIN_RED;
  });
}

// Which half of the picture holds a complete team sheet: 'right', 'left' or null.
export function sheetSide(f) {
  if (panelShown(f, 'right')) return 'right';
  if (panelShown(f, 'left')) return 'left';
  return null;
}

// How well the six title bars stand where they should: sheetSide's patches still match 10 px off, where the text no longer
// reads. How much further from the bar's colour the strips just outside its upper, lower and left border are than those
// just inside, up to STEP: white next to the bar is ten times further than what stands around it, and would outweigh the
// other borders. The bar runs from 4 to 25 below a card's origin on eight stills.
const STEP = 60;
const BORDERS = [[[190, 5, 24, 2], [190, 0, 24, 2]], [[190, 22, 24, 2], [190, 27, 24, 2]], [[6, 8, 3, 12], [-6, 8, 3, 12]]];
// Sideways the bars say little: they are long, and their left end tells only within 6 px. The white nature box does: how
// much whiter its middle is than the strip left of it, on the same scale. It starts 94 to 101 right of a card's origin
// on eight stills and is 67 wide, so this falls off evenly as far as 50 px to either side.
const NATURE_IN = [104, 42, 56, 12], NATURE_LEFT = [82, 42, 10, 12];
export function sheetFit(f, side) {
  const off = (b) => Math.min(STEP, meanColour(f, b).reduce((s, v, k) => s + Math.abs(v - SHEET.headerColour[k]), 0));
  const white = (b) => (Math.min(...meanColour(f, b)) / 255) * STEP;
  let sum = 0;
  for (const o of cardOrigins(side)) {
    for (const [inside, outside] of BORDERS) sum += off(at(o, outside)) - off(at(o, inside));
    sum += white(at(o, NATURE_IN)) - white(at(o, NATURE_LEFT));
  }
  return sum / (6 * (BORDERS.length + 1));
}

// The sheet in a frame whose content rect is the game's picture as far as it is known: where the sheet does stand, and
// on which half. -> { area, side } | null; `area` is the frame with its content rect moved so that the sheet stands where
// SHEET says, as sheetSide and readSheet take it.
// The picture's box is known only roughly (a shared window's game area is a guess from its lines; a stream can sit a few
// pixels off in a page). Measured on three stills: with the box 8 px off a sheet loses 3 to 32 of its 49 texts, and 13 px
// off it loses nearly all of them or is not seen. So the place is settled by the title bars' own borders, as the team
// menu's is by its cards' (team-screen.mjs), and not again while the sheet stays where `last` (what this gave for the
// picture before) found it.
export function sheetAt(f, last = null) {
  const fit = (g) => Math.max(sheetFit(g, 'right'), sheetFit(g, 'left'));
  const moved = (b) => ({ ...f, cx: b[0], cy: b[1], cw: b[2], ch: b[3] });
  if (last && f.width === last.area.width && f.height === last.area.height) {
    const area = moved([last.area.cx, last.area.cy, last.area.cw, last.area.ch]), side = sheetSide(area);
    if (side && fit(area) >= last.fit * STAYS) return { area, side, fit: last.fit };
  }
  if (!sheetLike(f)) return null;
  const from = [f.cx || 0, f.cy || 0, f.cw || f.width, f.ch || f.height], px = Math.max(1, Math.round(from[2] / SHEET.ref[0]));
  // Sideways the fit tells the sheet's place only with the bars at their height, and the other way round: both at once first.
  const box = snap([from], (b) => fit(moved(b)), f, { inside: false, coarse: 4 * px, step: px, least: BARRED / 2 });
  if (!box) return null;
  const area = moved(box), side = sheetSide(area), fits = side ? sheetFit(area, side) : 0;
  return side && fits >= BARRED ? { area, side, fit: fits } : null;
}
// sheetFit measured 44 to 49 on eight sheets in their place, and under 1 where no sheet is.
export const BARRED = 10;
// How much of the picture has the title bars' colour, on a grid 8 px apart at 720p: 0.124 to 0.137 on eight sheets, 0.065
// on a broadcast's other panel of both teams, under 0.01 in battles. The six bars alone are 0.04: nothing is looked for
// with less than most of that.
const BARS = 0.03;
// Whether a picture is worth looking for a sheet in. The reader asks after a miss: such a picture costs a search each
// sample, so it waits a few samples before the next (track.mjs).
export const sheetLike = (f) => barColoured(f) >= BARS;
function barColoured(f) {
  const cw = f.cw || f.width, ch = f.ch || f.height, [W, H] = SHEET.ref;
  let n = 0, of = 0;
  for (let y = 4; y < H; y += 8) for (let x = 4; x < W; x += 8) {
    const i = (f.cx || 0) + Math.round((x * cw) / W), j = (f.cy || 0) + Math.round((y * ch) / H);
    of++;
    if (i < 0 || j < 0 || i >= f.width || j >= f.height) continue;
    const p = (j * f.width + i) * 3;
    if (Math.abs(f.data[p] - SHEET.headerColour[0]) + Math.abs(f.data[p + 1] - SHEET.headerColour[1]) + Math.abs(f.data[p + 2] - SHEET.headerColour[2]) <= HEADER_MAX) n++;
  }
  return n / of;
}
const STAYS = 0.88; // of the fit it was found with: a sheet still in its place

// The boxes to read, in frame pixels: [{ key: 'player' | 'species' | …, mon: 0–5 (-1 for the player), box }].
export function sheetBoxes(f, side) {
  const shift = side === 'left' ? SHEET.leftShift : 0;
  const out = [{ key: 'player', mon: -1, box: toFrame(f, [SHEET.player[0] + shift, ...SHEET.player.slice(1)]) }];
  cardOrigins(side).forEach((o, mon) => {
    for (const [key, b] of Object.entries(SHEET.fields)) out.push({ key, mon, box: toFrame(f, at(o, b)) });
  });
  return out;
}

// Reads every box of the sheet as one line each. Text is kept as read (no catalog matching here).
export async function readSheet(rec, f, side) {
  const boxes = sheetBoxes(f, side);
  const res = await rec.read(boxes.map(({ box: [x, y, w, h] }) => cropRGB(f, x, y, w, h)));
  const mons = Array.from({ length: 6 }, () => ({ species: '', ability: '', nature: '', moves: [], item: '' }));
  let player = '';
  boxes.forEach(({ key, mon }, i) => {
    const text = (res[i]?.text ?? '').trim();
    if (mon < 0) player = text;
    else if (key.startsWith('move')) mons[mon].moves.push(text);
    else mons[mon][key] = text;
  });
  return { side, player, mons };
}

// When to read a sheet: once it has been complete on two samples in a row (the cards slide in one by one, and a
// card mid-slide can pass the colour test for one sample), then again every `gap` s while it stays up, at most
// `reads` times per showing (parse.mjs votes between them). A showing ends after `gone` s without the sheet, or
// when another player's name comes up in its place.
export class SheetGate {
  // keepAlive: after its reads, read a showing still on screen again every keepAlive s (the own team menu: a read now
  // and then tells the parser the menu is still open).
  constructor({ reads = 3, gap = 2, gone = 3, keepAlive = null } = {}) { Object.assign(this, { maxReads: reads, gap, gone, keepAlive }); this.show = null; this.prev = null; }
  // side: sheetSide() of this sample; key: its sheetKey(), to see the next player's sheet replace this one on the
  // same half. -> true when this sample should be read.
  next(side, t, key = null) {
    const steady = side && this.prev === side;
    this.prev = side;
    if (!side) return false;
    const changed = key && this.show?.key && keyDiff(key, this.show.key) > KEY_CHANGE;
    if (!this.show || this.show.side !== side || t - this.show.last > this.gone || changed) this.show = { side, key, reads: 0, readAt: -Infinity, last: t };
    this.show.last = t;
    if (!steady || t - this.show.readAt < this.gap) return false;
    if (this.show.reads >= this.maxReads && !(this.keepAlive && t - this.show.readAt >= this.keepAlive)) return false;
    this.show.reads++; this.show.readAt = t;
    return true;
  }
}

// A coarse picture of the player's name on a sheet (mean brightness of 24 slices across the name box), to tell
// one player's sheet from the next when both come up on the same half.
export function sheetKey(f, side) {
  const [x, y, w, h] = SHEET.player;
  const shift = side === 'left' ? SHEET.leftShift : 0;
  const n = 24, out = [];
  for (let i = 0; i < n; i++) {
    const c = meanColour(f, [x + shift + Math.floor((i * w) / n), y, Math.ceil(w / n), h]);
    out.push((c[0] + c[1] + c[2]) / 3);
  }
  return out;
}
// Mean difference per slice (0–255) above which two name pictures are different players. Measured on eight
// sheets: different players 10 or more apart, the same sheet at another size 0.
export const KEY_CHANGE = 6;
const keyDiff = (a, b) => a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) / a.length;
