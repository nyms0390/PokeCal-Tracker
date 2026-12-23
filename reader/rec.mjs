// Text-line recogniser: a PP-OCR recognition model (PP-OCRv5 mobile / PP-OCRv6) run with ONNX Runtime on the CPU,
// with a greedy CTC decode. No text detector: callers pass crops of fixed boxes, split into lines (lines.mjs).
//
//   const rec = await loadRecognizer({ model: 'path/to/rec.onnx', dict: 'path/to/dict.txt' });   // models.mjs finds both
//   const out = await rec.read([{ rgb, w, h }, ...]);   // [{ text, conf }], conf = mean probability of the kept characters
//
// Images are packed RGB (Uint8Array, w*h*3). Each one is resized to the model's height (48) keeping its aspect ratio,
// normalised to [-1, 1] and right-padded with 0 to the widest image of its batch, as PaddleOCR does.
import * as ort from 'onnxruntime-node';
import { readFileSync } from 'node:fs';

const H = 48;

export async function loadRecognizer({ model, dict, threads = 1, batch = 8, widen = 1 } = {}) {
  const session = await ort.InferenceSession.create(model, {
    intraOpNumThreads: threads, interOpNumThreads: 1, graphOptimizationLevel: 'all', executionMode: 'sequential',
  });
  // PaddleOCR's character list: 'blank' first (CTC), then the dictionary, then a space (use_space_char).
  const chars = readFileSync(dict, 'utf8').split(/\r?\n/);
  if (chars.at(-1) === '') chars.pop();
  const table = ['', ...chars, ' '];
  const input = session.inputNames[0], output = session.outputNames[0];

  async function run(items, widen) {
    // widen > 1 stretches lines horizontally: more CTC steps per glyph, so thin letters (i, o) in small, soft text survive.
    const ws = items.map((it) => Math.max(8, Math.min(3200, Math.round(((it.w * H) / it.h) * widen))));
    const W = Math.max(...ws, 48);
    const data = new Float32Array(items.length * 3 * H * W); // 0 = padding (mid grey after normalising)
    items.forEach((it, b) => resizeInto(it, ws[b], data, b, W));
    const res = await session.run({ [input]: new ort.Tensor('float32', data, [items.length, 3, H, W]) });
    const t = res[output];
    const [, T, C] = t.dims, p = t.data;
    if (C !== table.length) throw new Error(`${model}: ${C} classes but the dictionary gives ${table.length}; wrong dictionary for this model`);
    return items.map((_, b) => decode(p, b * T * C, T, C, table));
  }

  return {
    chars: table.length,
    // Batches images of similar width together, like PaddleOCR (sorted by aspect ratio), and keeps input order.
    // `widen` overrides the recogniser's own for this call.
    async read(items, { widen: w = widen } = {}) {
      const order = items.map((it, i) => [it.w / it.h, i]).sort((a, b) => a[0] - b[0]).map(([, i]) => i);
      const out = new Array(items.length);
      for (let s = 0; s < order.length; s += batch) {
        const idx = order.slice(s, s + batch);
        const r = await run(idx.map((i) => items[i]), w);
        idx.forEach((i, k) => { out[i] = r[k]; });
      }
      return out;
    },
    release: () => session.release(),
  };
}

// Bilinear resize of packed RGB to (w, H), normalised (v / 255 - 0.5) / 0.5, into CHW slot b of a batch W wide.
function resizeInto({ rgb, w: sw, h: sh }, w, out, b, W) {
  const plane = H * W, base = b * 3 * plane;
  const fx = sw / w, fy = sh / H;
  for (let y = 0; y < H; y++) {
    const syf = Math.max(0, (y + 0.5) * fy - 0.5), y0 = Math.min(sh - 1, Math.floor(syf)), y1 = Math.min(sh - 1, y0 + 1), dy = syf - y0;
    for (let x = 0; x < w; x++) {
      const sxf = Math.max(0, (x + 0.5) * fx - 0.5), x0 = Math.min(sw - 1, Math.floor(sxf)), x1 = Math.min(sw - 1, x0 + 1), dx = sxf - x0;
      const a = (y0 * sw + x0) * 3, bb = (y0 * sw + x1) * 3, c = (y1 * sw + x0) * 3, d = (y1 * sw + x1) * 3;
      for (let ch = 0; ch < 3; ch++) {
        const v = (rgb[a + ch] * (1 - dx) + rgb[bb + ch] * dx) * (1 - dy) + (rgb[c + ch] * (1 - dx) + rgb[d + ch] * dx) * dy;
        out[base + ch * plane + y * W + x] = v / 127.5 - 1;
      }
    }
  }
}

// Greedy CTC: best class per step, drop blanks (0) and repeats. The model's output is already softmaxed.
function decode(p, off, T, C, table) {
  let text = '', sum = 0, n = 0, prev = 0;
  for (let t = 0; t < T; t++) {
    let best = 0, bp = -1;
    const o = off + t * C;
    for (let c = 0; c < C; c++) if (p[o + c] > bp) { bp = p[o + c]; best = c; }
    if (best !== 0 && best !== prev) { text += table[best] ?? ''; sum += bp; n++; }
    prev = best;
  }
  return { text: text.trim(), conf: n ? +(sum / n).toFixed(3) : 0 };
}
