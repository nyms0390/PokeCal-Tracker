// The game's own team sheet (team menu, zh-TW): six cards in 2 × 3 under two tabs. 能力 shows each
// Pokémon's species, ability, item and four moves; 狀態 shows its six stats, the stat points after each, and the
// nature as a pink ▲ / blue ▼ after the raised and lowered stat. Open both tabs for a few seconds at the start of
// a recording or a live run and the reader reads them; parse.mjs makes your team paste from them (own-team.mjs).
//   const menu = menuAt(teamArea(P, f));      // { area, tab: 'ability' | 'status' } | null
//   const read = await readTeamTab(rec, menu.area, menu.tab);
//     ability: { tab, mons: [{ species, ability, item, moves: [4] }] }   (text as read)
//     status:  { tab, mons: [{ stats: { hp: { value, sp }, … }, up, down }] }   (value, sp as read; up/down: stat keys or null)
//   With an icon library (reader/icons.mjs) a card of either tab also has `icon: { species, shiny, score, margin }`, the
//   Pokémon its picture shows, when the matcher is sure of it: the picture tells forms apart that share their name
//   (米立龍 is each of Tatsugiri's three).
// Measured on 1280×720 frames of one commentary video (Switch) and on one iPad recording (2360×1640). The game draws
// this menu as a 16:9 picture on both; on the iPad it stands in the middle of the taller screen, and the profile's
// `teamScreen` box says where. Frames are { data: packed RGB, width, height } plus an optional content rect (cx, cy,
// cw, ch), as in gates.mjs: here the rect is that 16:9 picture (teamArea).
import { rect } from './gates.mjs';
import { cropRGB, splitLines, stretchContrast } from './lines.mjs';
import { matchIcon } from './icons.mjs';
import { snap } from './snap.mjs';

export const TEAM_SCREEN = {
  ref: [1280, 720],
  cols: [125, 659],
  rows: [183, 328, 473],
  // The tab bar: the open tab is lime, the other lavender.
  tabs: { ability: [440, 140, 40, 20], status: [780, 140, 40, 20] },
  // Inside a card, from its origin.
  ability: { species: [50, 3, 150, 28], ability: [55, 35, 170, 26], item: [55, 68, 200, 26],
    move1: [328, 6, 160, 26], move2: [328, 36, 160, 26], move3: [328, 66, 160, 26], move4: [328, 96, 160, 26] },
  statRows: [35, 65, 97],
  // [column, row] of each stat; the value, stat point and arrow boxes per column ([x, w]).
  stats: { hp: [0, 0], atk: [0, 1], def: [0, 2], spa: [1, 0], spd: [1, 1], spe: [1, 2] },
  value: [[136, 44], [372, 44]], sp: [[206, 40], [436, 44]], arrow: [[88, 26], [324, 26]],
  // The Pokémon's picture over the card's top left corner: [x, y, drawn size]. Measured on one iPad recording
  // (2026-12-25): all six of a team matched there, scoring 9 to 21 and 13 or more ahead of the next Pokémon.
  icon: [4, -18, 48],
  // A plain patch of each card's body, left of the item icon.
  body: [8, 100, 16, 16],
  // Straight parts of a card's border, from its origin: [x, y, length, 'v' or 'h', 1 when the card is right of or below
  // it, -1 when left of or above it].
  border: [[0, 60, 50, 'v', 1], [497, 20, 60, 'v', -1], [330, 0, 140, 'h', 1], [30, 126, 400, 'h', -1]],
};
// Between the two captures' colours: lime 174,231,0 and lavender 146,160,230 on the Switch stills, 193,235,30 and
// 154,163,221 in the iPad recording, which is paler throughout.
const LIME = [184, 233, 15], LAVENDER = [150, 161, 225];
// Colour distance (sum over R, G, B) the tabs may be from theirs: measured at most 30 on either capture.
const TAB_MAX = 75;
// The arrows: how many pixels in the box are clearly red over green (▲, pink) or green over red (▼, blue). Measured
// at 1280×720: arrows 36–128 pixels; no arrow at most 8 on the Switch stills and a video made of them, 25 on the iPad.
const UP_RG = 25, DOWN_GR = 20, ARROW_MIN = 30;

