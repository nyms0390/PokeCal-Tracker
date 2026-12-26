// Finds the game in a picture that holds more than the game: a window with a title bar or a browser's bars, a video
// inside a web page, a whole screen. Two steps, because neither is enough alone:
//   1. candidates(): rectangles of a known game shape whose sides lie on straight lines of the picture (or on its
//      edges). Lines alone cannot tell the game from a bar's own line or from a panel inside the game.
//   2. reads(): what a profile reads in a candidate, at the places the game draws its HP, its names and the word on
//      the choose screen. The candidate and profile that read are the game and its screen (locate()).
//      Your own team menu (team-screen.mjs), opened before a battle, tells it too, by its tabs and cards, and so does
//      a broadcast's open team sheet (sheet.mjs).
// Until one of these shows there is nothing to read, and locate() gives its best guess from the lines.
// Frames are { data: packed RGB, width, height }; boxes are [x, y, w, h] in the frame's pixels.
import { regionLines, labelReads } from './read.mjs';
import { BORDERED, menuAt, menuFit, readTeamTab, teamArea, teamTab } from './team-screen.mjs';
import { snap } from './snap.mjs';
import { readSheet, sheetAt, sheetFit } from './sheet.mjs';

const LOOK_WIDTH = 960; // lines are looked for on a picture this wide
const STEP = 5; // two neighbours this far apart in brightness lie on different sides of a line
const LINE = 0.6; // a side is a line when this much of it changes
const LONG = 0.25; // a line worth trying runs this much of the picture without a break
const SMALLEST = 0.4; // of the picture's width: a game smaller than this is not looked for
const SHAPE = 0.01; // how close a picture's shape must be to a game's to be the game itself
const PAGE = 0.6; // of the picture's width: a rectangle with a line on every side and this wide is a video in a page
const CUT = 0.1; // a picture this near to a game's shape may be the game with a thin bar on one side
const INNER = 3; // rectangles inside others that are read: on the made-up layouts the game was among the first three but on a busy background, and each costs a reading on every look that reads nothing
const NEAR = 0.03; // a picture this close to a game's shape is tried, and guessed, as the game itself: the reader reads it so

// The picture `width` wide, as brightness (the largest of red, green, blue).
function shrink(frame, width) {
  const W = Math.min(width, frame.width), k = frame.width / W, H = Math.max(1, Math.round(frame.height / k));
  const L = new Uint8Array(W * H), { data } = frame;
  for (let y = 0; y < H; y++) {
    const sy = Math.min(frame.height - 1, Math.floor((y + 0.5) * (frame.height / H)));
    for (let x = 0; x < W; x++) {
      const p = (sy * frame.width + Math.min(frame.width - 1, Math.floor((x + 0.5) * k))) * 3;
      L[y * W + x] = Math.max(data[p], data[p + 1], data[p + 2]);
    }
  }
  return { L, W, H, kx: frame.width / W, ky: frame.height / H };
}

