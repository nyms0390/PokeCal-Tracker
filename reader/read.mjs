// Reads one region of a frame: picks the box, cuts it into lines, runs the recogniser, keeps confident lines.
// Profiles can name a tighter box to read than the gate's (readBoxes: the iPad plate names, without the sprite and
// HP) and boxes to read whole as one line (singleLine). A plate name read whole is read a 2nd time with its contrast
// stretched, so parse.mjs can vote between the two, as it did with Vision's 2× and 1× reads.
import { PLATE_NAMES, rect, textGrid } from './gates.mjs';
import { splitLines, wholeLine } from './lines.mjs';

export const DEFAULT_MIN_CONF = 0.7;

export function regionLines(P, f, name, r, { stretch = false, pad } = {}) {
  const box = P.readBoxes?.[name] ? rect(P, f, P.readBoxes[name]) : r;
  if (P.singleLine?.includes(name)) {
    const ls = wholeLine(f, box, { stretch });
    if (PLATE_NAMES.has(name)) ls.push(...wholeLine(f, box, { stretch: !stretch }));
    return ls;
  }
  // Your six on the team select screen stand on cards whose edges are stronger than the text: each name and item is cut
  // at its place instead (preview.rows: the first name's box, how far below it the item is, and the next card).
  if (name === 'preview_own' && P.previewRows) {
    const { box: [x, y, w, h], item, step } = P.previewRows;
    return Array.from({ length: 12 }, (_, i) => wholeLine(f, rect(P, f, [x, y + Math.floor(i / 2) * step + (i % 2) * item, w, h]), { stretch }).map((l) => ({ ...l, y: +((i + 0.5) / 12).toFixed(2) }))).flat();
  }
  return splitLines(f, box, { stretch, ...(pad != null ? { pad } : {}) });
}

// -> [{ text, conf, x, y }] for ocr.jsonl, plus the number of lines read.
export async function readRegion(rec, P, f, name, r, { minConf = DEFAULT_MIN_CONF, ...opts } = {}) {
  const ls = regionLines(P, f, name, r, opts);
  if (!ls.length) return { lines: [], n: 0 };
  const res = await rec.read(ls);
  const read = res.map((o, i) => ({ text: o.text, conf: o.conf, x: ls[i].x, y: ls[i].y, box: ls[i].box })).filter((o) => o.text && o.conf >= minConf);
  const lines = (P.singleLine?.includes(name) ? read : oncePerLine(read)).map(({ box, ...l }) => l);
  return { lines, n: ls.length };
}

// splitLines can cut one line into an upper and a lower half whose crops, each with room around it, both read as the
// whole line. Two crops are one line when they share most of their rows, or a quarter and half their glyphs, or any and
// nearly all their glyphs; the surer reading stays. Two lines that stand close share a few rows too, the room around
// them, and can be alike ("對手的耿鬼和" above "對手的快龍的").
export function oncePerLine(read) {
  const same = (a, b) => {
    const [ax, ay, aw, ah] = a.box, [bx, by, bw, bh] = b.box;
    const rows = Math.min(ay + ah, by + bh) - Math.max(ay, by), cols = Math.min(ax + aw, bx + bw) - Math.max(ax, bx);
    const h = Math.min(ah, bh);
    return rows > 0 && cols > 0 && (rows > h / 2 || near(a.text, b.text, Math.floor(Math.max(a.text.length, b.text.length) * (rows > h / 4 ? 0.5 : 0.3))));
  };
  return read.filter((a, i) => !read.some((b, j) => j !== i && same(a, b) && (b.conf > a.conf || (b.conf === a.conf && j < i))));
}

// Whether two texts differ in at most `max` letters (put in, left out or changed).
function near(a, b, max) {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length] <= max;
}
// Text strokes in the label's box below which it isn't read, to save time. The profile's label.minInk says otherwise
// where the word is thin or pale. splitLines still needs some contrast (a step of 70) to find it.
const LABEL_MIN_INK = 25;

// Whether the choose screen's label (the profile's choose.label: { box, text }) stands in its box. The box is larger
// than the word, so a picture that is some pixels off is still read, and a wall edge at that place is no word.
export async function seesChooseLabel(rec, P, f) {
  const { box, text, minInk = LABEL_MIN_INK } = P.chooseLabel;
  if (textGrid(P, f, box, 1, 1)[0] < minInk) return false;
  const { lines } = await readRegion(rec, P, f, 'choose_label', rect(P, f, box), { minConf: 0 });
  return lines.some((l) => labelReads(l.text, text));
}
// Whether `read` is the label's word, give or take two letters.
export const labelReads = (read, word) => near(read.toUpperCase().replace(/[^A-Z]/g, ''), word, 2);

// Whether a text is HP as a plate shows it during a turn: "87%", or "46/159" on a plate that counts points. The "/" can
// be lost or read as a digit ("191191"), so there the digits decide; parse.mjs checks them against the maximum.
export const readsAsPlateHp = (text, pct) => (pct ? /\d\s*[%％]/.test(text) : /^\D{0,2}\d(?:[\s/.|]*\d){2,6}\D?$/.test(text));