function toFrame(f, [x, y, w, h]) {
  const cw = f.cw || f.width, ch = f.ch || f.height;
  const sx = cw / TEAM_SCREEN.ref[0], sy = ch / TEAM_SCREEN.ref[1];
  return [(f.cx || 0) + Math.round(x * sx), (f.cy || 0) + Math.round(y * sy), Math.max(1, Math.round(w * sx)), Math.max(1, Math.round(h * sy))];
}
function meanColour(f, box) {
  const [x, y, w, h] = toFrame(f, box);
  let r = 0, g = 0, b = 0, n = 0;
  for (let j = Math.max(0, y); j < Math.min(f.height, y + h); j++) for (let i = Math.max(0, x); i < Math.min(f.width, x + w); i++) {
    const p = (j * f.width + i) * 3;
    r += f.data[p]; g += f.data[p + 1]; b += f.data[p + 2]; n++;
  }
  return n ? [r / n, g / n, b / n] : [0, 0, 0];
}
const dist = (a, b) => a.reduce((s, v, k) => s + Math.abs(v - b[k]), 0);
const cards = () => TEAM_SCREEN.rows.flatMap((y) => TEAM_SCREEN.cols.map((x) => [x, y]));
const at = ([ox, oy], [x, y, w, h]) => [ox + x, oy + y, w, h];

// The frame with its content rect set to where the menu's 16:9 picture should stand: the profile's teamScreen box. The
// menu is not read there but where menuAt() finds it.
export function teamArea(P, f) {
  const [cx, cy, cw, ch] = rect(P, f, P.teamScreen);
  return { ...f, cx, cy, cw, ch };
}

// The menu in a frame whose content rect is where it should stand (teamArea): where it does stand, and its open tab.
// -> { area, tab } | null; `area` is the frame with its content rect on the menu, as teamTab and readTeamTab take it.
// Where a menu should stand is known only roughly: the game's area in a shared window is a guess from the picture's
// lines, a video can be cut or moved by whoever made it, and the tabs' patches leave 4 px of room either way at 720p.
// (A video shared from a window on 2026-12-26 showed the menu 13 px lower than the box said, and no team was read.) So
// the place is settled by the cards' own borders, as locate.mjs settles the game's box, and the tabs are looked at
// there. The search is done only on a picture with enough of the cards' colour in it and an open tab's lime near where
// the tabs should be, and not again while the menu stays where `last` (what this gave for the picture before) found it.
export function menuAt(f, last = null) {
  if (last && sameFrame(f, last.area)) {
    const area = { ...f, cx: last.area.cx, cy: last.area.cy, cw: last.area.cw, ch: last.area.ch }, tab = teamTab(area);
    if (tab && menuFit(area) >= last.fit * STAYS) return { area, tab, fit: last.fit };
  }
  if (!menuLike(f)) return null;
  const from = [f.cx || 0, f.cy || 0, f.cw || f.width, f.ch || f.height];
  // Places a pixel apart at 720p: a border is that soft.
  const box = snap([from], (b) => menuFit({ ...f, cx: b[0], cy: b[1], cw: b[2], ch: b[3] }), f, { inside: false, middle: true, step: Math.max(1, Math.round(from[2] / TEAM_SCREEN.ref[0])), least: BORDERED / 2 });
  if (!box) return null;
  const [cx, cy, cw, ch] = box, area = { ...f, cx, cy, cw, ch }, tab = teamTab(area), fit = tab ? menuFit(area) : 0;
  return tab && fit >= BORDERED ? { area, tab, fit } : null;
}
// Whether a picture is worth looking for the menu in. The reader asks after a miss: such a picture costs a search each
// sample, so it waits a few samples before the next (track.mjs).
export const menuLike = (f) => cardColoured(f) >= CARDS && tabBarNear(f);
const sameFrame = (f, g) => f.width === g.width && f.height === g.height;
// Another screen can have the tabs' and cards' colours by chance (the iPad's team list with its pop-up open, the screen
// before the menu). No border stands where a card's should there: menuFit measured 0.4 against 45 to 54 on real menus,
// and 20 on a menu whose box is 3% off.
export const BORDERED = 10;
const STAYS = 0.88; // of the fit it was found with: a menu still in its place
// How much of the picture has the cards' colour, on a grid 16 px apart at 720p. The six cards are 41% of the menu:
// measured 0.37 to 0.40 on a Switch video's two tabs and 0.40 on an iPad live picture, at most 0.03 in battles and 0.23 on the
// battle's own status panel.
const CARDS = 0.3;
function cardColoured(f) {
  const cw = f.cw || f.width, ch = f.ch || f.height, [W, H] = TEAM_SCREEN.ref;
  let n = 0, of = 0;
  for (let y = 8; y < H; y += 16) for (let x = 8; x < W; x += 16) {
    const i = (f.cx || 0) + Math.round((x * cw) / W), j = (f.cy || 0) + Math.round((y * ch) / H);
    of++;
    if (i < 0 || j < 0 || i >= f.width || j >= f.height) continue;
    const p = (j * f.width + i) * 3;
    if (isCard(f.data[p], f.data[p + 1], f.data[p + 2])) n++;
  }
  return n / of;
}
// Whether an open tab's lime is near where either tab should be: in its patch made taller by as far as the menu is
// looked for (REACH of the width, up and down), as much lime as the patch itself holds. A tab is six times the patch's
// width, so sideways it is there anyway.
const REACH = 0.02;
function tabBarNear(f) {
  const up = Math.round(TEAM_SCREEN.ref[0] * REACH);
  return Object.values(TEAM_SCREEN.tabs).some(([x, y, w, h]) => {
    const [fx, fy, fw, fh] = toFrame(f, [x, y - up, w, h + 2 * up]);
    let lime = 0;
    for (let j = Math.max(0, fy); j < Math.min(f.height, fy + fh); j++) for (let i = Math.max(0, fx); i < Math.min(f.width, fx + fw); i++) {
      const p = (j * f.width + i) * 3;
      if (dist([f.data[p], f.data[p + 1], f.data[p + 2]], LIME) <= TAB_MAX) lime++;
    }
    return lime >= (fw * fh * h) / (h + 2 * up) * 0.8;
  });
}
// The card bodies are blue-violet: blue well above red and green (by 49 and 60 at least in the iPad recording).
const isCard = (r, g, b) => b > 150 && b - r > 35 && b - g > 35;

