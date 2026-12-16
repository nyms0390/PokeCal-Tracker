// Reads one region of a frame: picks the box, cuts it into lines, runs the recogniser, keeps confident lines.
// Profiles can name a tighter box to read than the gate's (readBoxes: the iPad plate names, without the sprite and
// HP) and boxes to read whole as one line (singleLine). A plate name read whole is read a 2nd time with its contrast
// stretched, so parse.mjs can vote between the two, as it did with Vision's 2× and 1× reads.
import { PLATE_NAMES, rect } from './gates.mjs';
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