// Every rectangle of one of the shapes (`ratios`, width by height) with a line or the picture's edge on each side.
// -> [{ box, ratio, sides: [left, top, right, bottom], lines, edges }], sides as the part of each that changes, -1 for
// the picture's own edge; `lines` and `edges` count them.
export const candidates = (frame, ratios, { width = LOOK_WIDTH, inner = false } = {}) => rectangles(frame, ratios, straight(frame, width), inner);
// The sides of the likeliest rectangles, upright (`x`) and level (`y`), in fractions of the picture's width and height:
// what a person's own box is held to while they drag it (ui/public/game-area.js), and what a box kept from an earlier
// share has to lie on. Every long line of the picture would be hundreds on a real one (a stage's stripes, a page's
// rows); these are the few that some game-shaped rectangle ends on.
function sidesOf(list, { width, height }) {
  const some = (values) => [...new Set(values.map((v) => +v.toFixed(4)))].filter((v) => v > 0 && v < 1).sort((a, b) => a - b);
  return { x: some(list.flatMap(({ box: [x, , w] }) => [x / width, (x + w) / width])), y: some(list.flatMap(({ box: [, y, , h] }) => [y / height, (y + h) / height])) };
}
function straight(frame, width) {
  const { L, W, H, kx, ky } = shrink(frame, width);
  const dv = (x, y) => Math.abs(L[y * W + x] - L[y * W + x - 1]) >= STEP, dh = (x, y) => Math.abs(L[y * W + x] - L[(y - 1) * W + x]) >= STEP;
  // How much of a line changes: counted once, then any stretch of it is two look-ups.
  const V = new Int32Array((H + 1) * W), Hz = new Int32Array(H * (W + 1));
  for (let x = 1; x < W; x++) for (let y = 0; y < H; y++) V[(y + 1) * W + x] = V[y * W + x] + (dv(x, y) ? 1 : 0);
  for (let y = 1; y < H; y++) for (let x = 0; x < W; x++) Hz[y * (W + 1) + x + 1] = Hz[y * (W + 1) + x] + (dh(x, y) ? 1 : 0);
  const vline = (x, y0, y1) => (x <= 0 || x >= W || y1 <= y0 ? 0 : (V[y1 * W + x] - V[y0 * W + x]) / (y1 - y0));
  const hline = (y, x0, x1) => (y <= 0 || y >= H || x1 <= x0 ? 0 : (Hz[y * (W + 1) + x1] - Hz[y * (W + 1) + x0]) / (x1 - x0));
  // The longest stretch of each column and row that mostly changes: where it starts and ends. Short gaps are bridged
  // (a dark part of the game's edge beside a dark page).
  const stretch = (changes, n) => {
    const gap = Math.max(4, Math.round(n * 0.02));
    let best = [0, 0], from = -1, last = -1, count = 0;
    const close = () => { if (from >= 0 && count >= (last - from + 1) * 0.5 && last - from > best[1] - best[0]) best = [from, last + 1]; };
    for (let i = 0; i < n; i++) {
      if (!changes(i)) continue;
      if (from < 0 || i - last > gap) { close(); from = i; count = 0; }
      last = i; count++;
    }
    close();
    return best;
  };
  const peaks = (score, n) => { const at = []; for (let i = 1; i < n; i++) if (score[i] > 0 && score[i] >= score[i - 1] && score[i] >= (score[i + 1] ?? 0)) at.push(i); return at; };
  const cols = new Float32Array(W + 1), rows = new Float32Array(H + 1), ends = { x: new Map(), y: new Map() };
  for (let x = 1; x < W; x++) { const e = stretch((y) => dv(x, y), H); if (e[1] - e[0] >= LONG * H) { cols[x] = e[1] - e[0]; ends.x.set(x, e); } }
  for (let y = 1; y < H; y++) { const e = stretch((x) => dh(x, y), W); if (e[1] - e[0] >= LONG * W) { rows[y] = e[1] - e[0]; ends.y.set(y, e); } }
  return { W, H, kx, ky, vline, hline, ends, X: [0, ...peaks(cols, W), W], Y: [0, ...peaks(rows, H), H] };
}
function rectangles(frame, ratios, { W, H, kx, ky, vline, hline, ends, X, Y }, inner) {
  const out = [];
  const near = (line, at, a, b) => Math.max(line(at, a, b), line(at - 1, a, b), line(at + 1, a, b));
  // `pair`: found from two opposite lines that are as long as the shape asks, when neither of the other two shows.
  const take = (ratio, x0, y0, x1, y1, pair = null) => {
    if (x0 < 0 || y0 < 0 || x1 > W || y1 > H || x1 - x0 < SMALLEST * W) return;
    const sides = [x0 === 0 ? -1 : near(vline, x0, y0, y1), y0 === 0 ? -1 : near(hline, y0, x0, x1), x1 >= W ? -1 : near(vline, x1, y0, y1), y1 >= H ? -1 : near(hline, y1, x0, x1)];
    const lines = sides.filter((v) => v >= LINE).length, edges = sides.filter((v) => v < 0).length;
    // Three sides and the shape give the fourth, which may then be too dark to show (a night scene on a dark page).
    // Next to an edge of the picture every other side has to be a line.
    const opposite = pair === 'x' ? sides[0] >= LINE && sides[2] >= LINE : pair === 'y' ? sides[1] >= LINE && sides[3] >= LINE : false;
    if (!opposite && (lines + edges < 3 || (lines + edges === 3 && edges))) return;
    // With no line at all it is the whole picture, which is the game only when it has the game's shape.
    if (!lines && Math.abs(frame.width / frame.height / ratio - 1) > SHAPE) return;
    out.push({ box: [Math.round(x0 * kx), Math.round(y0 * ky), Math.round((x1 - x0) * kx), Math.round((y1 - y0) * ky)], ratio, sides: sides.map((v) => +v.toFixed(2)), lines, edges, q: [x0, y0, x1, y1] });
  };
  for (const ratio of ratios) {
    const squash = ratio * (ky / kx); // the shape in the shrunk picture, which is not shrunk alike both ways
    for (const x0 of X) for (const x1 of X) {
      const h = Math.round((x1 - x0) / squash);
      if (x1 - x0 < SMALLEST * W || h > H + 1) continue;
      for (const y of Y) { take(ratio, x0, y, x1, y + h > H ? H + (y + h - H > 1) : y + h); take(ratio, x0, y - h, x1, y); }
      for (const x of [x0, x1]) {
        const e = ends.x.get(x);
        if (e && Math.abs(e[1] - e[0] - h) <= Math.max(2, h * 0.03)) { take(ratio, x0, e[0], x1, e[0] + h, 'x'); take(ratio, x0, e[1] - h, x1, e[1], 'x'); }
      }
    }
    for (const y0 of Y) for (const y1 of Y) {
      const w = Math.round((y1 - y0) * squash);
      if (w < SMALLEST * W || w > W + 1) continue;
      for (const x of X) { take(ratio, x, y0, x + w > W ? W + (x + w - W > 1) : x + w, y1); take(ratio, x - w, y0, x, y1); }
      for (const y of [y0, y1]) {
        const e = ends.y.get(y);
        if (e && Math.abs(e[1] - e[0] - w) <= Math.max(2, w * 0.03)) { take(ratio, e[0], y0, e[0] + w, y1, 'y'); take(ratio, e[1] - w, y0, e[1], y1, 'y'); }
      }
    }
  }
  // One of each: lines two pixels apart give the same rectangle twice. One that lies inside another with as many
  // sides found is a panel of the game, or the game without its border, and by its lines never the game. Unless it is
  // the game itself, shown smaller inside a video (a streamer's layout around it): `inner` marks these, likeliest
  // first, for locate() to read when nothing reads in the others.
  const sure = (c) => c.lines + c.edges;
  const inside = (c, d) => c !== d && c.q[0] >= d.q[0] - 2 && c.q[1] >= d.q[1] - 2 && c.q[2] <= d.q[2] + 2 && c.q[3] <= d.q[3] + 2 && sure(d) >= sure(c) && d.lines >= c.lines;
  const alike = (c, k) => k.ratio === c.ratio && k.q.every((v, i) => Math.abs(v - c.q[i]) <= 3);
  const kept = [], within = [];
  for (const c of out.sort((a, b) => sure(b) - sure(a) || b.lines - a.lines || b.box[2] - a.box[2])) {
    if (kept.some((k) => alike(c, k))) continue;
    if (kept.some((k) => inside(c, k))) { if (c.lines === 4 && !within.some((k) => alike(c, k))) within.push(c); } else kept.push(c);
  }
  const outer = kept.filter((c) => !kept.some((d) => inside(c, d)));
  const bare = ({ q, ...c }) => c;
  return inner ? [...outer.map(bare), ...byLikelihood(within).map((c) => ({ ...bare(c), inner: true }))] : outer.map(bare);
}