// Which tab of the team sheet the frame shows, with all six cards drawn: 'ability', 'status' or null.
export function teamTab(f) {
  const a = meanColour(f, TEAM_SCREEN.tabs.ability), s = meanColour(f, TEAM_SCREEN.tabs.status);
  const tab = dist(a, LIME) <= TAB_MAX && dist(s, LAVENDER) <= TAB_MAX ? 'ability'
    : dist(s, LIME) <= TAB_MAX && dist(a, LAVENDER) <= TAB_MAX ? 'status' : null;
  if (!tab) return null;
  const shown = cards().every((o) => isCard(...meanColour(f, at(o, TEAM_SCREEN.body))));
  return shown ? tab : null;
}

// How well the six cards' borders stand where they should. teamTab's patches still match a few percent off, where the
// text no longer reads; this has one peak, falling away on both sides. A border counts by how much bluer the card is
// than what is outside it: a step of any kind would also count the next row's cards, one gap further down.
export function menuFit(f) {
  let sum = 0, n = 0;
  for (const o of cards()) for (const [x, y, len, dir, into] of TEAM_SCREEN.border) {
    // Two strips 3 wide, 1 off the border on either side: the border itself glows.
    const strip = (d) => blueness(f, at(o, dir === 'v' ? [x + d, y, 3, len] : [x, y + d, len, 3]));
    sum += into * (strip(1) - strip(-4)); n++;
  }
  return sum / n;
}
// How far blue stands above red and green in a box, on average. Pixels on its edge count by the part inside: a strip is
// one or two pixels wide in a small picture, and whole pixels alone would make the fit jump.
function blueness(f, [x, y, w, h]) {
  const cw = f.cw || f.width, ch = f.ch || f.height, sx = cw / TEAM_SCREEN.ref[0], sy = ch / TEAM_SCREEN.ref[1];
  const x0 = Math.max(0, (f.cx || 0) + x * sx), x1 = Math.min(f.width, (f.cx || 0) + (x + w) * sx);
  const y0 = Math.max(0, (f.cy || 0) + y * sy), y1 = Math.min(f.height, (f.cy || 0) + (y + h) * sy);
  let sum = 0, n = 0;
  for (let j = Math.floor(y0); j < y1; j++) for (let i = Math.floor(x0); i < x1; i++) {
    const part = (Math.min(i + 1, x1) - Math.max(i, x0)) * (Math.min(j + 1, y1) - Math.max(j, y0)), p = (j * f.width + i) * 3;
    sum += part * (f.data[p + 2] - (f.data[p] + f.data[p + 1]) / 2); n += part;
  }
  return n ? sum / n : 0;
}

// One line of text in a box: the widest band of ink in it (a two-glyph name read in a wide box loses a glyph). The
// line is looked for in the box stretched to full contrast, as the iPad's pale text stands too little out of its card
// to count as ink, and read from the box as it is.
function lineIn(f, box) {
  const [x, y, w, h] = toFrame(f, box), crop = cropRGB(f, x, y, w, h);
  const clear = { rgb: crop.rgb.slice(), w, h };
  stretchContrast(clear);
  // splitLines looks 4 px above and below for a stroke's edge, at 1280×720.
  const off = Math.max(4, Math.round((4 * (f.cw || f.width)) / TEAM_SCREEN.ref[0]));
  const line = splitLines({ data: clear.rgb, width: w, height: h }, [0, 0, w, h], { off }).sort((p, q) => q.w - p.w)[0];
  return line ? cropRGB({ data: crop.rgb, width: w }, ...line.box) : crop;
}

