// The game's own team sheet (team menu, zh-TW, Switch 16:9): six cards in 2 × 3 under two tabs. 能力 shows each
// Pokémon's species, ability, item and four moves; 狀態 shows its six stats, the stat points after each, and the
// nature as a pink ▲ / blue ▼ after the raised and lowered stat. Open both tabs for a few seconds at the start of
// a recording or a live run and the reader reads them; parse.mjs makes your team paste from them (own-team.mjs).
//   const tab = teamTab(f);                   // 'ability' | 'status' | null
//   const read = await readTeamTab(rec, f, tab);
//     ability: { tab, mons: [{ species, ability, item, moves: [4] }] }   (text as read)
//     status:  { tab, mons: [{ stats: { hp: { value, sp }, … }, up, down }] }   (value, sp as read; up/down: stat keys or null)
// Measured on 1280×720 frames of one commentary video; frames are { data: packed RGB, width, height } plus an
// optional content rect (cx, cy, cw, ch), as in gates.mjs.
import { cropRGB, splitLines } from './lines.mjs';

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
  // A plain patch of each card's body, left of the item icon.
  body: [8, 100, 16, 16],
};
const LIME = [174, 231, 0], LAVENDER = [146, 160, 230];
// Colour distance (sum over R, G, B) the tabs may be from theirs: measured 0–3 on the stills.
const TAB_MAX = 45;
// The arrows: how many pixels in the box are clearly red over green (▲, pink) or green over red (▼, blue). Measured
// on the stills and on a video made of them: arrows 36–124 pixels, card background at most 8.
const UP_RG = 25, DOWN_GR = 20, ARROW_MIN = 20;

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

// Which tab of the team sheet the frame shows, with all six cards drawn: 'ability', 'status' or null.
export function teamTab(f) {
  const a = meanColour(f, TEAM_SCREEN.tabs.ability), s = meanColour(f, TEAM_SCREEN.tabs.status);
  const tab = dist(a, LIME) <= TAB_MAX && dist(s, LAVENDER) <= TAB_MAX ? 'ability'
    : dist(s, LIME) <= TAB_MAX && dist(a, LAVENDER) <= TAB_MAX ? 'status' : null;
  if (!tab) return null;
  // The card bodies are blue-violet: blue well above red and green.
  const shown = cards().every((o) => { const [r, g, b] = meanColour(f, at(o, TEAM_SCREEN.body)); return b > 150 && b - r > 50 && b - g > 50; });
  return shown ? tab : null;
}

// One line of text in a box: the widest band of ink in it (a two-glyph name read in a wide box loses a glyph).
function lineIn(f, box) {
  const b = toFrame(f, box);
  const ls = splitLines(f, b);
  return ls.length ? ls.sort((p, q) => q.w - p.w)[0] : cropRGB(f, ...b);
}

function arrowIn(f, box) {
  const [x, y, w, h] = toFrame(f, box);
  // Pixel counts scale with the frame's area; ARROW_MIN is for 1280×720.
  const k = ((f.cw || f.width) * (f.ch || f.height)) / (TEAM_SCREEN.ref[0] * TEAM_SCREEN.ref[1]);
  let up = 0, down = 0;
  for (let j = Math.max(0, y); j < Math.min(f.height, y + h); j++) for (let i = Math.max(0, x); i < Math.min(f.width, x + w); i++) {
    const p = (j * f.width + i) * 3, d = f.data[p] - f.data[p + 1];
    if (d > UP_RG) up++;
    if (-d > DOWN_GR) down++;
  }
  const min = ARROW_MIN * k;
  return up >= min && up >= down ? 'up' : down >= min ? 'down' : null;
}

// Reads one tab. Text is kept as read; the arrows are read from their colour here.
export async function readTeamTab(rec, f, tab) {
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
    const m = { stats: {}, up: null, down: null };
    for (const [stat, [col, row]] of Object.entries(T.stats)) {
      if (stat === 'hp') continue;
      const a = arrowIn(f, at(o, [T.arrow[col][0], T.statRows[row], T.arrow[col][1], 24]));
      if (a) m[a] = stat;
    }
    return m;
  });
  jobs.forEach(({ mon, key }, i) => {
    const [kind, stat] = key.split('.');
    (mons[mon].stats[stat] ??= { value: '', sp: '' })[kind] = (res[i]?.text ?? '').trim();
  });
  return { tab, mons };
}
