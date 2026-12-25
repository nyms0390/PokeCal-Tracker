// Frame picking: pixel gates decide which regions of which samples get read. The features come from fasttrack.swift.
//   - msg: text-stroke counts on a 64×8 grid; read on every sample until the reads agree, then when the strokes
//     change (TextGate).
//   - ability/item pop-ups: the same gate per pop-up box.
//   - choose screen: the profile's feature (iPad move-panel gradient, broadcast "choosing actions" strokes),
//     Pearson-correlated with the learned template; plates + HP boxes + field from the 2nd choose sample of a run,
//     at most `plateReads` times per run.
//   - HP during a turn (profiles with "hpDuringTurn"): a plate that shows up between choose screens is read while its
//     number moves and twice more once it stands still, so parse.mjs can tell a settled value from a passing one.
//   - win screen (profiles with "result"): the WIN! box, on samples with its red ground and white letters.
//   - team preview: grayscale thumbnail gate, only before a game's first choose screen (sawMessage says a game is over).
// Frames are { data: packed RGB, width, height } plus an optional content rect (cx, cy, cw, ch).
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { endsGame } from '../templates.mjs';

export const PLATE_NAMES = new Set(['opp_left', 'opp_right', 'you_left', 'you_right']);

const refOf = (j) => j.ref ?? [2360, 1640];
// A profile's shape, width by height, from its parsed file.
export const aspectOf = (j) => j.aspect ?? refOf(j)[0] / refOf(j)[1];

export function loadProfile(path) {
  const j = JSON.parse(readFileSync(path, 'utf8'));
  const ref = refOf(j), ch = j.choose ?? {};
  const plates = Object.entries(j.plates ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => [k, v, k.endsWith('_hp')]);
  const sig = ch.signature ? JSON.parse(readFileSync(isAbsolute(ch.signature) ? ch.signature : join(dirname(path), ch.signature), 'utf8')) : null;
  return {
    name: j.name, path, dir: dirname(path), aspect: aspectOf(j), refW: ref[0], refH: ref[1], feed: j.feed ?? [0, 0, 1, 1],
    language: j.language, ownHp: j.ownHp ?? 'hp', msg: j.msg, msgTight: j.msgTight ?? j.msg, msgText: j.msgText, msgEmpty: j.msgEmpty ?? 100, field: j.field ?? null,
    chooseLabel: ch.label ?? null, chooseKind: ch.kind ?? 'gradient', chooseBox: ch.box, signature: sig,
    banners: (j.banners ?? []).map((b) => [b.name ?? 'ability', b.box]), bannerEmpty: j.bannerEmpty ?? 300,
    previewName: j.preview?.name ?? null, previewOwn: j.preview?.own ?? null, previewRows: j.preview?.rows ?? null,
    previewDone: j.preview?.done ? new RegExp(j.preview.done) : null, plates,
    icons: j.icons ?? null, readBoxes: j.readBoxes ?? null, singleLine: j.singleLine ?? null, reader: j.reader ?? {}, sheet: Boolean(j.sheet), hpDuringTurn: Boolean(j.hpDuringTurn), result: j.result ?? null, teamScreen: j.teamScreen ?? null,
  };
}

export function allProfiles(dir) {
  return readdirSync(dir).filter((f) => f.endsWith('.json') && !f.includes('.choose.')).sort().map((f) => loadProfile(join(dir, f)));
}
export function pickProfile(dir, name, aspect) {
  if (name && name !== 'auto') return loadProfile(name.endsWith('.json') ? name : join(dir, `${name}.json`));
  // Two profiles of one shape (broadcast-en and player-zh are both 16:9): the first by name is kept, so a 16:9
  // picture is read as a broadcast unless the player view is asked for by name.
  const all = allProfiles(dir);
  return all.reduce((a, b) => (Math.abs(b.aspect - aspect) < Math.abs(a.aspect - aspect) ? b : a));
}

// Box [x, y, w, h] in the profile's ref pixels -> [x, y, w, h] in frame pixels (inside the content rect and feed).
export function rect(P, f, [bx, by, bw, bh]) {
  const cw = f.cw || f.width, chh = f.ch || f.height;
  const sx = (cw * P.feed[2]) / P.refW, sy = (chh * P.feed[3]) / P.refH;
  return [(f.cx || 0) + Math.trunc(cw * P.feed[0] + bx * sx), (f.cy || 0) + Math.trunc(chh * P.feed[1] + by * sy), Math.max(1, Math.trunc(bw * sx)), Math.max(1, Math.trunc(bh * sy))];
}
const scaleY = (P, f) => ((f.ch || f.height) * P.feed[3]) / P.refH;