// The order to try and to trust candidates in while nothing can be read: by how much of their sides is a line. The
// game's own edge runs its whole length; a line inside the game, or a bar's, that happens to fit runs part of it.
// The picture's edge counts as a likely side, no more.
const EDGE = 0.85;
export function byLikelihood(list, edge = EDGE) {
  const worth = (c) => c.sides.reduce((sum, v) => sum + (v < 0 ? edge : v), 0);
  return [...list].sort((a, b) => worth(b) - worth(a) || b.box[2] * b.box[3] - a.box[2] * a.box[3]);
}

// ---------- reading a candidate ----------
const READ_WIDTH = [1920, 2360]; // the game is read at a width in this range, as the page sends it (ui/public/game-area.js)
// "100%"; "177/177", or its slash read as a digit. A broadcast shows either on both sides, by the tournament.
const HP = { pct: /^\d{1,3}\s?%$/, hp: /^(\d{1,3}\s?\/\s?\d{1,3}|\d{5,7})$/, either: /^(\d{1,3}\s?%|\d{1,3}\s?\/\s?\d{1,3}|\d{5,7})$/ };
const SCRIPT = { 'zh-TW': /[\u3400-\u9fff]/g, en: /[A-Za-z]/g };

// One box of the game (in the profile's own pixels) cut out of the candidate, at the size the reader reads it.
function cut(frame, [bx, by, bw, bh], P, box) {
  const scale = Math.max(READ_WIDTH[0], Math.min(READ_WIDTH[1], box[2])) / P.refW;
  const w = Math.max(4, Math.round(bw * scale)), h = Math.max(4, Math.round(bh * scale));
  const sx = box[2] / P.refW, sy = box[3] / P.refH, x0 = box[0] + bx * sx, y0 = box[1] + by * sy, fx = (bw * sx) / w, fy = (bh * sy) / h;
  const data = new Uint8Array(w * h * 3), src = frame.data, { width, height } = frame;
  const at = (x, y, c) => (x < 0 || y < 0 || x >= width || y >= height ? 0 : src[(y * width + x) * 3 + c]);
  for (let j = 0; j < h; j++) {
    const yf = y0 + (j + 0.5) * fy - 0.5, ya = Math.floor(yf), dy = yf - ya;
    for (let i = 0; i < w; i++) {
      const xf = x0 + (i + 0.5) * fx - 0.5, xa = Math.floor(xf), dx = xf - xa, q = (j * w + i) * 3;
      for (let c = 0; c < 3; c++) data[q + c] = (at(xa, ya, c) * (1 - dx) + at(xa + 1, ya, c) * dx) * (1 - dy) + (at(xa, ya + 1, c) * (1 - dx) + at(xa + 1, ya + 1, c) * dx) * dy;
    }
  }
  return { data, width: w, height: h };
}

