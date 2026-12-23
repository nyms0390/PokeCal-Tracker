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
  return splitLines(f, box, { stretch, ...(pad != null ? { pad } : {}) });
}

// -> [{ text, conf, x, y }] for ocr.jsonl, plus the number of lines read.
export async function readRegion(rec, P, f, name, r, { minConf = DEFAULT_MIN_CONF, ...opts } = {}) {
  const ls = regionLines(P, f, name, r, opts);
  if (!ls.length) return { lines: [], n: 0 };
  const res = await rec.read(ls);
  const lines = res.map((o, i) => ({ text: o.text, conf: o.conf, x: ls[i].x, y: ls[i].y })).filter((o) => o.text && o.conf >= minConf);
  return { lines, n: ls.length };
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
