// Works out what a game says of the sets (review.mjs, ui/review-view.mjs), in a process of its own: it takes up to a
// few seconds, and meanwhile the app has to go on taking the pictures of a shared window. Started by ui/reviewer.mjs.
//   in:  { id, games: [[event]], index, teamPaste, forms, playing }      out: { id, view } or { id, error }
// games: every game of the session, its match line first when it has one. index: the one asked for. forms: as
// ui/sessions.mjs keeps them. playing: the last game is still being played. That one is read up to the start of its
// newest turn, so that a review changes when a turn has ended and not while it runs. The view then also has
//   after     the turn it goes up to, { turn, game } (game: its name when games are read together), null before the first ended
//   and on a card `changed`: what the card says came with that turn
//   help      the numbers drawn over the game's picture for that turn's choose screen (ui/live-help.mjs), when there are any
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { POKECAL_DIR } from '../pokecal.mjs';
import { loadContext, reviewLog, sameMatch } from '../review.mjs';
import { liveHelp } from './live-help.mjs';
import { markChanged, reviewView } from './review-view.mjs';

const KEPT = 4; // reviews: the games of a match share one, and the turn before is what the next one is compared with
const kept = new Map();
let loaded;
const load = () => (loaded ??= (async () => {
  const { itemSpritePosition } = await import(pathToFileURL(join(POKECAL_DIR, 'src/ui/components.js')));
  // Only the web catalog has the items' places in the sprite sheet.
  const json = JSON.parse(readFileSync(join(POKECAL_DIR, 'public/web/items.json'), 'utf8'));
  const icons = new Map((Array.isArray(json) ? json : Object.values(json)[0]).filter((i) => Number.isInteger(i.spritenum)).map((i) => [i.name, itemSpritePosition(i)]));
  return { ctx: loadContext(), icons };
})().catch((e) => { loaded = undefined; throw e; }));

const cardsOf = (view) => view.sides?.flatMap((s) => s.cards) ?? view.cards;

function viewOf({ ctx, icons }, { games, index, teamPaste, forms: chosen }) {
  // A broadcast's best-of-three is read together.
  const together = sameMatch(ctx, games, index), events = together.flatMap((i) => games[i]);
  // Forms chosen by hand are kept by match: another match of the session can have the other form.
  const forms = Object.fromEntries(Object.entries(chosen).flatMap(([k, form]) => { const [first, side, species] = k.split('|'); return Number(first) === together[0] ? [[`${side}:${species}`, form]] : []; }));
  const key = JSON.stringify([together, events, teamPaste, forms]);
  let read = kept.get(key);
  if (!read) {
    const review = reviewLog(ctx, events, { teamPaste, forms });
    const view = reviewView(ctx, review, events, { numbers: together.map((i) => i + 1), names: together.map((i) => games[i].find((e) => e.type === 'match')?.game ?? i + 1) });
    for (const card of cardsOf(view)) for (const item of card.items) item.icon = icons.get(item.name) ?? null;
    let help; // worked out when it is first asked for
    // What it cannot work out must not take Their sets away.
    const helped = () => { try { return liveHelp(ctx, review, events, { teamPaste, cards: cardsOf(view) }); } catch (e) { console.error(e); return null; } };
    read = { view, help: () => (help === undefined ? (help = helped()) : help) };
  }
  kept.delete(key); kept.set(key, read);
  if (kept.size > KEPT) kept.delete(kept.keys().next().value);
  return { ...read, together };
}

export async function work({ playing, ...asked }) {
  const given = await load(), last = asked.games.length - 1, now = asked.games[last];
  const starts = playing ? now.flatMap((e, i) => (e.type === 'turn' ? [i] : [])) : [];
  if (!starts.length) return viewOf(given, asked).view;
  const upTo = (start) => viewOf(given, { ...asked, games: asked.games.with(last, now.slice(0, start + 1)) });
  const { view, help: helpNow, together } = upTo(starts.at(-1));
  // The help is of the game being played, so it comes only when that one is asked for.
  const help = asked.index === last ? helpNow() : null, more = help ? { help } : {};
  // Another match of the session: the turn that ended says nothing of it.
  if (!together.includes(last) || starts.length < 2) return { ...view, ...more, after: null };
  const after = { turn: now[starts.at(-2)].n, game: view.games ? view.gameNames.at(-1) : null };
  return { ...markChanged(view, upTo(starts.at(-2)).view), ...more, after };
}

process.on('message', async ({ id, ...asked }) => {
  try { process.send({ id, view: await work(asked) }); } catch (e) { console.error(e); process.send({ id, error: e.message }); }
});
process.on('disconnect', () => process.exit(0));