const inBox = (frame, [cx, cy, cw, ch]) => ({ ...frame, cx, cy, cw, ch });

// What profile `P` reads in `box`: 2 points for the choose screen's word, 1 for each HP in its place and form, half a
// point for each name in the profile's script. -> { points, label, hp, names, sure }
// Your own team menu, where the profile has it, is enough too (`menu`); locate() takes its box by other rules. So is an
// open team sheet on a broadcast (`sheet`).
// The HP is read first, and the rest only where two of them stand: most candidates end there.
export const reads = async (rec, P, frame, box) => teamShown(P, frame, box) ?? battleReads(rec, P, frame, box);
function teamShown(P, frame, box) {
  const seen = { points: 4, label: false, hp: 0, names: 0, sure: true };
  if (P.teamScreen) {
    // inPlace: the menu stands where this box has it, to the tabs' few pixels. Found only a little off, it says which
    // screen this is and is read where it stands, but not where the game is.
    const where = teamArea(P, inBox(frame, box)), menu = menuAt(where);
    // off: how far from there it stands, of its width.
    if (menu) return { ...seen, menu: true, inPlace: Boolean(teamTab(where)), off: Math.max(Math.abs(menu.area.cx - where.cx), Math.abs(menu.area.cy - where.cy)) / where.cw };
  }
  return P.sheet && sheetAt(inBox(frame, box)) ? { ...seen, sheet: true } : null;
}
async function battleReads(rec, P, frame, box) {
  const lines = (name, b) => { const g = cut(frame, b, P, box); return regionLines({ singleLine: P.singleLine }, g, name, [0, 0, g.width, g.height]); };
  const read = async (jobs) => {
    const all = jobs.flatMap(([, ls]) => ls);
    const res = all.length ? await rec.read(all, { widen: P.reader?.widen ?? 1 }) : [];
    let n = 0;
    return jobs.map(([kind, ls]) => [kind, res.slice(n, n += ls.length)]);
  };
  const plates = (hp) => P.plates.filter(([, , isHp]) => isHp === hp);
  let hp = 0, names = 0, label = false;
  for (const [kind, got] of await read(plates(true).map(([name, b]) => [P.ownHp === 'pct' ? 'either' : name.startsWith('you') ? 'hp' : 'pct', lines(name, b)]))) {
    if (got.some((o) => o.conf >= 0.7 && HP[kind].test(o.text.trim()))) hp++;
  }
  if (hp >= 2) {
    const jobs = plates(false).map(([name, b]) => ['name', lines(name, P.readBoxes?.[name] ?? b)]);
    if (P.chooseLabel) jobs.push(['label', lines('choose_label', P.chooseLabel.box)]);
    const enough = P.language === 'en' ? 3 : 2;
    for (const [kind, got] of await read(jobs)) {
      if (kind === 'label') label = got.some((o) => labelReads(o.text, P.chooseLabel.text));
      else if (got.some((o) => o.conf >= 0.8 && (o.text.match(SCRIPT[P.language] ?? /\S/g) ?? []).length >= enough)) names++;
    }
  }
  // Names prove nothing (subtitles and a page's own text are in the same script), and two numbers can stand in two
  // HP places of a box that is a tenth off.
  return { points: (label ? 2 : 0) + hp + names / 2, label, hp, names, sure: hp >= 3 || (label && hp >= 2) };
}

