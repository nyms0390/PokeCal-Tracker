// What the overlay over the game's picture goes by (ui/public/overlay.js), without the page: what the picture shows, and
// how the numbers of ui/live-help.mjs are put.
//
// What the game's choose screen shows right now, told from a few places of the picture: whose turn it is to choose (its
// plate has a yellow-green edge) and whether its move list is open (a button at each move's place, violet, or
// yellow-green for the one selected). The reader's texts come a second or two later and do not say either.
//   menuOf(image, screen) -> { chooser: 'left' | 'right', rows } or null
// image: { data (RGBA), width, height } of the game's picture. screen: a SCREENS entry. rows: how many moves of the
// list are up, from the top; 0 on the first menu. null while neither plate is lit: the target screen, a team screen,
// an animation, or no choose screen at all.

// Places in fractions of the picture, [x, y, w, h], measured on recordings of the two screens (iPad 2360×1640 of
// 2026-12-29, Switch player view 1920×1080). Broadcasts have no entry: nobody chooses there.
const of = (width, height) => (x, y, w, h) => [x / width, y / height, w / width, h / height];
const ipad = of(2360, 1640), tv = of(1280, 720);
// plates: a strip around each plate's upper edge, higher than the edge so that a game area set a little off still has
// it, and clear of the HP bar, which is green too. moves: the right end of each
// button. rows: the middle of each button, for what is drawn beside it. help: where the overlay's parts stand
// (percent of the picture; ui/public/overlay.js), clear of what the game writes.
export const SCREENS = {
  'ipad-zh': {
    plates: { left: ipad(150, 1404, 320, 42), right: ipad(637, 1404, 320, 42) },
    moves: [926, 1087, 1245, 1403].map((y) => ipad(2290, y - 60, 55, 90)),
    rows: [926, 1087, 1245, 1403].map((y) => (y / 1640) * 100),
    help: { speed: { left: 1.5, top: 7.9 }, items: { left: { left: 61, top: 12.6 }, right: { left: 82, top: 15.1 } }, yours: { right: 28.2 }, theirs: { left: 1.7, bottom: 19.6 } },
  },
  'player-zh': {
    plates: { left: tv(100, 603, 160, 22), right: tv(365, 603, 160, 22) },
    moves: [395, 481, 567, 652].map((y) => tv(1222, y - 32, 30, 46)),
    rows: [395, 481, 567, 652].map((y) => (y / 720) * 100),
    help: { speed: { left: 1.5, top: 11.5 }, items: { left: { left: 60, top: 17.2 }, right: { left: 80.5, top: 19.4 } }, yours: { right: 33.5 }, theirs: { left: 1.7, bottom: 21 } },
  },
};

const LIT_EDGE = 0.09, LIT_BUTTON = 0.25; // the share of a place that has the colour: 0.12 or more for a lit edge, 0.35 or more for a button, 0 to 0.02 when it is not there
const isGreen = (r, g, b) => g > 190 && r > 140 && b < 130 && g > r;
const isViolet = (r, g, b) => b > 150 && b > r * 1.3 && b > g * 1.5;

function shareOf({ data, width, height }, [x, y, w, h], test) {
  const x0 = Math.round(x * width), y0 = Math.round(y * height), x1 = Math.max(x0 + 1, Math.round((x + w) * width)), y1 = Math.max(y0 + 1, Math.round((y + h) * height));
  let n = 0;
  for (let py = y0; py < y1; py++) for (let px = x0, i = (py * width + x0) * 4; px < x1; px++, i += 4) if (test(data[i], data[i + 1], data[i + 2])) n += 1;
  return n / ((x1 - x0) * (y1 - y0));
}

export function menuOf(image, screen) {
  const [left, right] = ['left', 'right'].map((slot) => shareOf(image, screen.plates[slot], isGreen));
  if (Math.max(left, right) < LIT_EDGE) return null;
  const up = screen.moves.map((place) => Math.max(shareOf(image, place, isViolet), shareOf(image, place, isGreen)) >= LIT_BUTTON), gap = up.indexOf(false);
  return { chooser: left > right ? 'left' : 'right', rows: gap < 0 ? up.length : gap };
}

// ---------- the numbers ----------

const percent = (n) => (n > 0 && n < 0.5 ? '<1' : String(Math.round(n)));
// { text, ko, bar } of a hit. text: its range, without the sign. ko: '' for none, 'sure', or the chance in percent
// ('<1', '99' and not 100 while a set or a roll leaves the target standing). bar: { stays, may, had, tone }, percent of
// full HP: what stays for sure, up to where it may stay, and what the target has now; null where nothing is lost or its
// HP was never read. unsure: something about either
// Pokémon is not known, so the range is marked.
export function hitView({ low, high, ko, left, unsure }) {
  const [a, b] = [percent(low), percent(high)];
  return {
    text: `${unsure ? '~' : ''}${a === b ? a : `${a}–${b}`}`,
    ko: ko >= 1 ? 'sure' : ko > 0 ? percent(Math.min(99, ko * 100)) : '',
    bar: high > 0 && left != null ? { stays: Math.max(0, left - high), may: Math.max(0, left - low), had: left, tone: ko >= 1 ? 'dead' : ko > 0 ? 'warn' : '' } : null,
  };
}
export const speedText = ({ low, high }) => (low === high ? String(low) : `${low}–${high}`);
// The likeliest item, and the next one while the first leaves much open.
const SURE_ITEM = 0.85, LIKELY_ITEM = 0.2;
export const itemsShown = (items) => items.filter((item, i) => !i || (i === 1 && items[0].share < SURE_ITEM && item.share >= LIKELY_ITEM));
// Of the moves' hits, the hardest on each target: { target: index of the move }.
export function hardest(moves) {
  const best = {};
  for (const [i, m] of moves.entries()) for (const [k, h] of (m.hits ?? []).entries()) if (h && h.high > 0 && (!(k in best) || h.low + h.high > moves[best[k]].hits[k].low + moves[best[k]].hits[k].high)) best[k] = i;
  return best;
}
