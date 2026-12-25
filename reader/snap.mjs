// Moving a box of a picture until what it should hold fits best. The lines of a picture and the page's game area give
// a box only roughly; what a screen draws (a team menu's cards, a team sheet's title bars) says where it really stands.
// The best fitting of `boxes`, moved until it fits best: up and down, sideways, then wider or narrower from its middle
// or either side, each within 2% of its width, twice over. It keeps its shape, and stays in the picture unless `inside`
// is false (a box that is the game's own area must; the place of something the picture shows cut off need not). A box
// that fits nearly as well as the moved one stays as it is: it came from the picture's lines, which are exact.
// `middle`: of several places next to each other that fit alike, the middle one instead of the nearest: for a box that
// is only roughly known, where the nearest is the edge of where it fits.
// `coarse`: first the best of the places this many pixels apart, up, down and sideways together, within the same reach.
// For a fit that says little up and down while the box is off sideways (or the other way round), where moving one way
// at a time starts off wrong.
// `stay`: false for a start that is itself only roughly known, which then has no claim to stay.
// `step`: how far apart the places tried are, in pixels. `least`: the fit a box must reach once it has been moved up and
// down and sideways; below it nothing is there to fit and the answer is null, at a fifth of the work.
const FITS = 0.88, ALIKE = 0.03;
export function snap(boxes, fit, { width, height }, { inside = true, middle = false, coarse = 0, step = 1, least = -Infinity, stay = true } = {}) {
  const start = boxes.map((box) => ({ box, fit: fit(box) })).reduce((p, q) => (q.fit > p.fit ? q : p));
  let best = start;
  const reach = Math.round(best.box[2] * 0.02), shape = best.box[2] / best.box[3];
  const out = (box) => inside && (box[0] < 0 || box[1] < 0 || box[0] + box[2] > width || box[1] + box[3] > height);
  if (coarse) {
    const [x, y, w, h] = start.box;
    for (let dy = -reach; dy <= reach; dy += coarse) for (let dx = -reach; dx <= reach; dx += coarse) {
      const box = [x + dx, y + dy, w, h], got = out(box) ? -Infinity : fit(box);
      if (got > best.fit) best = { box, fit: got };
    }
    if (best.fit < least) return null;
  }
  const wider = (side) => ([x, y, w, h], d) => { const nh = Math.round((w + d) / shape); return [x - Math.round(d * side), y - Math.round((nh - h) / 2), w + d, nh]; };
  const moves = [(b, d) => [b[0], b[1] + d, b[2], b[3]], (b, d) => [b[0] + d, b[1], b[2], b[3]], wider(0.5), wider(0), wider(1)];
  for (let round = 0; round < 2; round++) for (const move of moves) {
    const from = best.box, tried = [best];
    if (round === 0 && move === moves[2] && best.fit < least) return null;
    for (let d = -reach; d <= reach; d += step) {
      const box = move(from, d);
      if (!d || out(box)) continue;
      tried.push({ box, fit: fit(box), d: Math.abs(d), at: d });
    }
    // Several places next to each other can fit alike (a border is a few pixels soft): the nearest of them.
    const top = Math.max(...tried.map((t) => t.fit));
    const alike = (t) => t.fit >= top - Math.abs(top) * ALIKE;
    if (middle) {
      // The run of alike places around the best one.
      const row = tried.sort((a, b) => (a.at ?? 0) - (b.at ?? 0)), peak = row.findIndex((t) => t.fit === top);
      let a = peak, b = peak;
      while (a > 0 && alike(row[a - 1])) a--;
      while (b < row.length - 1 && alike(row[b + 1])) b++;
      best = row[Math.round((a + b) / 2)];
    } else best = tried.filter(alike).sort((a, b) => (a.d ?? 0) - (b.d ?? 0))[0];
  }
  return stay && start.fit >= best.fit * FITS ? start.box : best.box;
}