// The game in `frame`: which box and which of `profiles` read. `also`: boxes to try besides the ones found (the box in
// use, one set by hand), `first`: the name of the profile to prefer among equals.
// -> { found: { box, profile, points, menu?, sheet? } | null, guess: { box, ratio } | null, lines: { x, y } }
// `lines`: the sides of the likeliest rectangles, in fractions of the picture's width and height (sidesOf).
// `found` is what could be read; `guess` is the likeliest rectangle by its lines alone, for when nothing can.
export async function locate({ rec, profiles, frame, also = [], first = null, limit = 6 }) {
  const ratios = [...new Set(profiles.map((p) => p.aspect))];
  const grid = straight(frame, LOOK_WIDTH), lined = rectangles(frame, ratios, grid, true);
  const found = byLikelihood(lined.filter((c) => !c.inner));
  const whole = wholePicture(frame, ratios), fits = ratios.flatMap((ratio) => largest(frame, ratio).map((box) => ({ box, ratio })));
  // A picture of a game's shape is the game until something reads elsewhere: its lines are then the game's own panels.
  // Unless the likeliest rectangle is the picture less a bar (three of its sides are the picture's own edges), or a
  // video in a page: a line on every side and most of the picture's width, which a broadcast's panels do not have.
  const pick = (c) => c && { box: c.box, ratio: c.ratio };
  const outer = found[0] && (found[0].edges >= 3 || (found[0].lines === 4 && found[0].box[2] >= PAGE * frame.width));
  const guess = pick(whole && !outer ? whole : found[0] ?? fits[0]) ?? null;
  const tries = [];
  for (const box of also) for (const ratio of ratios) if (Math.abs(box[2] / box[3] / ratio - 1) < 0.05) tries.push({ box, ratio });
  const same = (a, b) => a.ratio === b.ratio && a.box.every((v, i) => Math.abs(v - b.box[i]) <= 2);
  // The whole picture first when it has a game's shape; last the largest area of each shape in it, which no line gives
  // when the picture is the game cut a little short.
  for (const c of [...(whole ? [whole] : []), ...found.slice(0, limit), ...fits]) if (!tries.some((t) => same(t, c))) tries.push(c);
  // Then the rectangles inside those: the game shown smaller inside a video, with a streamer's layout around it. Only
  // what reads there can tell it from a panel, so they are never the guess, and are read only when nothing read above.
  const within = lined.filter((c) => c.inner && !tries.some((t) => same(t, c))).slice(0, INNER);
  const lines = sidesOf([...found.slice(0, limit), ...within], frame);
  // The likeliest by its lines stays unless another reads clearly more, or more of the HP: a border just inside the game's edge reads
  // as well as the game, give or take a name.
  let best = null;
  // A team menu or sheet first: it is told by colours alone, no battle shows beside it, and its tabs can be up for only a
  // second or two each, so nothing is read before it is known. A sheet's box is
  // moved until its title bars fit, as the menu's is.
  const shown = [...tries, ...within].flatMap((c) => profiles.filter((p) => p.aspect === c.ratio).map((P) => ({ ...c, P, r: teamShown(P, frame, c.box) })));
  const menu = menuBox(shown.filter(({ r }) => r?.menu).map(({ r, ...c }) => ({ ...c, points: r.points, inPlace: r.inPlace, off: r.off })), frame);
  if (menu) return { found: menu, guess, lines };
  const sheets = shown.filter(({ r }) => r?.sheet), [sheet] = sheets;
  if (sheet) return { found: { box: sheetBox(sheets.map((c) => c.box), frame), profile: sheet.P.name, points: sheet.r.points, sheet: true }, guess, lines };
  for (const c of tries) {
    for (const P of profiles.filter((p) => p.aspect === c.ratio).sort((a, b) => (b.name === first) - (a.name === first))) {
      const r = await battleReads(rec, P, frame, c.box);
      if (r.sure && (!best || r.points > best.points + 1 || r.hp > best.hp)) best = { box: c.box, profile: P.name, points: r.points, hp: r.hp };
      if (r.hp >= 4) break; // no other screen has its HP in these four places
    }
    // Nothing reads better than every HP in its place. A box that reads fewer is kept (the box in use comes first)
    // unless another reads clearly more: it may be a little off, with half its HP outside their places.
    if (best?.hp >= 4) break;
  }
  // Inside the others the game is looked for until one box reads every HP: a box around the game can have three of
  // the game's numbers in its own HP places (a broadcast's, at some sizes). The looks this adds reading to are the ones
  // after the game was read, which come every few seconds.
  if (!(best?.hp >= 4)) {
    for (const c of within) {
      for (const P of profiles.filter((p) => p.aspect === c.ratio).sort((a, b) => (b.name === first) - (a.name === first))) {
        const r = await battleReads(rec, P, frame, c.box);
        if (r.sure && (!best || r.points > best.points + 1 || r.hp > best.hp)) best = { box: c.box, profile: P.name, points: r.points, hp: r.hp };
      }
      if (best?.hp >= 4) break;
    }
  }
  if (best) delete best.hp;
  return { found: best, guess, lines };
}