// Text strokes: bright pixels (any hue) with a much darker pixel `off` px above or below, counted on a gw×gh grid.
export function textGrid(P, f, b, gw, gh) {
  const [x0, y0, w, h] = rect(P, f, b);
  const off = Math.max(2, Math.trunc(4 * scaleY(P, f)));
  const { data, width, height } = f;
  const acc = new Float64Array(gw * gh);
  const hiAt = (p) => Math.max(data[p], data[p + 1], data[p + 2]);
  for (let y = 0; y < h; y += 2) {
    const yy = y0 + y, cy = Math.trunc((y * gh) / h);
    if (yy - off < 0 || yy + off >= height) continue;
    for (let x = 0; x < w; x += 2) {
      const xx = x0 + x;
      if (xx >= width) break;
      const p = (yy * width + xx) * 3;
      const hi = hiAt(p);
      if (hi > 170 && (hiAt(p - off * width * 3) < hi - 80 || hiAt(p + off * width * 3) < hi - 80)) acc[cy * gw + Math.trunc((x * gw) / w)] += 1;
    }
  }
  return acc;
}

// Shares of red-ground and white-letter pixels in a box (the broadcast's "GAME WIN!" screen), every 3rd pixel.
export function redWhite(P, f, b) {
  const [x0, y0, w, h] = rect(P, f, b);
  const { data, width, height } = f;
  let n = 0, red = 0, white = 0;
  for (let y = y0; y < Math.min(height, y0 + h); y += 3) for (let x = x0; x < Math.min(width, x0 + w); x += 3) {
    const p = (y * width + x) * 3, r = data[p], g = data[p + 1], bl = data[p + 2];
    n++;
    if (r > 60 && r > 2 * Math.max(g, bl)) red++;
    else if (Math.min(r, g, bl) > 200) white++;
  }
  return { red: red / Math.max(1, n), white: white / Math.max(1, n) };
}

// Per-cell mean grey over a 32×8 grid, every 3rd pixel.
export function grayThumb(P, f, b) {
  const [x0, y0, w, h] = rect(P, f, b);
  const gw = 32, gh = 8, acc = new Float64Array(gw * gh), n = new Float64Array(gw * gh);
  const { data, width, height } = f;
  for (let y = 0; y < h; y += 3) {
    const cy = Math.min(gh - 1, Math.trunc((y * gh) / h)), yy = Math.min(height - 1, y0 + y);
    for (let x = 0; x < w; x += 3) {
      const cx = Math.min(gw - 1, Math.trunc((x * gw) / w)), p = (yy * width + Math.min(width - 1, x0 + x)) * 3;
      acc[cy * gw + cx] += (data[p] + data[p + 1] + data[p + 2]) / 3;
      n[cy * gw + cx]++;
    }
  }
  for (let c = 0; c < acc.length; c++) if (n[c]) acc[c] /= n[c];
  return acc;
}

// Vertical-gradient profile of the move panel (2 columns × 150 rows): the button outlines sit at fixed rows.
export function panelSignature(P, f) {
  const [x0, y0, w, h] = rect(P, f, P.chooseBox);
  const gw = 2, gh = 150, acc = new Float64Array(gw * gh), n = new Float64Array(gw * gh);
  const dy = Math.max(1, Math.trunc(2 * scaleY(P, f)));
  const { data, width } = f;
  const gray = (x, y) => { const p = (y * width + x) * 3; return data[p] + data[p + 1] + data[p + 2]; };
  for (let y = 0; y + dy < h; y++) {
    const cy = Math.trunc((y * gh) / h);
    for (let x = 0; x < w; x += 3) {
      const c = cy * gw + Math.trunc((x * gw) / w);
      acc[c] += Math.abs(gray(x0 + x, y0 + y + dy) - gray(x0 + x, y0 + y)) / 3;
      n[c]++;
    }
  }
  for (let c = 0; c < acc.length; c++) acc[c] /= Math.max(1, n[c]);
  return acc;
}

