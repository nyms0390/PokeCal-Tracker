// The part of a shared window that holds the game: a guess for it, and the box a person corrects it with.
// An area is { x, y, w, h } in fractions of the shared picture. The first half is pure, so the tests can use it.

const MIN = 0.1; // the smallest area, as a fraction of the picture
const DARK = 40; // a pixel no brighter than this is border, as in the reader (nonBlackBox in track.mjs)
const TITLE_BAR = 0.12; // extra height up to this much of the picture is a title bar, above the game

export const shape = (area, width, height) => ({ width: area.w * width, height: area.h * height });

// Whether `a` is an area at all: it may come from the browser's storage.
export const validArea = (a) => ['x', 'y', 'w', 'h'].every((k) => Number.isFinite(a?.[k])) && a.x >= 0 && a.y >= 0 && a.w >= MIN && a.h >= MIN && a.x + a.w < 1.001 && a.y + a.h < 1.001;

// The size to send the game's picture at. The shape is the screen's own, not the box's, so that a box corrected during
// the capture gives the reader the game undistorted. The width is kept between 1.5 times the narrowest and once the
// widest screen a profile was measured on: a smaller window is drawn larger, so that one enlarged later is read sharper.
const MIN_WIDTH = 1920, MAX_WIDTH = 2360;
export function pictureSize(areaWidth, aspect) {
  const even = (v) => Math.round(v / 2) * 2, width = even(Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, areaWidth)));
  return { width, height: even(width / aspect) };
}

// The part of an RGBA picture inside its black borders. The whole picture while it shows little else (a dark scene).
export function litArea({ data, width, height }) {
  const rows = new Int32Array(height), cols = new Int32Array(width);
  for (let y = 0, p = 0; y < height; y++) for (let x = 0; x < width; x++, p += 4) if (Math.max(data[p], data[p + 1], data[p + 2]) > DARK) { rows[y]++; cols[x]++; }
  const lit = (counts, min) => [counts.findIndex((n) => n >= min), counts.findLastIndex((n) => n >= min) + 1];
  const [y0, y1] = lit(rows, Math.max(2, width / 100)), [x0, x1] = lit(cols, Math.max(2, height / 100));
  const area = { x: x0 / width, y: y0 / height, w: (x1 - x0) / width, h: (y1 - y0) / height };
  return y0 < 0 || x0 < 0 || area.w * area.h < 0.3 ? { x: 0, y: 0, w: 1, h: 1 } : area;
}

// The largest area of the game's shape (`aspect`) inside `lit`. A window a little too tall has a title bar on top;
// anything else is taken from the middle.
export function fitArea({ width, height, aspect, lit = { x: 0, y: 0, w: 1, h: 1 } }) {
  const w = lit.w * width, h = lit.h * height;
  if (w / h > aspect) {
    const gw = (h * aspect) / width;
    return { x: lit.x + (lit.w - gw) / 2, y: lit.y, w: gw, h: lit.h };
  }
  const gh = w / aspect / height, spare = lit.h - gh;
  return { x: lit.x, y: lit.y + (spare <= TITLE_BAR ? spare : spare / 2), w: lit.w, h: gh };
}

// The area after one corner ('nw', 'ne', 'sw', 'se') went to x, y. The opposite corner stays.
export function moveCorner(area, corner, x, y) {
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  let { x: x0, y: y0 } = area, x1 = x0 + area.w, y1 = y0 + area.h;
  if (corner.includes('w')) x0 = clamp(x, 0, x1 - MIN); else x1 = clamp(x, x0 + MIN, 1);
  if (corner.includes('n')) y0 = clamp(y, 0, y1 - MIN); else y1 = clamp(y, y0 + MIN, 1);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

// The screen to offer for a picture: the profile of the nearest shape, and of those the player's own view.
export function nearestProfile(profiles, aspect) {
  const off = (p) => Math.abs(p.aspect - aspect);
  return [...profiles].sort((a, b) => off(a) - off(b) || Number(b.teamScreen) - Number(a.teamScreen))[0] ?? null;
}

// ---------- in the page ----------
const LOOK_WIDTH = 640; // black borders are looked for on a picture this wide

export function guessArea(video, aspect) {
  const { videoWidth: width, videoHeight: height } = video;
  const c = document.createElement('canvas');
  c.width = LOOK_WIDTH; c.height = Math.max(1, Math.round((LOOK_WIDTH * height) / width));
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(video, 0, 0, c.width, c.height);
  return fitArea({ width, height, aspect, lit: litArea(g.getImageData(0, 0, c.width, c.height)) });
}

// Shows `video` whole in `host` with the area's box over it. `onMove(area)` is called for each change a person makes.
export function areaEditor(host, video, area, onMove) {
  const node = (className) => Object.assign(document.createElement('div'), { className });
  const shot = node('area-shot'), box = node('area-box');
  let now = area;
  const place = () => { for (const [k, v] of [['left', now.x], ['top', now.y], ['width', now.w], ['height', now.h]]) box.style[k] = `${v * 100}%`; };
  const set = (next) => { now = next; place(); onMove(now); };
  for (const [corner, name] of [['nw', 'Top left'], ['ne', 'Top right'], ['sw', 'Bottom left'], ['se', 'Bottom right']]) {
    const b = Object.assign(document.createElement('button'), { type: 'button', className: `area-corner ${corner}` });
    b.setAttribute('aria-label', `${name} corner of the game area. Arrow keys move it.`);
    const at = () => ({ x: corner.includes('w') ? now.x : now.x + now.w, y: corner.includes('n') ? now.y : now.y + now.h });
    b.addEventListener('pointerdown', (e) => {
      e.preventDefault(); b.focus(); b.setPointerCapture(e.pointerId);
      const r = shot.getBoundingClientRect(), from = at(), dx = from.x - (e.clientX - r.left) / r.width, dy = from.y - (e.clientY - r.top) / r.height;
      const move = (m) => set(moveCorner(now, corner, (m.clientX - r.left) / r.width + dx, (m.clientY - r.top) / r.height + dy));
      const end = () => { b.removeEventListener('pointermove', move); b.removeEventListener('pointerup', end); b.removeEventListener('pointercancel', end); };
      b.addEventListener('pointermove', move); b.addEventListener('pointerup', end); b.addEventListener('pointercancel', end);
    });
    b.addEventListener('keydown', (e) => {
      const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (!step) return;
      e.preventDefault(); e.stopPropagation(); // the Battle page steps with the arrow keys
      const n = e.shiftKey ? 10 : 1, p = at();
      set(moveCorner(now, corner, p.x + (step[0] * n) / (video.videoWidth || 1), p.y + (step[1] * n) / (video.videoHeight || 1)));
    });
    box.append(b);
  }
  shot.append(video, box);
  host.replaceChildren(shot);
  place();
  return { set(next) { now = next; place(); } };
}

// Shows only the area of `video` in `host`.
export function showArea(host, video, area) {
  const crop = Object.assign(document.createElement('div'), { className: 'area-view' });
  const size = () => {
    const { width, height } = shape(area, video.videoWidth || 16, video.videoHeight || 9);
    crop.style.aspectRatio = `${width} / ${height}`;
    crop.style.setProperty('--shape', width / height);
  };
  video.addEventListener('loadedmetadata', size); video.addEventListener('resize', size); size();
  for (const [k, v] of [['width', 1 / area.w], ['height', 1 / area.h], ['left', -area.x / area.w], ['top', -area.y / area.h]]) video.style[k] = `${v * 100}%`;
  crop.append(video);
  host.replaceChildren(crop);
}