// The team the picture shows where locate() found the game: a tab of your own team menu or a broadcast's team sheet, as
// the reader writes them to ocr.jsonl. -> { teamScreen } | { sheet } | null
// library: () => the icon library or null, asked for only when a team menu is read (its cards' pictures name the forms).
export async function teamIn(rec, profiles, frame, found, { library = () => null } = {}) {
  const P = found && profiles.find((p) => p.name === found.profile);
  if (found?.menu) {
    const menu = menuAt(teamArea(P, inBox(frame, found.box)));
    return menu ? { teamScreen: await readTeamTab(rec, menu.area, menu.tab, { library: P.icons ? await library() : null }) } : null;
  }
  if (found?.sheet) {
    const sheet = sheetAt(inBox(frame, found.box));
    return sheet ? { sheet: await readSheet(rec, sheet.area, sheet.side) } : null;
  }
  return null;
}

// The team menu says which screen it is, but its box only roughly: its colours still match in a box a few percent off,
// where its text no longer reads. So the menu's own place is settled first, once for every screen that showed it: the
// likeliest is moved until the cards' borders fit. The game's box follows from where a screen has its menu, which also
// finds a box no line gives (a window whose own border is a few pixels wide).
// The iPad's menu is the Switch's in the middle of a taller screen, so there both screens show it, at one place: then
// the taller is the game. How well each one's box fitted does not count, since the menu they show is the same.
// Another screen can have the tabs' and cards' colours by chance: no border stands where a card's should there (BORDERED).
const SAME_PLACE = 0.002; // of the menu's width: boxes whose menus stand this close show one menu
// The order of two screens that show one menu: the taller first, unless the menu fills the other and a line runs along
// its top and its bottom. The taller screen's own background goes on above and below its menu; a line there is where
// the game ends, with a page or a streamer's layout beyond it.
function screenFirst(a, b, frame) {
  const whole = (m) => m.P.teamScreen[2] === m.P.refW && m.P.teamScreen[3] === m.P.refH;
  const ends = (m) => whole(m) && lineAcross(frame, m.box[1], m.box) >= LINE && lineAcross(frame, m.box[1] + m.box[3], m.box) >= LINE;
  return ends(b) - ends(a) || a.ratio - b.ratio;
}
// How much of a box's width changes across row `y`: the brightness a few pixels above against a few below. The
// picture's own edge is a line.
function lineAcross(frame, y, [x, , w]) {
  const d = Math.max(2, Math.round(frame.width / LOOK_WIDTH) + 1);
  if (y - d < 0 || y + d >= frame.height) return 1;
  const lum = (px, py) => { const p = (py * frame.width + px) * 3; return Math.max(frame.data[p], frame.data[p + 1], frame.data[p + 2]); };
  let n = 0, all = 0;
  for (let px = Math.max(0, x); px < Math.min(frame.width, x + w); px += 2, all++) if (Math.abs(lum(px, y - d) - lum(px, y + d)) >= 2 * STEP) n++;
  return all ? n / all : 0;
}
const STRAY = 0.03; // a screen whose box was this far (of its width) from the one that follows did not show this menu
// A menu that no box has in its place moves none: a video can show the menu off its place while its battles stand right
// (2026-12-26: the menu 13 px lower, the battle screen not), so the likeliest box that showed it stays as it is.
function menuBox(all, frame) {
  if (!all.length) return null;
  const menus = all.filter((m) => m.inPlace);
  // Of those, the box that has it nearest its place; among boxes that have it equally near, the screen as below.
  if (!menus.length) {
    const nearest = Math.min(...all.map((m) => m.off));
    const { box, P, points } = all.filter((m) => m.off <= nearest + SAME_PLACE).sort((a, b) => screenFirst(a, b, frame))[0];
    return { box, profile: P.name, points, menu: true };
  }
  const place = ({ P, box }) => { const { cx, cy, cw, ch } = teamArea(P, inBox(frame, box)); return [cx, cy, cw, ch]; };
  const [x, y, w] = snap(menus.map(place), (box) => menuFit(inBox(frame, box)), frame);
  if (menuFit(inBox(frame, [x, y, w, Math.round((w * 9) / 16)])) < BORDERED) return null;
  const games = [];
  for (const m of menus) {
    const [mx, my, mw] = m.P.teamScreen, k = w / mw, gw = Math.min(frame.width, Math.round(m.P.refW * k)), gh = Math.min(frame.height, Math.round(gw / m.ratio));
    // A pixel or two over the picture's edge is rounding.
    const box = [Math.max(0, Math.min(frame.width - gw, Math.round(x - mx * k))), Math.max(0, Math.min(frame.height - gh, Math.round(y - my * k))), gw, gh];
    if (box.every((v, i) => Math.abs(v - m.box[i]) <= STRAY * gw)) games.push({ ...m, box });
  }
  const { box, P, points } = games.sort((a, b) => screenFirst(a, b, frame))[0] ?? menus[0];
  return { box, profile: P.name, points, menu: true };
}
const sheetBox = (boxes, frame) => snap(boxes, (box) => { const f = inBox(frame, box); return Math.max(sheetFit(f, 'right'), sheetFit(f, 'left')); }, frame);
// The whole picture as the game, when it has nearly one of the shapes.
function wholePicture(frame, ratios) {
  const shape = frame.width / frame.height, ratio = [...ratios].sort((a, b) => Math.abs(shape / a - 1) - Math.abs(shape / b - 1))[0];
  return ratio && Math.abs(shape / ratio - 1) <= NEAR ? { box: [0, 0, frame.width, frame.height], ratio } : null;
}
// The largest area of a shape in the picture: in its middle, and, for a picture near that shape (the game with a thin
// bar on one side that shows no line), against each end. A game with a strip cut off is not tried: its box would
// reach outside the picture, which the page's areas cannot say.
function largest(frame, ratio) {
  const { width: W, height: H } = frame, w = Math.min(W, Math.round(H * ratio)), h = Math.min(H, Math.round(w / ratio));
  const out = [[Math.round((W - w) / 2), Math.round((H - h) / 2), w, h]];
  if (Math.abs(W / H / ratio - 1) <= CUT && (W - w > 2 || H - h > 2)) out.push([0, 0, w, h], [W - w, H - h, w, h]);
  return out;
}