// The ▲ and ▼ pixels in a box, as counts at 1280×720 (they scale with the picture's area).
function arrowInk(f, box) {
  const [x, y, w, h] = toFrame(f, box);
  const k = ((f.cw || f.width) * (f.ch || f.height)) / (TEAM_SCREEN.ref[0] * TEAM_SCREEN.ref[1]);
  let up = 0, down = 0;
  for (let j = Math.max(0, y); j < Math.min(f.height, y + h); j++) for (let i = Math.max(0, x); i < Math.min(f.width, x + w); i++) {
    const p = (j * f.width + i) * 3, d = f.data[p] - f.data[p + 1];
    if (d > UP_RG) up++;
    if (-d > DOWN_GR) down++;
  }
  return { up: up / k, down: down / k };
}

// The Pokémon each card's picture shows, null where the matcher is not sure. A picture is 48 px wide at 720p, and
// whether its match is sure can turn on which of the picture's pixels the matcher happens to sample (measured on one
// video: sure at three of every four places a pixel apart, the same Pokémon best at all of them). So a match that is
// not sure is tried again half a sampling step to either side, and stands when the same Pokémon is sure there.
function cardIcons(library, f) {
  const [ix, iy, size] = TEAM_SCREEN.icon;
  const sure = (m) => m.confident && !m.alike.length;
  return cards().map((o) => {
    const [x, y, drawn] = toFrame(f, at(o, [ix, iy, size, size]));
    let m = matchIcon(library, f, [x, y, drawn]);
    if (!sure(m)) {
      const beside = Math.max(1, Math.round(drawn / 24));
      m = [beside, -beside].map((d) => matchIcon(library, f, [x + d, y, drawn])).find((n) => sure(n) && n.species === m.species) ?? m;
    }
    return sure(m) ? { species: m.species, shiny: m.shiny, score: m.score, margin: m.margin } : null;
  });
}

// Reads one tab. Text is kept as read; the arrows are read from their colour here. library: the icon library, when
// the cards' pictures are to be matched too.
export async function readTeamTab(rec, f, tab, { library = null } = {}) {
  const read = await readTab(rec, f, tab);
  if (library) cardIcons(library, f).forEach((icon, i) => { if (icon) read.mons[i].icon = icon; });
  return read;
}
async function readTab(rec, f, tab) {
  const T = TEAM_SCREEN, jobs = [];
  cards().forEach((o, mon) => {
    if (tab === 'ability') for (const [key, b] of Object.entries(T.ability)) jobs.push({ mon, key, img: lineIn(f, at(o, b)) });
    else for (const [stat, [col, row]] of Object.entries(T.stats)) {
      const y = T.statRows[row];
      // Numbers are read from the whole box: a tight crop cut the thin 1 of 184 off.
      jobs.push({ mon, key: `value.${stat}`, img: cropRGB(f, ...toFrame(f, at(o, [T.value[col][0], y, T.value[col][1], 24]))) });
      jobs.push({ mon, key: `sp.${stat}`, img: cropRGB(f, ...toFrame(f, at(o, [T.sp[col][0], y, T.sp[col][1], 24]))) });
    }
  });
  const res = await rec.read(jobs.map((j) => j.img));
  if (tab === 'ability') {
    const mons = Array.from({ length: 6 }, () => ({ species: '', ability: '', item: '', moves: [] }));
    jobs.forEach(({ mon, key }, i) => {
      const text = (res[i]?.text ?? '').trim();
      if (key.startsWith('move')) mons[mon].moves.push(text); else mons[mon][key] = text;
    });
    return { tab, mons };
  }
  const mons = cards().map((o) => {
    // A card has at most one of each arrow: the clearest one counts.
    const ink = Object.entries(T.stats).filter(([stat]) => stat !== 'hp')
      .map(([stat, [col, row]]) => ({ stat, ...arrowInk(f, at(o, [T.arrow[col][0], T.statRows[row], T.arrow[col][1], 24])) }));
    const clearest = (dir) => { const a = ink.reduce((p, q) => (q[dir] > p[dir] ? q : p)); return a[dir] >= ARROW_MIN ? a.stat : null; };
    return { stats: {}, up: clearest('up'), down: clearest('down') };
  });
  jobs.forEach(({ mon, key }, i) => {
    const [kind, stat] = key.split('.');
    (mons[mon].stats[stat] ??= { value: '', sp: '' })[kind] = (res[i]?.text ?? '').trim();
  });
  return { tab, mons };
}