export const chooseFeature = (P, f) => (P.chooseKind === 'strokes' ? textGrid(P, f, P.chooseBox, 32, 4) : panelSignature(P, f));
const sum = (a) => { let s = 0; for (const v of a) s += v; return s; };
export function meanAbs(a, b) {
  if (!a || !b || a.length !== b.length || !a.length) return Infinity;
  let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / a.length;
}
export function pearson(a, b) {
  const n = a.length, ma = sum(a) / n, mb = sum(b) / n;
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb; sab += x * y; saa += x * x; sbb += y * y; }
  return sab / Math.max(1e-9, Math.sqrt(saa * sbb));
}
export function relDiff(a, b) {
  if (a.length !== b.length) return 1;
  let d = 0, ta = 0, tb = 0;
  for (let i = 0; i < a.length; i++) { d += Math.abs(a[i] - b[i]); ta += a[i]; tb += b[i]; }
  return d / Math.max(ta, tb, 1e-9);
}

// A text box (the message box, a pop-up) is read until what was read stands still, then left alone until its strokes
// change. One read is not enough: the game types a message in, a pop-up slides in, and a shared window's picture is
// soft, so a single read can hold half a message or a wrong letter, and the parser votes over the reads of one text.
//   - While the last read held words, the box is read on every sample, until AGREE reads in a row say the same.
//   - Then it rests until its stroke grid differs by more than MOVED from the one it settled on (the second line of
//     a message, the next message at the same place).
//     While it rests it is still read every AGAIN_S: the parser takes reads of one text less than 2.5 s apart as
//     one message or pop-up, so a text that stands must not go unread for longer.
//   - Strokes without words are scenery behind an empty box: looked at again every LOOK_S only.
const AGREE = 3, MOVED = 0.1, LOOK_S = 0.5, AGAIN_S = 2;
// A line that can be part of a text: two CJK characters or three letters in a row. Scenery reads as "1", ":", "As".
const wordy = (s) => /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{2}|\p{L}{3}/u.test(s);
class TextGate {
  constructor(empty) { this.empty = empty; this.total = 0; this.rest(); }
  rest() { Object.assign(this, { key: null, agree: 0, stood: null, words: false, asked: -Infinity }); }
  // The grid to hand back with what was read (`told`), or null: no read on this sample.
  update(g, t, allowed) {
    this.total = sum(g);
    if (this.total < this.empty || !allowed) { this.rest(); return null; }
    if (this.stood && relDiff(g, this.stood) <= MOVED) { if (t - this.asked < AGAIN_S - 1e-6) return null; this.asked = t; return g; }
    this.stood = null;
    if (!this.words && t - this.asked < LOOK_S - 1e-6) return null;
    this.asked = t;
    return g;
  }
  told(g, lines) {
    const key = lines.join('\n');
    this.words = lines.some(wordy);
    this.agree = key === this.key ? this.agree + 1 : 1;
    this.key = key;
    if (this.agree >= AGREE) this.stood = g;
  }
}

// A plate during a turn: its HP number and name both have strokes. The grid of a number that stands still changes by
// under 0.04 between samples and one that moves by more (measured on two broadcasts), so it is read on the sample
// that changed it and the next `STILL_READS`.
const PLATE_HP_STROKES = 30, PLATE_NAME_STROKES = 50, HP_MOVED = 0.04, STILL_READS = 2;
class PlateGate {
  constructor() { this.last = null; this.still = 0; }
  update(hp, nameTotal) {
    if (sum(hp) < PLATE_HP_STROKES || nameTotal < PLATE_NAME_STROKES) { this.last = null; return false; }
    if (!this.last || relDiff(hp, this.last) >= HP_MOVED) { this.last = hp; this.still = 0; return true; }
    return ++this.still <= STILL_READS;
  }
}

// The gate state machine. next(frame, t) returns { choose, t (date of the read), jobs: [[region, rect, digits]], score,
// plates: [[slot, name rect, HP rect]] (HP plates up during a turn; read the name only where the HP box has a number) }.
export class Sampler {
  constructor(P, { fps = 4, stable = 1, msgEmpty, plateReads = 3, plateGap = 0, tightMsg = false } = {}) {
    if (!P.signature) throw new Error(`profile ${P.name} has no choose signature`);
    Object.assign(this, { P, fps, stableSamples: stable, plateReads, plateGap });
    this.msgBox = tightMsg ? P.msgTight : P.msg;
    this.msgGate = new TextGate(msgEmpty ?? P.msgEmpty);
    this.bannerGates = Object.fromEntries(P.banners.map(([name]) => [name, new TextGate(P.bannerEmpty)]));
    this.asked = new Map(); // a read that was asked for -> its gate and the strokes it saw
    this.plateGates = P.hpDuringTurn ? P.plates.filter(([, , hp]) => !hp).map(([slot, b]) => ({ slot, name: b, hp: P.plates.find(([n]) => n === `${slot}_hp`)[1], gate: new PlateGate() })) : [];
    this.thumbs = {};
    this.thumbBoxes = P.previewName && P.previewOwn ? [['preview_name', P.previewName], ['preview_own', P.previewOwn]] : [];
    this.chooseRun = 0; this.runReads = 0; this.lastPlateT = -Infinity; this.chooseSamples = 0;
    this.previewNameSeen = false; this.selectSeen = false;
    this.mean = P.signature.mean; this.threshold = P.signature.threshold; this.minTotal = P.signature.minTotal ?? 0;
  }

