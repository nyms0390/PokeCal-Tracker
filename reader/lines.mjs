// Splits a crop into text lines for the recogniser (there is no text detector).
// Ink: thin glyph strokes, i.e. a pixel with a much darker (light text) or much brighter (dark text) pixel `off` px
// above or below it, the same rule as fasttrack's stroke gate. The polarity with more ink wins. Rows with enough ink
// form bands (lines); each band is split where a horizontal gap is wider than about 2 line heights, so separate chunks
// on one row (a name and a level, "4/4" and "選擇完畢") become separate lines, as Vision returns them.
//
//   splitLines(frame, [x, y, w, h]) -> [{ rgb, w, h, x, y }]   x = left edge, y = middle, as fractions of the crop
// frame: { data (packed RGB), width, height }.


export function splitLines(frame, [x0, y0, w, h], { off = 4, minH = 7, stretch = false, pad: PAD = 0.3 } = {}) {
  const { data, width } = frame;
  x0 = Math.max(0, x0); y0 = Math.max(0, y0);
  w = Math.min(w, frame.width - x0); h = Math.min(h, frame.height - y0);
  if (w < 4 || h < 4) return [];
  const gray = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    let p = ((y0 + y) * width + x0) * 3, q = y * w;
    for (let x = 0; x < w; x++, p += 3) gray[q + x] = Math.max(data[p], data[p + 1], data[p + 2]);
  }
  const o = Math.max(2, Math.min(off, Math.floor(h / 6)));
  const inkL = new Uint8Array(w * h), inkD = new Uint8Array(w * h);
  let nL = 0, nD = 0;
  for (let y = o; y < h - o; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x, v = gray[i], u = gray[i - o * w], d = gray[i + o * w];
      if (v > 150 && (u < v - 70 || d < v - 70)) { inkL[i] = 1; nL++; }
      if (v < 110 && (u > v + 70 || d > v + 70)) { inkD[i] = 1; nD++; }
    }
  }
  const ink = bestPolarity(inkL, inkD, w, h, nL, nD);
  if (!ink) return [];

  const rows = new Float64Array(h);
  for (let y = 0; y < h; y++) { let s = 0; for (let x = 0; x < w; x++) s += ink[y * w + x]; rows[y] = s; }
  const max = Math.max(...rows);
  if (max < 3) return [];
  const thr = Math.max(2, max * 0.12);
  // Bands of rows over the threshold, joined across gaps of 1–2 rows (the waist of a glyph line).
  let bands = [];
  for (let y = 0; y < h; y++) {
    if (rows[y] < thr) continue;
    const last = bands.at(-1);
    if (last && y - last[1] <= 3) last[1] = y; else bands.push([y, y]);
  }
  // Ink rows are glyph edges; grow each band by the offset (strokes sit `o` px inside the ink rows).
  bands = bands.map(([a, b]) => [Math.max(0, a - o), Math.min(h - 1, b + o)]).filter(([a, b]) => b - a + 1 >= minH);
  // Merge bands that now overlap (one line seen as two thin bands: tops and bottoms of the glyphs).
  bands = bands.reduce((acc, b) => {
    const l = acc.at(-1);
    if (l && b[0] <= l[1] + 1) l[1] = Math.max(l[1], b[1]); else acc.push([...b]);
    return acc;
  }, []);
  // A short line beside a long one ("順風！" under "對手的風妖精使出了") has few pixels on every row, so its own waist can
  // fall under a threshold set by the long line: it then comes out as two halves, each read as a line of its own, or as
  // one half. Lines of one box are one size, so a band much lower than the tallest is held against its own rows and
  // grown until it is as high.
  const tall = Math.max(0, ...bands.map(([a, b]) => b - a + 1));
  const halves = bands.map(([a, b], i) => {
    if (b - a + 1 >= tall * 0.8) return [a, b];
    const own = Math.max(2, Math.max(...rows.subarray(a, b + 1)) * 0.12);
    const [min, max] = [(bands[i - 1]?.[1] ?? -1) + 1, (bands[i + 1]?.[0] ?? h) - 1];
    for (const step of [-1, 1]) {
      for (let y = (step < 0 ? a : b) + step, miss = 0; y >= min && y <= max && b - a + 1 < tall && miss <= 3; y += step) {
        if (rows[y] >= own) { if (step < 0) a = y; else b = y; miss = 0; } else miss++;
      }
    }
    return [a, b];
  });
  bands = halves.reduce((acc, b) => {
    const l = acc.at(-1);
    if (l && b[0] - l[1] <= 4 && b[1] - l[0] + 1 <= tall * 1.25) l[1] = b[1]; else acc.push([...b]);
    return acc;
  }, []);

  const out = [];
  for (const [a, b] of bands) {
    const lh = b - a + 1;
    const cols = new Uint16Array(w);
    for (let y = a; y <= b; y++) for (let x = 0; x < w; x++) cols[x] += ink[y * w + x];
    const gap = Math.max(12, lh * 2);
    let start = -1, lastInk = -1;
    const segs = [];
    for (let x = 0; x < w; x++) {
      if (!cols[x]) continue;
      if (start < 0) start = x;
      else if (x - lastInk > gap) { segs.push([start, lastInk]); start = x; }
      lastInk = x;
    }
    if (start >= 0) segs.push([start, lastInk]);
    for (const [s, e] of segs) {
      let ink = 0;
      for (let x = s; x <= e; x++) ink += cols[x];
      if (ink < lh) continue; // a speck, not text
      const pad = Math.round(lh * PAD);
      const lx = Math.max(0, s - pad), rx = Math.min(w - 1, e + pad), ty = Math.max(0, a - pad), by = Math.min(h - 1, b + pad);
      const c = cropRGB(frame, x0 + lx, y0 + ty, rx - lx + 1, by - ty + 1);
      if (stretch) stretchContrast(c);
      out.push({ ...c, x: +(lx / w).toFixed(2), y: +(((a + b) / 2) / h).toFixed(2), box: [x0 + lx, y0 + ty, rx - lx + 1, by - ty + 1] });
    }
  }
  return out;
}