// ---------- pictures and areas as the page sends them ----------
// A JPEG's width and height, from its frame header; null when it has none.
export function jpegSize(b) {
  for (let p = 2; p + 9 < b.length && b[p] === 0xff;) {
    if (b[p + 1] === 0xff) { p++; continue; } // a fill byte before a marker
    const marker = b[p + 1];
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { height: b.readUInt16BE(p + 5), width: b.readUInt16BE(p + 7) };
    p += 2 + b.readUInt16BE(p + 2);
  }
  return null;
}
// An area is { x, y, w, h } in fractions of the picture; a box is [x, y, w, h] in its pixels.
export const areaToBox = (a, { width, height }) => [a.x * width, a.y * height, a.w * width, a.h * height].map(Math.round);
export const boxToArea = ([x, y, w, h], { width, height }) => ({ x: x / width, y: y / height, w: w / width, h: h / height });

// Which of `profiles`, all of one shape, a video shows, when its pictures are the game itself: the first profile that
// reads `need` of the pictures. `pictures` yields frames; `read(P, frame)` says what P reads in one (reads(), above).
// null when the pictures end before any profile has read that many.
export async function profileByReading(profiles, pictures, read, { need = 2 } = {}) {
  const seen = new Map(profiles.map((P) => [P.name, 0]));
  for await (const frame of pictures) {
    let best = null;
    for (const P of profiles) { const r = await read(P, frame); if (r.sure && (!best || r.points > best.points)) best = { P, points: r.points }; }
    if (best) { seen.set(best.P.name, seen.get(best.P.name) + 1); if (seen.get(best.P.name) >= need) return best.P; }
  }
  return null;
}