  // The lines the message box read. A capture runs over many games: a result line, or the team select screen's own
  // button (`preview.done`, it stands in the message box), means the next team preview is to be looked for. The button
  // also stands in for the player's name, which a video's overlay can cover.
  // What a job of `next` read. The caller hands every job back here, read or not.
  read(job, lines) {
    const a = this.asked.get(job);
    this.asked.delete(job);
    a?.gate.told(a.g, lines);
    if (job[0] === 'msg') this.sawMessage(lines);
  }

  sawMessage(lines) {
    if (!this.thumbBoxes.length) return;
    const select = !!this.P.previewDone && lines.some((l) => this.P.previewDone.test(l.trim()));
    if ((select && !this.selectSeen) || endsGame(lines)) { this.chooseSamples = 0; this.thumbs = {}; this.previewNameSeen = false; }
    this.selectSeen = select;
  }

  // `labelSeen`: for a profile whose choose screen has a label to read (chooseLabel in read.mjs), whether it was there.
  // It decides instead of the score.
  next(f, t, labelSeen) {
    const { P } = this;
    const jobs = [];
    const feat = chooseFeature(P, f);
    const score = sum(feat) >= this.minTotal ? pearson(feat, this.mean) : -1;
    const choose = labelSeen ?? score > this.threshold;
    if (choose) { this.chooseSamples++; this.chooseRun++; } else { this.chooseRun = 0; this.runReads = 0; }
    if (choose && this.chooseRun >= 2 && this.runReads < this.plateReads && t - this.lastPlateT >= this.plateGap) {
      this.runReads++; this.lastPlateT = t;
      for (const [name, b, digits] of P.plates) jobs.push([name, rect(P, f, b), digits]);
      if (P.field) jobs.push(['field', rect(P, f, P.field), false]);
    }
    if (this.asked.size > 64) this.asked.clear(); // reads the caller never handed back
    const ask = (gate, g, job) => { if (g) { this.asked.set(job, { gate, g }); jobs.push(job); } };
    ask(this.msgGate, this.msgGate.update(textGrid(P, f, P.msgText, 64, 8), t, !choose), ['msg', rect(P, f, this.msgBox), false]);
    for (const [name, b] of P.banners) ask(this.bannerGates[name], this.bannerGates[name].update(textGrid(P, f, b, 24, 6), t, !choose), [name, rect(P, f, b), false]);
    if (!choose && this.chooseSamples === 0) {
      for (const [name, b] of this.thumbBoxes) {
        const th = grayThumb(P, f, b);
        const s = this.thumbs[name] ?? { prev: null, stable: 0, last: null };
        s.stable = s.prev && meanAbs(th, s.prev) < 3 ? s.stable + 1 : 0;
        s.prev = th;
        const changed = !s.last || meanAbs(th, s.last) > 6;
        let want = s.stable >= this.stableSamples && changed;
        if (name === 'preview_own') want = want && (this.previewNameSeen || this.selectSeen);
        if (want) { s.last = th; jobs.push([name, rect(P, f, b), false]); }
        this.thumbs[name] = s;
      }
    }
    const plates = [];
    for (const { slot, name, hp, gate } of this.plateGates) {
      if (choose) { gate.last = null; continue; }
      if (gate.update(textGrid(P, f, hp, 16, 4), sum(textGrid(P, f, name, 16, 4)))) plates.push([slot, rect(P, f, name), rect(P, f, hp)]);
    }
    if (P.result && !choose) {
      const { red, white } = redWhite(P, f, P.result.box);
      if (red >= P.result.red && white >= P.result.white) jobs.push(['result', rect(P, f, P.result.box), false]);
    }
    return { choose, score, t: +t.toFixed(2), jobs, plates };
  }
}