// The polarity whose ink is concentrated in rows (text lines), not spread over the crop (texture, edges).
function bestPolarity(inkL, inkD, w, h, nL, nD) {
  if (nL < 8 && nD < 8) return null;
  const score = (ink, n) => {
    if (n < 8) return -1;
    const rows = [];
    for (let y = 0; y < h; y++) { let s = 0; for (let x = 0; x < w; x++) s += ink[y * w + x]; rows.push(s); }
    rows.sort((p, q) => q - p);
    const top = rows.slice(0, Math.max(1, Math.round(h * 0.3))).reduce((s, v) => s + v, 0);
    return (top / n) * Math.log(1 + n); // concentration × amount
  };
  return score(inkL, nL) >= score(inkD, nD) ? inkL : inkD;
}

export function cropRGB({ data, width }, x, y, w, h) {
  const rgb = new Uint8Array(w * h * 3);
  for (let j = 0; j < h; j++) rgb.set(data.subarray(((y + j) * width + x) * 3, ((y + j) * width + x + w) * 3), j * w * 3);
  return { rgb, w, h };
}

// Stretches a line's brightness to the full range (2nd to 98th percentile), for faded text.
export function stretchContrast({ rgb }) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < rgb.length; i += 3) hist[Math.max(rgb[i], rgb[i + 1], rgb[i + 2])]++;
  const n = rgb.length / 3;
  let lo = 0, hi = 255, acc = 0;
  for (; lo < 255 && (acc += hist[lo]) < n * 0.02; lo++);
  acc = 0;
  for (; hi > 0 && (acc += hist[hi]) < n * 0.02; hi--);
  if (hi - lo < 20) return;
  const k = 255 / (hi - lo);
  for (let i = 0; i < rgb.length; i++) rgb[i] = Math.max(0, Math.min(255, Math.round((rgb[i] - lo) * k)));
}

// A whole box as one line, without splitting (fixed single-line boxes: iPad plate names and HP).
export function wholeLine(frame, [x, y, w, h], { stretch = false } = {}) {
  x = Math.max(0, x); y = Math.max(0, y); w = Math.min(w, frame.width - x); h = Math.min(h, frame.height - y);
  if (w < 4 || h < 4) return [];
  const c = cropRGB(frame, x, y, w, h);
  if (stretch) stretchContrast(c);
  return [{ ...c, x: 0, y: 0.5, box: [x, y, w, h] }];
}
