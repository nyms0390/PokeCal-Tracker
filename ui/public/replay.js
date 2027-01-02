// Replay page: plays one game of a turn log step by step. The model (ui/replay-model.mjs) rebuilds the field.
import { isBroadcast } from './broadcast.mjs';
import { buildReplay, gameSummary, liveVersion, splitGames } from './replay-model.mjs';
import { teamView, waitsForGame, waitView } from './team-view.mjs';
import { conditionName, eventLine, hpChange, hpText, hpLabel, shownAsText, stepRows, stepText, turnGroups, turnIsOpen, turnToggled, turnsAfterMove, turnsLeft } from './replay-text.mjs';
import { editor } from './edit.js';
import { knowNames, namesAsked, translatePage } from './language.js';
import { allNames, getLocale, listOf, nameOf, onLocaleChange, t, tn, told } from './i18n.mjs';

import { $, el, itemIcon, say, api, clock } from './shared.js';
import { battleList } from './battles.js';
import * as share from './share.js';
import { theirSets } from './their-sets.js';
import { areaEditor, showArea } from './game-area.js';
import { overlay } from './overlay.js';
import { screenText } from './screens.mjs';

const TYPE_COLORS = { Normal: '#a8a77a', Fire: '#ee8130', Water: '#6390f0', Electric: '#d9b100', Grass: '#7ac74c', Ice: '#68b8b4', Fighting: '#c22e28', Poison: '#a33ea1', Ground: '#c9a04f', Flying: '#8f7fe0', Psychic: '#f95587', Bug: '#8a9a1a', Rock: '#b6a136', Ghost: '#735797', Dragon: '#6f35fc', Dark: '#705746', Steel: '#8a8aa8', Fairy: '#d685ad' };
const STATUS = { slp: 'SLP', brn: 'BRN', par: 'PAR', frz: 'FRZ', psn: 'PSN', tox: 'TOX' };
const STAGE = { atk: 'Atk', def: 'Def', spa: 'SpA', spd: 'SpD', spe: 'Spe', accuracy: 'Acc', evasion: 'Eva' };
const SPEEDS = [0.5, 1, 2, 4];
const STEP_MS = 1400; // one step at 1× speed
const ARROW_GAP_PX = 6; // between a card's edge and the arrow
// A move's line: how round its turns are, how far apart two ends may be to stand on one vertical (the two sides' cards are
// a few px off each other), how far past the line the move's name stands, and the room between the name and a line beside it.
const CORNER_PX = 10, SAME_COLUMN_PX = 24, NAME_OFFSET_PX = 26, NAME_GAP_PX = 12;
const SVG = 'http://www.w3.org/2000/svg';

const params = new URLSearchParams(location.search);
let log, games, replay, gameIndex = 0, at = 0, playing = false, speed = 1, timer, editing = false;

// One picture element per side and species for the whole log: each step's cards take the same element, so
// stepping never asks for the picture again. Per side, because both sides can field the same species, and
// an element can only stand in one card.
const sprites = new Map();
function sprite(side, species, info = log.pokemon[species]) {
  const key = `${side}.${species}`;
  if (sprites.has(key)) return sprites.get(key);
  // The initial shows until the sprite has loaded, and stays if it can't be fetched.
  const box = el('span', { className: 'sprite', textContent: species.slice(0, 1) });
  sprites.set(key, box);
  const id = info?.spriteId;
  if (!id) return box;
  const img = el('img', { alt: '' });
  img.addEventListener('load', () => box.replaceChildren(img), { once: true });
  img.src = `https://play.pokemonshowdown.com/sprites/gen5/${id}.png`;
  return box;
}

// A Pokémon's HP as a share of its bar; null when it can't be told (never read, or points with the maximum unknown).
const pctOf = (hp, max = hp?.max) => (hp == null ? null : hp.pct != null ? hp.pct : max ? (hp.cur / max) * 100 : null);
const within = (pct) => Math.max(0, Math.min(100, pct));
// `hit`: the HP change this step made to this card, { from, text, loss }, or null. `moving`: the step was just come to,
// so the bar slides from the old value.
function monCard(mon, ref, focus, hit, moving) {
  if (!mon) return el('div', { className: 'mon empty', textContent: '—' });
  const types = log.pokemon[mon.species]?.types ?? [];
  const pct = pctOf(mon.hp);
  const tags = [
    ...types.map((type) => { const b = el('span', { className: 'type-badge', textContent: nameOf('type', type) }); b.style.background = TYPE_COLORS[type] ?? '#777'; return b; }),
    mon.shownAs ? el('span', { className: 'pill', textContent: shownAsText(mon.shownAs) }) : null,
    mon.status ? el('span', { className: 'pill status', textContent: t(STATUS[mon.status] ?? mon.status) }) : null,
    mon.ability ? el('span', { className: 'pill', textContent: nameOf('ability', mon.ability) }) : null,
    mon.item ? el('span', { className: 'pill', textContent: nameOf('item', mon.item) }) : null,
    ...Object.entries(mon.stages ?? {}).filter(([, v]) => v).map(([k, v]) => el('span', { className: `pill ${v > 0 ? 'good' : 'warning'}`, textContent: `${t(STAGE[k] ?? k)} ${v > 0 ? '+' : ''}${v}` })),
  ];
  // No percentage (HP never read, or read in points with the maximum unknown): a full striped bar, not an empty one.
  const unknown = pct == null && !mon.fainted;
  const bar = el('div', { className: `hp${mon.hpUnread || unknown ? ' unread' : pct != null && pct <= 20 ? ' low' : pct != null && pct <= 50 ? ' mid' : ''}` }, el('div'));
  const width = unknown ? 100 : within(pct ?? 0);
  bar.firstChild.style.width = `${width}%`;
  if (hit?.from != null && !unknown && hit.from !== width) {
    // What was lost stays marked on the bar; the bar itself slides to the new value.
    if (hit.from > width) { const was = el('span', { className: 'was' }); was.style.left = `${width}%`; was.style.width = `${hit.from - width}%`; bar.append(was); }
    if (moving) {
      bar.firstChild.style.width = `${hit.from}%`;
      requestAnimationFrame(() => requestAnimationFrame(() => { bar.firstChild.style.width = `${width}%`; }));
    }
  }
  const card = el('article', { className: `mon${mon.fainted ? ' fainted' : ''}${focus.actor === ref ? ' actor' : ''}${focus.targets.includes(ref) && focus.actor !== ref ? ' target' : ''}` },
    el('div', { className: 'mon-top' }, sprite(ref.split('.')[0], mon.species), el('div', {}, el('div', { className: 'mon-name', textContent: nameOf('pokemon', mon.species) }), el('div', { className: 'mon-tags' }, ...tags))),
    mon.fainted ? null : bar,
    el('div', { className: 'hp-line' }, el('span', { className: 'hp-text', textContent: mon.fainted ? t('Fainted') : hpLabel(mon) }), hit?.text ? el('span', { className: `delta${hit.loss ? ' loss' : ''}`, textContent: hit.text }) : null));
  card.dataset.ref = ref;
  card.setAttribute('aria-label', listOf([nameOf('pokemon', mon.species), mon.fainted ? t('fainted') : `HP ${hpText(mon.hp)}`, ...(mon.hpUnread && !mon.fainted ? [t('new value not read')] : [])]));
  return card;
}

// A Pokémon off the field, beside its side: what it left with.
function benchMon(side, b) {
  const pct = pctOf(b.hp), unknown = pct == null;
  const bar = el('div', { className: `hp${b.hpUnread || unknown ? ' unread' : pct <= 20 ? ' low' : pct <= 50 ? ' mid' : ''}` }, el('div'));
  bar.firstChild.style.width = `${unknown ? 100 : within(pct)}%`;
  const node = el('div', { className: `bench-mon${b.fainted ? ' fainted' : ''}` }, sprite(side, b.species),
    el('span', { className: 'bench-name', textContent: nameOf('pokemon', b.species) }),
    b.fainted ? el('span', { className: 'bench-hp', textContent: t('Fainted') }) : bar);
  node.title = `${nameOf('pokemon', b.species)} · ${b.fainted ? t('fainted') : hpLabel(b)}`;
  return node;
}

// From one edge straight into the field to `turnY`, along it, and straight to the other edge.
function squarePath(from, to, turnY) {
  const r = Math.min(CORNER_PX, Math.abs(to.x - from.x) / 2, Math.abs(turnY - from.y), Math.abs(turnY - to.y)), side = Math.sign(to.x - from.x);
  const before = turnY - Math.sign(turnY - from.y) * r, after = turnY + Math.sign(to.y - turnY) * r;
  return `M${from.x} ${from.y} V${before} Q${from.x} ${turnY} ${from.x + side * r} ${turnY} H${to.x - side * r} Q${to.x} ${turnY} ${to.x} ${after} V${to.y}`;
}

function drawArrow(focus) {
  const svg = $('[data-arrow]'), label = $('[data-move-label]'), stage = $('[data-stage]');
  for (const line of svg.querySelectorAll('.move-line')) line.remove(); // the arrowhead marker in replay.html stays
  label.hidden = true;
  if (!focus.move || $('[data-field-view]').hidden) return;
  const box = stage.getBoundingClientRect();
  // Where a move leaves or meets a card: the middle of the edge that faces the other side of the field, never a left or
  // right edge. `inward` is the way from that edge to the middle of the field (their cards stand above yours).
  const edge = (ref) => {
    const r = stage.querySelector(`[data-ref="${ref}"]`)?.getBoundingClientRect();
    if (!r) return null;
    const inward = ref.startsWith('opp.') ? 1 : -1;
    return { x: r.left + r.width / 2 - box.left, y: (inward > 0 ? r.bottom : r.top) - box.top + inward * ARROW_GAP_PX, inward };
  };
  let from = focus.actor ? edge(focus.actor) : null;
  let targets = from ? focus.targets.filter((t) => t !== focus.actor).map(edge).filter(Boolean) : [];
  const across = targets.filter((to) => to.inward !== from.inward);
  const inColumn = (p) => ({ ...p, x: across.find((to) => Math.abs(to.x - p.x) <= SAME_COLUMN_PX)?.x ?? p.x });
  targets = targets.map((to) => (across.includes(to) ? to : inColumn(to)));
  if (from) from = inColumn(from);
  // Every line goes straight to the middle of the field, along its divider and straight to its target: back to a partner,
  // on to the other side. Lines of one move share the way there and branch off.
  const middle = stage.querySelector('.divider').getBoundingClientRect();
  const turnY = middle.top + middle.height / 2 - box.top;
  for (const to of targets) {
    const line = document.createElementNS(SVG, 'path');
    line.setAttribute('class', 'move-line');
    line.setAttribute('d', squarePath(from, to, turnY));
    line.setAttribute('marker-end', 'url(#arrow-head)');
    svg.append(line);
  }
  if (!from) return;
  // How well it hit stands in the line above the field, so the arrow carries the move's name alone.
  label.replaceChildren(nameOf('move', focus.move));
  label.hidden = false;
  if (!targets.length) {
    label.style.left = `${from.x}px`;
    label.style.top = `${from.y + from.inward * 16}px`;
    return;
  }
  // The name stands beside the line, clear of the parts that leave it, as near as it can to the middle between the
  // attacker and its target: past the line, or on the attacker's side of it when the name is too wide for that.
  const half = label.offsetWidth / 2, middleX = (from.x + targets[0].x) / 2;
  const yourSide = stage.querySelector('.side-block:not(.opp) .side-label');
  const words = document.createRange();
  words.selectNodeContents(yourSide);
  const wordsEnd = words.getBoundingClientRect().right - box.left + NAME_GAP_PX;
  const spotOn = (way) => {
    const lines = [...targets.filter((to) => to.inward === -way), ...(way === from.inward ? [] : [from])].map((p) => p.x).sort((a, b) => a - b);
    // Below the divider the name also keeps off the words "Your side".
    const ends = [(way > 0 ? wordsEnd : 0) - NAME_GAP_PX, ...lines, box.width + NAME_GAP_PX];
    const spots = ends.slice(1).map((end, i) => [ends[i] + NAME_GAP_PX + half, end - NAME_GAP_PX - half]).filter(([low, high]) => low <= high)
      .map(([low, high]) => Math.max(low, Math.min(high, middleX))).sort((a, b) => Math.abs(a - middleX) - Math.abs(b - middleX));
    return spots.length ? { x: spots[0], way } : null;
  };
  const spot = spotOn(from.inward) ?? spotOn(-from.inward) ?? { x: Math.max(half, Math.min(box.width - half, middleX)), way: from.inward };
  label.style.left = `${spot.x}px`;
  label.style.top = `${turnY + spot.way * NAME_OFFSET_PX}px`;
}

// Marks a row of buttons against the current position: those before it are done, the one at it is current.
function mark(selector, current, ariaCurrent) {
  for (const b of document.querySelectorAll(selector)) {
    const i = Number(b.dataset.index);
    b.classList.toggle('done', i < current);
    if (i === current) b.setAttribute('aria-current', ariaCurrent); else b.removeAttribute('aria-current');
  }
}

// Live: the log is still growing. The page stays on the newest step while it is on it; stepping back leaves it
// there until the end is reached again.
const live = () => log?.state === 'live';
const atEnd = () => at >= replay.steps.length - 1;
// Nothing after this step. In a live capture an earlier game goes on into the next one, so that playing or stepping
// forward catches up with the battle.
const atNewest = () => atEnd() && (!live() || gameIndex === games.length - 1);
function forward() {
  if (atNewest()) return false;
  if (atEnd()) showGame(gameIndex + 1, 0); else { at += 1; render(); }
  return true;
}
const turnText = (n) => (n ? t('Turn {n}', { n }) : t('Before turn 1'));
// The game's own message stays as it was read, in the game's language; told() knows only what the parser itself notes.
const messageOf = (step) => (step.event.type === 'turn' ? turnText(step.event.n) : told(step.event.raw) || stepText(step));
let draft = null; // what is typed into a correction's form, for as long as the page is drawn in another language
let shown = {}; // what the step list and the turn ticks were last built for
let drawn = null; // which step the field last showed: coming to another one lets its HP bar slide. Named by game, place and
// time, not by the step itself: a live log that grows builds its steps anew, and the bar must not slide again for that.
// The HP change a step made, for the card it happened to: where the bar came from and the change in the Pokémon's own unit.
function hitOf(step) {
  const e = step.event, ref = step.focus.targets[0];
  if (e.type !== 'hp' || !ref || e.from == null || e.to == null || e.from === e.to) return null;
  const [side, slot] = ref.split('.'), mon = step.state.active[side]?.[slot];
  if (!mon) return null;
  const from = e.unit === 'pct' ? e.from : pctOf({ cur: e.from }, mon.hp?.max);
  const { change, loss } = hpChange(e);
  return { ref, from: from == null ? null : within(from), text: change, loss };
}
// What is on at a step. The whole field's conditions (weather, terrain, Trick Room, Gravity) have a row of their own on
// top of the field, there at every step so nothing under it moves; a side's (screens, Tailwind) stand beside its label.
// Where the field is not shown (the video of a capture), the row names the sides' too.
const CONDITION_ICON = {
  sun: '<circle cx="8" cy="8" r="3"/><path d="M8 1v1.6M8 13.4V15M1 8h1.6M13.4 8H15M3 3l1.2 1.2M11.8 11.8 13 13M3 13l1.2-1.2M11.8 4.2 13 3"/>',
  rain: '<path d="M4.5 9.5a3 3 0 1 1 .6-5.9 3.6 3.6 0 0 1 6.9 1 2.5 2.5 0 0 1-.5 4.9z"/><path d="M5.5 12l-.7 2M8.5 12l-.7 2M11.5 12l-.7 2"/>',
  sand: '<path d="M2 5h8a2 2 0 1 0-2-2M2 8h11M2 11h7a2 2 0 1 1-2 2"/>',
  snow: '<path d="M8 1.5v13M2.4 4.75l11.2 6.5M13.6 4.75 2.4 11.25"/>',
  terrain: '<path d="M2 14c1-4 2-6 3-7 0 3 .5 5 1 7M7 14c.5-5 1.5-8 3-10 0 4 .5 7 1 10M11.5 14c.5-3 1.5-4.5 2.5-5.5"/>',
  trickRoom: '<rect x="2.5" y="2.5" width="11" height="11" rx="1.5"/><path d="M2.5 8h11M8 2.5v11"/>',
  gravity: '<path d="M8 2v9M4.5 7.5 8 11l3.5-3.5M3 14h10"/>',
};
function conditionChip(c, side) {
  const kind = c.what === 'weather' ? c.value : c.what === 'terrain' ? 'terrain' : c.what;
  const chip = el('span', { className: `condition ${side ? 'of-side' : `${c.what} ${c.value ?? ''}`}${c.fresh ? ' fresh' : ''}` });
  if (side) chip.append(el('span', { className: `dot ${side}` }));
  else if (CONDITION_ICON[kind]) chip.insertAdjacentHTML('beforeend', `<svg viewBox="0 0 16 16" aria-hidden="true">${CONDITION_ICON[kind]}</svg>`);
  chip.append(el('span', { textContent: conditionName(c) }));
  const left = turnsLeft(c);
  if (left) chip.append(el('small', { textContent: left }));
  return chip;
}
function drawConditions(conditions) {
  const names = sideNames();
  $('[data-field]').replaceChildren(
    el('span', { className: 'conditions-title', textContent: t('Field') }),
    ...(conditions.field.length ? conditions.field.map((c) => conditionChip(c, null)) : [el('span', { className: 'conditions-none', textContent: t('No weather or field effects') })]),
    ...['opp', 'you'].flatMap((side) => (conditions[side].length ? [el('span', { className: 'conditions-title of-side', textContent: names[side] }), ...conditions[side].map((c) => { const chip = conditionChip(c, side); chip.classList.add('in-row'); return chip; })] : [])));
  for (const side of ['opp', 'you']) $(`[data-conditions="${side}"]`).replaceChildren(...conditions[side].map((c) => conditionChip(c, side)));
}
// The field at one step: the turn, the field conditions, both sides with their benches, and the step in words.
// `moving`: the step is new to the eye, so an HP bar slides to its value.
function drawField(step, moving) {
  const state = step.state;
  $('[data-turn]').textContent = turnText(state.turn);
  drawConditions(state.conditions);
  const hit = hitOf(step);
  for (const side of ['opp', 'you']) {
    $(`[data-side="${side}"]`).replaceChildren(...['left', 'right'].map((slot) => { const ref = `${side}.${slot}`; return monCard(state.active[side][slot], ref, step.focus, hit?.ref === ref ? hit : null, moving); }));
    $(`[data-bench="${side}"]`).replaceChildren(...state.bench[side].map((b) => benchMon(side, b)));
    $(`[data-bench-label="${side}"]`).hidden = !state.bench[side].length;
  }
  // The step in words, once, above the field. The game's own line follows where it adds something: read in another
  // language than the page's, or a note the parser wrote itself.
  const line = step.event.type === 'turn' ? { what: '', result: null } : eventLine(step);
  // A disguised Zoroark's step carries its tag between the name and the rest, as in the steps column.
  if (line.as) $('[data-event-what]').replaceChildren(line.who, ' ', el('span', { className: 'pill', textContent: line.as }), ' ', line.text);
  else $('[data-event-what]').textContent = line.what ?? '';
  $('[data-event-result]').textContent = line.result ?? '';
  $('[data-event-result]').classList.toggle('loss', !!line.loss);
  const raw = rawOf(step);
  $('[data-event-raw]').textContent = raw;
  // Its line stays, empty, in a game that has such lines, so the field under it does not move from step to step.
  $('[data-event-raw]').hidden = live() || !(raw || roomFor.raw);
  $('[data-message]').textContent = messageOf(step);
}
const rawOf = (step) => (step.event.type !== 'turn' && (games[gameIndex].match?.language !== getLocale() || step.event.src === 'inferred') ? told(step.event.raw ?? '') : '');

// A saved game's field keeps one height. Beside its steps (wider than 900px) that is the window's, set in app.css.
// Stacked it is that of the game's tallest step (stat changes, items and abilities add lines to a card, the bench
// fills, a long line above the field wraps): every step is drawn once, unseen, to find it; again when the game, the
// window's width or the language changes. A live capture has its picture's shape at least, and more where its cards need it (app.css).
let roomFor = { raw: false };
function keepHeight() {
  const body = $('[data-stage] .stage-body');
  body.style.minHeight = '';
  roomFor = { raw: false };
  if (!replay?.steps.length || live()) return;
  roomFor.raw = replay.steps.some((s) => rawOf(s));
  // Beside its steps the field has the window's height (app.css); only stacked is there a height to find.
  if (matchMedia('(min-width: 901px)').matches) { drawField(replay.steps[at], false); drawArrow(replay.steps[at].focus); fitTurnLabels(); return; }
  let most = 0;
  for (const step of replay.steps) { drawField(step, false); most = Math.max(most, body.offsetHeight); }
  body.style.minHeight = `${most}px`;
  drawField(replay.steps[at], false);
  drawArrow(replay.steps[at].focus); // the cards may stand elsewhere now
  fitTurnLabels();
}
// With many turns a tick is narrower than "T12": such a label is left out, and the turn shown keeps its own.
function fitTurnLabels() {
  for (const b of document.querySelectorAll('[data-turns] .turn-tick')) { b.classList.remove('tight'); const label = b.lastElementChild; b.classList.toggle('tight', label.scrollWidth > label.clientWidth); }
}
// In a window too low for a step the field scrolls in its own box, and the arrow has to follow the cards.
$('[data-stage] .stage-body').addEventListener('scroll', () => { if (replay) drawArrow(replay.steps[at].focus); });
let resized = null;
window.addEventListener('resize', () => { if (replay) { drawArrow(replay.steps[at].focus); fitTurnLabels(); } clearTimeout(resized); resized = setTimeout(() => { if (replay && !$('[data-replay]').hidden) keepHeight(); }, 150); });

function render() {
  const step = replay.steps[at];
  const showing = `${gameIndex}:${step.index}:${step.event.t}:${step.event.type}`;
  const moving = drawn !== showing;
  drawn = showing;
  drawField(step, moving);

  // The step list and the turn bar are built once per game; a step only moves the marks.
  // A clicked step or tick gives up focus, so Space goes on playing and pausing afterwards.
  if (shown.replay !== replay) {
    $('[data-turns]').replaceChildren(...replay.turns.map(({ index, n }) => {
      const inTurn = replay.steps.filter((s) => s.turnIndex === index);
      const b = el('button', { type: 'button', className: 'turn-tick' },
        el('span', { className: 'ticks' }, ...inTurn.map((s) => { const i = el('i'); i.dataset.step = s.index; return i; })),
        el('span', { textContent: index ? t('T{n}', { n }) : t('Start') }));
      b.style.flexGrow = inTurn.length;
      b.setAttribute('aria-label', turnText(index ? n : null));
      b.title = turnText(index ? n : null);
      b.dataset.index = index;
      b.addEventListener('click', () => { b.blur(); go(replay.steps.findIndex((s) => s.turnIndex === index)); });
      return b;
    }));
  }
  // Every turn of the game is listed under its heading, a move with what it did under it. While correcting, the
  // editor stands in place of the current step, so the list is then built again at every step.
  if (shown.replay !== replay || editing || shown.editing) {
    const edit = (s) => el('li', {}, editor({ step: s, index: games[gameIndex].first + s.index, canJoin: !!games[gameIndex].match && games[gameIndex].first > 1, send: sendEdit, close: () => setEditing(false), draft }));
    $('[data-steps]').replaceChildren(...turnGroups(stepRows(replay.steps)).flatMap((g) => {
      const first = g.head?.step;
      // The turn's heading folds the turn to this one line and opens it again; folded, it still says who fainted.
      // What happened before the first choose screen has no turn line of its own, so its heading has no time.
      const words = el('span', { className: 'words', textContent: turnText(first ? first.turn : null) });
      if (first?.event.src === 'manual') words.append(' ', el('span', { className: 'pill warning', textContent: t('edited') }));
      const head = el('button', { type: 'button', className: 'step turn' }, el('span', { className: 'chev' }), words,
        el('span', { className: 'sum' }, ...g.fainted.map((f) => el('span', {}, el('span', { className: `dot ${f.side ?? ''}` }), el('b', { textContent: f.who }), getLocale() === 'en' ? ' ' : null, t('fainted'))),
          ...g.broke.map((f) => el('span', {}, el('span', { className: `dot ${f.side ?? ''}` }), el('b', { textContent: f.who }), getLocale() === 'en' ? ' ' : null, t('lost its illusion', null, 'folded')))),
        el('span', { className: 'time', textContent: first ? clock(first.event.t) : '' }));
      head.dataset.turn = g.turnIndex;
      if (first) head.dataset.index = first.index;
      head.addEventListener('click', () => { head.blur(); chosenTurns = turnToggled(chosenTurns, g.turnIndex, replay.steps[at].turnIndex, heldTurn()); foldTurns(); });
      return [editing && first?.index === at ? edit(first) : el('li', {}, head), ...g.rows.map((row) => {
        const s = row.step;
        if (editing && s.index === at) return edit(s);
        const text = el('span', { className: 'words' }, row.who ? el('b', { textContent: row.who }) : null, row.who && getLocale() === 'en' ? ' ' : null, row.as ? el('span', { className: 'pill', textContent: row.as }) : null, row.as ? ' ' : null, row.text);
        // A step a person changed or added says so.
        if (s.event.src === 'manual') text.append(' ', el('span', { className: 'pill warning', textContent: t('edited') }));
        const b = el('button', { type: 'button', className: `step ${row.kind}${row.under ? ' under' : ''}` },
          row.kind === 'end' || row.under ? null : el('span', { className: `dot ${row.side ?? ''}` }), text, el('span', { className: 'time', textContent: clock(s.event.t) }));
        b.dataset.index = s.index;
        b.addEventListener('click', () => { b.blur(); go(s.index); });
        const li = el('li', {}, b);
        li.dataset.turn = g.turnIndex;
        return li;
      })];
    }));
  }
  shown = { replay, editing };
  $('[data-edit]').setAttribute('aria-pressed', String(editing));
  $('[data-edit]').hidden = live(); // a log that is still being written can't be corrected
  $('[data-revert="panel"]').hidden = !(editing && log.edited);
  mark('[data-steps] button', at, 'step');
  // Coming to another turn opens it and folds the one left. Another game starts with nothing chosen.
  const game = `${log.id}:${gameIndex}`;
  if (turnsOf.game !== game) { turnsOf = { game, turn: step.turnIndex }; chosenTurns = new Map(); }
  chosenTurns = turnsAfterMove(chosenTurns, turnsOf.turn, step.turnIndex);
  turnsOf.turn = step.turnIndex;
  foldTurns();
  mark('[data-turns] button', step.turnIndex, 'true');
  fitTurnLabels();
  for (const i of document.querySelectorAll('[data-turns] i')) { const n = Number(i.dataset.step); i.classList.toggle('done', n < at); i.classList.toggle('now', n === at); }

  const play = $('[data-act="play"]'), playWord = t(playing ? 'Pause' : atNewest() ? 'Replay' : 'Play');
  play.dataset.shows = playing ? 'pause' : atNewest() ? 'replay' : 'play';
  play.setAttribute('aria-label', playWord);
  play.title = t('{what} (Space)', { what: playWord });
  $('[data-act="prev"]').disabled = $('[data-act="start"]').disabled = at === 0;
  $('[data-act="next"]').disabled = atNewest();
  $('[data-act="speed"]').textContent = `${speed}×`;
  renderLive();
  showPanel();
  // Last, because the parts above set how high the list is.
  // In a turn a person folded, its line stands for the step.
  const current = $('[data-steps] li:not([hidden]) > [aria-current], [data-steps] .editor');
  if (current) keepInList(current);
  // A correction is asked for by the person, and in a narrow window its form stands in a list shown whole.
  if (editing) current?.scrollIntoView({ block: 'nearest' });
  drawArrow(step.focus);
}

// Only the turn shown is open; every other turn is one line, until a person opens or folds one (`chosenTurns`).
// A correction is made in the list, so its turn is open whatever was chosen.
let chosenTurns = new Map(), turnsOf = { game: null, turn: null };
const heldTurn = () => (editing ? replay.steps[at].turnIndex : null);
function foldTurns() {
  const shownTurn = replay.steps[at].turnIndex;
  const open = (turn) => turnIsOpen(chosenTurns, turn, shownTurn, heldTurn());
  for (const li of document.querySelectorAll('[data-steps] li[data-turn]')) li.hidden = !open(Number(li.dataset.turn));
  for (const b of document.querySelectorAll('[data-steps] button[data-turn]')) {
    const turn = Number(b.dataset.turn);
    b.setAttribute('aria-expanded', String(open(turn)));
    b.classList.toggle('here', turn === shownTurn);
    // Folded by hand, the turn shown has its line stand for the step.
    if (Number(b.dataset.index) === at || (turn === shownTurn && !open(turn))) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current');
  }
}

// Scrolls the step list, not the page: steps change by themselves (playing, live) while the person looks at something else.
function keepInList(node) {
  const list = $('[data-steps]'), a = node.getBoundingClientRect(), b = list.getBoundingClientRect(), gap = 16, head = 48; // head: the turn's heading above it
  // Something taller than the list (a correction's form) shows its start.
  if (a.top - head < b.top || a.height + gap > b.height) list.scrollTop += a.top - head - b.top;
  else if (a.bottom + gap > b.bottom) list.scrollTop += a.bottom + gap - b.bottom;
}

function stop() { playing = false; clearTimeout(timer); }
function schedule() {
  clearTimeout(timer);
  if (!playing) return;
  timer = setTimeout(() => {
    if (forward()) schedule(); else { stop(); render(); }
  }, STEP_MS / speed);
}
function go(index) { stop(); at = Math.max(0, Math.min(replay.steps.length - 1, index)); render(); }
const actions = {
  start: () => go(0),
  prev: () => go(at - 1),
  next: () => { stop(); if (!forward()) render(); },
  play: () => {
    if (playing) { stop(); render(); return; }
    if (live()) { actions.live(); return; }
    editing = false; // playing and correcting don't go together
    if (atNewest()) at = 0;
    playing = true; render(); schedule();
  },
  live: () => { if (live() && replay) showGame(games.length - 1, Infinity); },
  speed: () => { speed = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]; render(); schedule(); },
};
for (const b of document.querySelectorAll('[data-act]')) b.addEventListener('click', () => actions[b.dataset.act]());
document.addEventListener('keydown', (e) => {
  if (!replay || $('[data-replay]').hidden || e.altKey || e.ctrlKey || e.metaKey || e.target.closest('input, textarea, select')) return;
  if (e.key === 'ArrowLeft') actions.prev();
  else if (e.key === 'ArrowRight') actions.next();
  // On a button or link, Space keeps its own meaning (press it).
  else if (e.key === ' ' && !e.target.closest('button, a')) { e.preventDefault(); actions.play(); }
});

// Corrections. The server applies one (ui/log-edit.mjs) and answers with the whole log again.
// Names to suggest while typing a Pokémon: the English ones are asked for once, the Chinese ones the page has.
let suggested = [];
async function suggestNames() {
  knowNames(); // a name can be typed in Chinese on the English page too
  if (!suggested.length) suggested = await api('/api/pokemon-names').catch(() => []);
  const list = getLocale() === 'en' ? suggested : allNames('pokemon');
  $('#pokemon-names').replaceChildren(...(list.length ? list : suggested).map((value) => el('option', { value })));
}
function setEditing(on) {
  editing = on;
  if (on) {
    stop();
    suggestNames();
  }
  render();
}
function useLog(next, line) {
  log = next;
  games = splitGames(log.events).filter((g) => g.events.length);
  if (nothingToReplay()) return;
  // Show the step at `line` of the log: the game that holds it, or the nearest one.
  let g = games.findLastIndex((x) => x.first <= line);
  if (g < 0) g = 0;
  showGame(g, Math.max(0, Math.min(games[g].events.length - 1, line - games[g].first)));
  const u = new URL(location.href); u.searchParams.set('game', String(g + 1)); history.replaceState(null, '', u);
}
async function sendEdit(edit) {
  const next = await api(`/api/logs/${encodeURIComponent(log.id)}/edit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ rev: log.rev, ...edit }) });
  useLog(next, next.at);
}
$('[data-edit]').addEventListener('click', () => { if (replay && !live()) setEditing(!editing); });
// A log with nothing left to replay (every step deleted) still offers the way back.
function nothingToReplay() {
  const none = !games.length;
  if (none) { $('[data-replay]').hidden = true; say('This turn log has no events to replay.'); }
  $('[data-revert="empty"]').hidden = !(none && log.edited);
  return none;
}
for (const b of document.querySelectorAll('[data-revert]')) {
  b.addEventListener('click', async () => {
    if (!confirm(t('Undo every correction and bring back the turn log as it was first read?'))) return;
    const line = games.length ? games[gameIndex].first + at : 0;
    try { useLog(await api(`/api/logs/${encodeURIComponent(log.id)}/revert`, { method: 'POST' }), line); } catch (e) { say(e); }
  });
}

// The game's own team, from its match line: per set what it holds, and for your in-game team sheet whether its
// stat points are exact.
const SOURCE = { 'team-screen': 'From the in-game team sheet', 'open-sheet': 'From the open team sheet', preview: 'From team preview' };
// Screens (profiles) that read your own team sheet; until they are known a paste is named by what it holds.
let profiles = [], ownSheetProfiles = new Set();
const profilesKnown = api('/api/profiles').then((all) => { profiles = all; ownSheetProfiles = new Set(all.filter((p) => p.teamScreen).map((p) => p.name)); }, () => {});
// "2 HP / 32 Atk" of a paste with its stats in the page's language.
const spsText = (sps) => sps.split('/').map((x) => { const [, n, stat] = /^\s*(\d+)\s+(.+?)\s*$/.exec(x) ?? []; return n ? `${n} ${t(stat)}` : x.trim(); }).join(' / ');
let hasTeam = false; // the game has a team of yours to show, as a tab beside the steps
const copy = (text) => (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(() => say(''), () => say('Could not copy: the browser did not allow it.'));

// While a capture waits for a game, Your team answers whether to queue: what was read of the team menu, and what to
// show it again for (waitView in ui/team-view.mjs). Only for a screen whose team menu is read.
let waiting = null; // the view while the capture waits, else null
let waited = null; // whether it waited at the last look: the tab changes by itself only when that changes
let watched = 'steps'; // the tab that was open when the wait started
const TICK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const hhmm = (at) => { const d = new Date(at * 1000), two = (n) => String(n).padStart(2, '0'); return `${two(d.getHours())}:${two(d.getMinutes())}`; };
function lookForTeam() {
  const reads = live() && !log.stopping && ownSheetProfiles.has(log.source.profile ?? log.readAs);
  waiting = reads && waitsForGame(games ?? [], log.team) ? waitView(log.team, games ?? [], (species) => nameOf('pokemon', species)) : null;
  // Your team opens by itself when the wait starts, and the steps when the leads are out.
  // Whoever was looking at Their sets when the wait started comes back to them.
  if (live() && !!waiting !== waited) {
    waited = !!waiting;
    if (waiting) { watched = panel; panel = 'team'; } else if (panel === 'team') panel = watched === 'sets' ? 'sets' : 'steps';
  }
  if (!live()) waited = null;
  // The game before keeps its result in sight while the next is awaited.
  if (live() && games?.length === 1) $('[data-games]').hidden = !waiting;
  for (const name of ['verdict', 'team-rows', 'team-foot']) $(`[data-${name}]`).hidden = !waiting;
  for (const name of ['team-head', 'team-sets']) $(`[data-${name}]`).hidden = !!waiting;
  if (!waiting) return;
  const v = waiting, box = $('[data-verdict]');
  // Built again only when it says something else: it is read out, and it is looked at every second.
  rebuild(box, JSON.stringify([getLocale(), v.kind, v.mark, v.title, v.text, v.aside]), () => {
    box.className = `verdict ${v.kind}`;
    const mark = el('span', { className: 'mark' }, v.mark ?? '');
    if (!v.mark) mark.innerHTML = TICK;
    box.replaceChildren(mark, el('h3', { textContent: v.title }), el('p', { textContent: v.text }), ...(v.aside ? [el('div', { className: 'aside', textContent: v.aside })] : []));
    for (const node of box.querySelectorAll('h3, p')) node.lang = getLocale(); // the tab's name in it is Chinese either way
  });
  rebuild($('[data-team-rows]'), JSON.stringify([getLocale(), v.sets, Object.keys(log.pokemon)]), () => $('[data-team-rows]').replaceChildren(...(v.sets.length ? v.sets.map(teamRow) : Array.from({ length: 6 }, ghostRow))));
  $('[data-team-foot]').hidden = !v.paste;
  $('[data-team-read]').textContent = !v.at ? '' : games?.length ? t('Read {time}, before game {n}', { time: hhmm(v.at), n: v.before }) : t('Read {time}', { time: hhmm(v.at) });
  $('[data-team-read-copy]').onclick = () => copy(v.paste);
}
const ghostRow = () => { const row = el('li', { className: 'team-row ghost' }, el('span', { className: 'sprite' }), el('div', {}, el('i'), el('i'))); row.setAttribute('aria-hidden', 'true'); return row; };
// One set, quiet: only what was not read, or is another than in the game before, is marked.
function teamRow(s) {
  if (!s.species || s.unsure.includes('species')) return el('li', { className: 'team-row ghost' }, el('span', { className: 'sprite' }), el('div', {}, el('span', { className: 'missing', textContent: t('Pokémon not read') })));
  const lacks = (f) => s.unsure.includes(f), missing = (text) => el('span', { className: 'missing', textContent: t(text) });
  const now = (text, changed) => (changed ? el('span', { className: 'now', textContent: text }) : text);
  const item = lacks('item') ? missing('item not read') : s.item ? [s.changed.item ? el('span', { className: 'was', textContent: nameOf('item', s.changed.item) }) : null, s.changed.item ? ' ' : null, now(nameOf('item', s.item), s.changed.item)] : null;
  const ability = lacks('ability') ? missing('ability not read') : s.ability ? now(nameOf('ability', s.ability), s.changed.ability) : null;
  const sps = lacks('sp') ? missing('Stat points not read') : s.sps ? now(spsText(s.sps), s.changed.sps) : null;
  const nature = lacks('nature') ? missing('nature not read') : s.nature ? now(nameOf('nature', s.nature), s.changed.nature) : null;
  const moves = s.moves.flatMap((m, i) => [i ? ' · ' : null, now(nameOf('move', m), s.changed.moves?.includes(m))]);
  if (s.unsure.some((f) => f.startsWith('move'))) moves.push(moves.length ? ' · ' : null, missing('move not read'));
  const join = (a, b) => [a, a && b ? ' · ' : null, b].flat().filter((x) => x != null);
  return el('li', { className: `team-row${s.changed.species ? ' new' : ''}` }, sprite('team', s.species),
    el('div', {},
      el('div', { className: 'l1' }, el('strong', {}, now(nameOf('pokemon', s.species), s.changed.species)), el('span', {}, ...join(item, ability))),
      sps || nature ? el('div', { className: 'l2' }, ...[sps].flat().filter((x) => x != null), nature ? el('span', {}, sps ? ' · ' : null, nature) : null) : null,
      moves.length ? el('div', { className: 'l3' }, ...moves.filter((x) => x != null)) : null));
}
function showTeam(match) {
  const text = match?.yourTeam;
  const v = teamView(text, { ownSheet: ownSheetProfiles.has(match?.profile) });
  hasTeam = v.sets.length > 0;
  if (!hasTeam) return;
  const screen = v.source === 'team-screen';
  $('[data-team-source]').textContent = `${t(SOURCE[v.source])}${screen ? ` · ${t('{n} of {all} exact', { n: v.exact, all: v.onSheet })}` : ''}`;
  $('[data-team-copy]').onclick = () => copy(text);
  $('[data-team-sets]').replaceChildren(...v.sets.map((s, i) => {
    const picture = sprite(`own.${i}`, s.species); // by its place: a misread team can name one Pokémon twice
    const item = s.item ? [itemIcon(s.item, nameOf('item', s.item)), nameOf('item', s.item)] : [];
    const why = t(s.missing.length > 1 ? 'item and ability not read' : s.missing.length ? `${s.missing[0]} not read` : 'not read');
    if (s.fromPreview) {
      return el('div', { className: 'team-set' }, picture,
        el('div', { className: 'team-set-head' }, el('strong', { textContent: nameOf('pokemon', s.species) })),
        el('div', { className: 'supporting' }, ...item, `${s.item ? ' · ' : ''}${t('from team preview, not on the sheet')}`));
    }
    const pill = screen ? el('span', { className: `pill ${s.exact ? 'good' : 'warning'}`, textContent: t(s.exact ? 'Exact' : 'Stat points not read') }) : null;
    const facts = [!s.item && screen ? t('item not read') : null, s.ability && nameOf('ability', s.ability), s.nature && nameOf('nature', s.nature)].filter(Boolean).join(' · ');
    return el('div', { className: 'team-set' }, picture,
      el('div', { className: 'team-set-head' }, el('strong', { textContent: s.nickname ? `${s.nickname} (${nameOf('pokemon', s.species)})` : nameOf('pokemon', s.species) }), pill),
      s.item || facts ? el('div', { className: 'supporting' }, ...item, `${s.item && facts ? ' · ' : ''}${facts}`) : null,
      screen ? el('div', { className: s.exact ? 'sps' : 'supporting', textContent: s.exact ? spsText(s.sps) : t('Stat points assumed ({why})', { why }) }) : null,
      s.moves.length ? el('div', { className: 'moves' }, ...s.moves.map((m) => el('span', { className: 'pill', textContent: nameOf('move', m) }))) : null);
  }));
}

// The game's buttons, team, summary and heading.
const endOf = (g) => g.events.findLast((e) => e.type === 'end') ?? null;
function gameLabels() {
  const label = (g, i) => t('Game {n}', { n: g.match?.game ?? i + 1 });
  const picker = $('[data-games]');
  picker.hidden = games.length < 2;
  picker.replaceChildren(...games.map((g, i) => {
    // How a game of yours ended stands on its button. A broadcast has no side of yours to win or lose.
    const end = isBroadcast(g.match, g.events) ? null : endOf(g);
    const how = end?.draw ? 'draw' : end?.winner === 'you' ? 'won' : end?.winner === 'opp' ? 'lost' : null;
    const b = el('button', { type: 'button' }, label(g, i), how ? el('span', { className: `pill${how === 'won' ? ' good' : ''}`, textContent: t(how) }) : null);
    b.setAttribute('aria-pressed', String(i === gameIndex));
    b.addEventListener('click', () => selectGame(i));
    return b;
  }));
  nameSides();
  showTeam(games[gameIndex].match);
  showSummary();
  $('[data-title]').textContent = `${log.name ?? log.title}, ${label(games[gameIndex], gameIndex)}`;
}
// Above the field: what the game came to and the Pokémon each side showed. A capture still running has no result yet,
// so only its games are there to pick from.
function showSummary() {
  const saved = !live() && replay?.steps.length > 0;
  $('[data-summary]').hidden = false; // the way back to the list is always there
  for (const node of [$('[data-result]'), $('[data-versus]'), ...document.querySelectorAll('[data-seen]')]) node.hidden = !saved;
  if (!saved) return;
  const { result, turns, seen } = gameSummary(replay), names = sideNames();
  const winner = result?.winner;
  $('[data-result]').textContent = result?.draw ? tn(turns, 'Draw after {n} turn', 'Draw after {n} turns')
    : winner && broadcast() ? tn(turns, '{name} won in {n} turn', '{name} won in {n} turns', { name: names[winner] })
      : winner === 'you' ? tn(turns, 'You won in {n} turn', 'You won in {n} turns')
        : winner === 'opp' ? tn(turns, 'You lost in {n} turn', 'You lost in {n} turns')
          : result?.forfeit ? tn(turns, 'Forfeit after {n} turn', 'Forfeit after {n} turns')
            : tn(turns, 'No result, {n} turn read', 'No result, {n} turns read');
  for (const side of ['you', 'opp']) {
    const host = $(`[data-seen="${side}"]`);
    host.replaceChildren(...seen[side].map((m) => { const box = sprite(`seen.${side}`, m.species); box.classList.toggle('out', m.fainted); box.title = `${nameOf('pokemon', m.species)}${m.fainted ? ` · ${t('fainted')}` : ''}`; return box; }));
    host.setAttribute('aria-label', `${names[side]}: ${listOf(seen[side].map((m) => nameOf('pokemon', m.species)))}`);
  }
}
const pageTitle = () => (log ? t('{title} · Battle · PokéCal Tracker', { title: log.name ?? log.title }) : t('Battle · PokéCal Tracker'));
function showGame(index, stepIndex = 0) {
  stop();
  gameIndex = index;
  replay = buildReplay(games[index].events, games[index].match);
  at = Math.max(0, Math.min(replay.steps.length - 1, stepIndex));
  gameLabels();
  document.title = pageTitle();
  if (!replay.steps.length) { $('[data-replay]').hidden = true; say('This game has no events to replay.'); return; }
  say('');
  $('[data-replay]').hidden = false;
  render();
  keepHeight();
}

// A game picked on the page, also kept in its address.
function selectGame(index) {
  const u = new URL(location.href);
  u.searchParams.set('game', String(index + 1));
  history.replaceState(null, '', u);
  showGame(index);
}

// A broadcast has no side of yours: its sides go by their players' names, or by where they stand.
const broadcast = () => Boolean(games?.[gameIndex]) && isBroadcast(games[gameIndex].match, games[gameIndex].events);
function sideNames() {
  if (!broadcast()) return { you: t('Your side'), opp: t('Their side') };
  const { you, opp } = games[gameIndex].match?.players ?? {};
  return { you: you ?? t('Near side'), opp: opp ?? t('Far side') };
}
function nameSides() {
  const names = sideNames();
  for (const label of document.querySelectorAll('[data-side-label]')) label.textContent = names[label.dataset.sideLabel];
  $('[data-panel="sets"]').textContent = t(broadcast() ? 'Sets' : 'Their sets');
  // The step list marks a side by a dot, not by a word in every row.
  $('[data-legend]').replaceChildren(...['you', 'opp'].map((side) => el('span', {}, el('span', { className: `dot ${side}` }), names[side])));
}

// The panel beside the field: the steps, what the game says of their sets, or your team.
let panel = 'steps';
const sets = theirSets({ host: $('[data-sets-panel]'), sprite: (species, info, side = '') => sprite(`sets${side}`, species, info), go: (index, game) => { if (game && game !== gameIndex + 1) selectGame(game - 1); go(index); }, changed: () => help.again() });
const help = overlay({ sprite: (place, species, info) => sprite(place, species, log.pokemon[species] ?? info), picture: () => ({ video: share.source()?.video, area: share.gameArea(), share: share.shareId() }) });
function showPanel() {
  // A correction is made in the step list. A capture that has read no battle yet has nothing to say of their sets.
  const team = hasTeam || !!waiting;
  const on = editing || (panel === 'sets' && !replay) || (panel === 'team' && !team) ? 'steps' : panel;
  $('[data-panel="sets"]').hidden = !replay;
  $('[data-panel="team"]').hidden = !team;
  $('[data-panel-tabs]').hidden = !replay && !team; // nothing to choose between
  $('[data-steps-panel]').hidden = on !== 'steps';
  $('[data-sets-panel]').hidden = on !== 'sets';
  $('[data-team-panel]').hidden = on !== 'team';
  for (const b of document.querySelectorAll('[data-panel]')) b.setAttribute('aria-pressed', String(b.dataset.panel === on));
  if (on === 'sets') sets.show({ id: log.id, rev: live() ? liveVersion(games) : log.rev, game: gameIndex + 1, step: at, live: live() });
}
// A capture that has read no battle yet has tabs (your team can be known first) but nothing to draw again.
for (const b of document.querySelectorAll('[data-panel]')) b.addEventListener('click', () => { panel = b.dataset.panel; editing = false; if (replay) render(); else showPanel(); });

const LIVE_POLL_MS = 1000;
let liveTimer;
const BEHIND_S = 5; // the log is normally 1 to 3 s behind the game; only more than this is worth a word
const LET_GO_MS = 8_000; // longer than the app takes to call a share paused
const QUIET_MS = 120_000; // no battle for this long: the game area may be wrong
let view = 'video'; // what the person wants to see at the newest step of a shared window: 'video' or 'field'
let fixing = null; // while the game area is being corrected: { area }, null until a corner was moved
let asking = null; // while "Stop capture?" is asked: { leaveTo }
let openedAt = Date.now();
let switching = false, readAsNote = null; // the reader is being started as another screen; what to say about it: { text, until }
const NOTE_MS = 12_000;
const feedingThis = () => live() && share.feeding() === log.id;

// A set of nodes built again only when what they show has changed, so that a button keeps its focus between updates.
const built = new Map();
function rebuild(host, key, build) {
  if (built.get(host) === key) return;
  built.set(host, key);
  build();
}
const button = (textContent, onclick, className = '') => el('button', { type: 'button', textContent, onclick, className });

// The parts of the page that are about the capture: its state, the picture, what is awaited, and the way to stop it.
function renderLive() {
  const on = live(), q = (name) => $(`[data-${name}]`);
  q('replay').classList.toggle('live', on);
  const newest = !replay || atNewest();
  for (const name of ['live', 'live-tools']) q(name).hidden = !on;
  q('stop-question').hidden = !(on && asking);
  q('behind').hidden = !(on && newest && log.behind > BEHIND_S);
  for (const name of ['play', 'speed']) $(`[data-act="${name}"]`).hidden = on;
  $('[data-act="live"]').hidden = !on || newest;
  $('[data-act="next"]').hidden = on && newest;
  q('controls').hidden = on && !replay;
  // Live, one line under the field says what is going on or awaited, with its buttons; a saved battle has its line above.
  q('live-foot').hidden = !on;
  q('event').hidden = on;
  if (on) q('event-raw').hidden = true;
  showSummary();
  // The field's conditions stand on top of the field in a replay; live, under the picture or the field, by the message.
  if (on) q('live-conditions').append(q('field')); else q('field-view').prepend(q('field'));
  const box = q('message-box'), note = q('message-note'), actions = q('message-actions');
  if (!on) {
    lookForTeam();
    fixing = asking = null;
    q('picture').hidden = true; q('field-view').hidden = false; note.hidden = true;
    box.classList.remove('warn');
    help.show(null);
    rebuild(q('picture'), '', () => q('picture').replaceChildren());
    rebuild(actions, '', () => actions.replaceChildren());
    return;
  }

  // Also before the first battle, when nothing else draws the tabs: no correction while it runs.
  editing = false;
  q('edit').hidden = true;
  lookForTeam();
  showPanel();
  const mine = feedingThis(), lost = log.source.shared && !log.stopping && (mine ? !share.sharing() : log.paused);
  if (lost) fixing = null;
  if (asking) q('live-tools').hidden = true;
  const pill = q('live');
  pill.className = `pill ${lost ? 'warning' : newest ? 'danger' : ''}`;
  pill.textContent = t(lost ? 'Paused' : newest ? 'LIVE' : 'Battle continues');
  q('behind').textContent = t('{n} s behind', { n: Math.round(log.behind ?? 0) });
  q('live-stop').disabled = log.stopping;
  q('live-stop').hidden = lost; // Finish says it
  q('live-stop-text').textContent = t(log.stopping ? 'Stopping…' : 'Stop capture');
  q('view').hidden = !mine || lost;
  q('area').hidden = !mine || lost || !newest;

  const last = replay?.steps[at].event;
  const over = newest && last?.type === 'end';
  if (!replay) q('turn').textContent = t('No battle yet');
  else if (waiting && newest) q('turn').textContent = t('Waiting for game {n}', { n: (games.at(-1).match?.game ?? games.length) + 1 });
  else if (over) q('turn').textContent = `${t('Game {n}', { n: games[gameIndex].match?.game ?? gameIndex + 1 })} · ${t(last.draw ? 'draw' : last.winner === 'you' ? 'won' : last.winner === 'opp' ? 'lost' : 'over')}`;

  // The picture, or the field. An earlier turn has only the field: the video is not kept.
  const showsVideo = newest && (mine || !replay) && (view === 'video' || !replay || !!fixing);
  for (const b of document.querySelectorAll('[data-view-as]')) b.setAttribute('aria-pressed', String((b.dataset.viewAs === 'video') === showsVideo));
  $('[data-view-as="field"]').disabled = !replay;
  q('picture').hidden = !showsVideo;
  q('field-view').hidden = showsVideo;
  if (showsVideo) {
    const area = share.gameArea();
    const what = lost || !mine ? (lost ? t('No picture') : t(log.picture ? 'Reading {title}' : 'Waiting for a picture from {title}…', { title: told(log.source.name) })) : null;
    rebuild(q('picture'), what ?? `${shareCount} ${fixing ? 'fix' : JSON.stringify(area)}`, () => {
      if (what) q('picture').replaceChildren(el('p', { className: 'no-picture', textContent: what }));
      else if (fixing) { areaEditor(q('picture'), share.view(), fixing.area ?? area, (next) => { fixing.area = next; }, share.lines); translatePage(); }
      else showArea(q('picture'), share.view(), area);
    });
  }
  // The numbers over the picture go by the newest choose screen as it was last read, and by your team, which can be read later.
  // Floating over the game it goes on while the page shows another step or the field.
  const aside = !newest && help.floats(), front = newest ? last : aside ? (gameIndex === games.length - 1 ? replay : buildReplay(games.at(-1).events, games.at(-1).match)).steps.at(-1)?.event : null;
  const playing = games?.at(-1), choosing = !waiting && front?.type === 'turn' ? front : null, newestTurn = playing?.events.findLast((e) => e.type === 'turn');
  help.show((showsVideo || help.floats()) && mine && !lost && !fixing && replay && !log.stopping && !broadcast()
    ? { host: showsVideo ? q('picture') : null, id: log.id, game: games.length, screen: log.source.profile, choosing: choosing?.n ?? null, rev: newestTurn ? JSON.stringify([liveVersion(games), newestTurn.active, newestTurn.field, playing.match?.yourTeam]) : null }
    : null);

  const say = (text, { warn = false, buttons = [] } = {}) => {
    if (q('message').textContent !== text) q('message').textContent = text;
    box.classList.toggle('warn', warn);
    rebuild(actions, buttons.map(([label]) => label).join('|'), () => actions.replaceChildren(...buttons.map(([label, act, cls]) => button(label, act, cls))));
  };
  note.hidden = !(!newest && mine && !lost && view === 'video');
  note.textContent = t('Earlier turns have no video');
  if (log.stopping) say(t('Stopping. The last text is being read.'));
  else if (fixing) say(t('Is only the game in the box? Drag a corner to fix it.'), { buttons: [[t('Done'), endFixing, 'primary'], [t('Cancel'), () => { fixing = null; renderLive(); }]] });
  else if (lost) say(t('Sharing ended. Your turn log is kept.'), { warn: true, buttons: [[t('Share again'), shareAgain, 'primary'], [t('Finish'), () => endCapture()]] });
  else if (readAsNote && Date.now() < readAsNote.until) say(readAsNote.text(), { warn: !!readAsNote.warn });
  else if (!replay && mine && Date.now() - openedAt > QUIET_MS) say(t('Nothing read yet. In a battle already? Check the box.'), { warn: true, buttons: [[t('Check game area'), startFixing]] });
  else if (!replay && !log.picture) say(t('Waiting for a picture'));
  else if (waiting && newest) say(t('Steps start by themselves when the leads are out.'));
  else if (!replay) say(t('Waiting for a battle. Queue up, and the steps start by themselves.'));
  else if (over) say(t('Waiting for the next game'));
  else say(newest && last.type === 'turn' ? t('Choosing moves') : messageOf(replay.steps[at]));
  if (!replay) {
    q('field').replaceChildren();
    for (const side of ['you', 'opp']) { $(`[data-bench="${side}"]`).replaceChildren(); $(`[data-bench-label="${side}"]`).hidden = true; }
    q('steps').replaceChildren(el('li', { className: 'empty-state', textContent: t('Steps appear here once a battle starts.') }));
  }
}

let shareCount = 0; // which share the picture on the page is of
share.onShareChange(() => { shareCount += 1; if (live()) { renderLive(); followScreen(); } });
function startFixing() { fixing = { area: null }; renderLive(); }
// Done without moving a corner leaves the area what it was, a guess or not.
function endFixing() {
  const { area } = fixing;
  fixing = null;
  if (area) { share.setGameArea(area); share.remember(log.source.profile); } else renderLive();
}
$('[data-area]').addEventListener('click', () => { if (fixing) { fixing = null; renderLive(); } else startFixing(); });
for (const b of document.querySelectorAll('[data-view-as]')) {
  b.addEventListener('click', () => { view = b.dataset.viewAs; fixing = null; if (view === 'video' && replay && !atNewest()) actions.live(); else if (replay) render(); else renderLive(); });
}

// The app keeps looking at the shared picture (share.js). When it reads the game as another screen than the capture
// was started as, on two looks in a row, the capture goes on as that one. The app refuses when the capture's own
// screen was read in its pictures and its log has turns: those are worth keeping, and the page then says what to do
// instead, once for a screen. Otherwise what was written is noise, and the app sets it aside.
let refused = null;
async function followScreen() {
  if (!feedingThis() || log.stopping) return;
  share.wantScreen(log.source.profile);
  const found = share.found();
  if (!found?.sure || found.profile === log.source.profile) { refused = null; return; }
  if (found.times < 2 || switching || refused === found.profile) return;
  const to = profiles.find((p) => p.name === found.profile);
  if (!to) return;
  switching = true;
  try {
    await api(`/api/logs/${encodeURIComponent(log.id)}/screen`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ profile: to.name }) });
    if (!feedingThis()) return;
    log.source = { ...log.source, profile: to.name };
    replay = null; games = []; // the steps shown were the old reader's
    share.feed(log.id, to.aspect);
    share.wantScreen(to.name);
    share.remember(to.name);
    openedAt = Date.now();
    readAsNote = { text: () => t('The picture reads as {screen}. Reading goes on as that.', { screen: screenText(profiles, to.name) }), until: Date.now() + NOTE_MS };
    renderLive();
  } catch (e) { refused = to.name; readAsNote = { text: () => told(e.message), until: Date.now() + NOTE_MS, warn: true }; renderLive(); } finally { switching = false; }
}

// The same capture goes on: its reader has been shown the last picture meanwhile.
async function shareAgain() {
  say(share.ASKING_TEXT);
  try {
    if (!await share.pick()) { say(share.NOTHING_PICKED_TEXT); return; }
    say('');
    // The capture can end while the picker is open; then nothing takes the pictures.
    if (!live() || log.stopping) { share.endShare(); return; }
    const { width, height } = share.source();
    const aspect = profiles.find((p) => p.name === log.source.profile)?.aspect ?? width / height;
    share.chooseGameArea(log.source.profile, aspect);
    share.feed(log.id, aspect); // also from a page opened anew, which has not fed it before
    log.paused = false;
    renderLive();
  } catch (e) { say(e); }
}
// Takes the newest state of a live capture: grown, unchanged or ended.
function useLive(next) {
  const grew = !log || next.rev !== log.rev;
  const was = replay && { game: gameIndex, event: replay.steps[at].event, at, following: atNewest() };
  log = next;
  if (feedingThis()) share.readerReads(!!log.picture);
  if (!live() && share.feeding()) share.endShare(); // the reader is gone, so nothing takes the pictures
  // Pictures still come although this page's share is long gone: another tab feeds the capture now, and closing this
  // one must not end it.
  if (share.lostFor() > LET_GO_MS && !log.paused) share.endShare();
  if (log.state === 'failed') { $('[data-picker]').hidden = $('[data-replay]').hidden = true; say(log.message); return; }
  if (grew || !live()) {
    games = splitGames(log.events ?? []).filter((g) => g.events.length);
    if (games.length) {
      $('[data-picker]').hidden = true;
      const g = !was || was.following ? games.length - 1 : Math.min(was.game, games.length - 1);
      // Reading on can add a step before the one shown, so that one is found again by its time and type.
      const same = was ? games[g].events.findIndex((e) => e.t === was.event.t && e.type === was.event.type && e.side === was.event.side && e.slot === was.event.slot) : -1;
      showGame(g, !was || was.following ? games[g].events.length - 1 : same >= 0 ? same : was.at);
    }
  }
  if (live()) {
    $('[data-replay]').hidden = false;
    if (!games.length) document.title = pageTitle();
    renderLive();
    followScreen();
    liveTimer = setTimeout(watch, LIVE_POLL_MS);
    return;
  }
  // Ended: from here on it is a turn log like any other.
  if (!games.length) { $('[data-picker]').hidden = true; nothingToReplay(); say(log.message ?? log.hint ?? 'No battle was read.'); }
  else if (log.message) { const { message } = log; say('The capture ended early: {why}', { why: () => told(message) }); };
}
let pollFailed = false; // the status line holds a poll's own error: only that is cleared by the next poll that works
async function watch() {
  clearTimeout(liveTimer);
  try {
    const next = await api(`/api/logs/${encodeURIComponent(params.get('id'))}`);
    if (live() && pollFailed) say('');
    pollFailed = false;
    useLive(next);
  } catch (e) {
    say(e); pollFailed = true;
    // Deleted meanwhile: nothing more will come. Any other failure (the app restarting) is asked again.
    if (e.status === 404) { stop(); log = { ...log, state: 'gone' }; share.endShare(); if (replay && !$('[data-replay]').hidden) render(); else $('[data-replay]').hidden = true; return; }
    liveTimer = setTimeout(watch, LIVE_POLL_MS); }
}
// Stopping ends the whole session, so it is asked about once. Leaving the page ends a shared window with it, so that
// asks the same; a capture of a device goes on without the page.
function ask(leaveTo = null) {
  asking = { leaveTo };
  renderLive();
  $('[data-stop-no]').focus();
}
async function endCapture(leaveTo = null) {
  asking = null;
  log.stopping = true;
  if (feedingThis()) share.endShare();
  renderLive();
  try { await api(`/api/logs/${encodeURIComponent(log.id)}/stop`, { method: 'POST' }); } catch (e) { say(e); }
  if (leaveTo) location.href = leaveTo; else watch();
}
$('[data-live-stop]').addEventListener('click', () => ask());
$('[data-stop-no]').addEventListener('click', () => { asking = null; renderLive(); $('[data-live-stop]').focus(); });
$('[data-stop-yes]').addEventListener('click', () => endCapture(asking?.leaveTo));
document.addEventListener('click', (e) => {
  const link = e.target.closest?.('a[href]');
  if (!link || link.getAttribute('href').startsWith('#') || !feedingThis() || e.metaKey || e.ctrlKey || e.shiftKey || link.target) return;
  e.preventDefault();
  if (link.pathname !== location.pathname || link.search) ask(link.href); // the bare link to this very page has nowhere to go
});
window.addEventListener('beforeunload', (e) => { if (feedingThis()) e.preventDefault(); });
window.addEventListener('pagehide', () => { if (feedingThis()) navigator.sendBeacon(`/api/logs/${encodeURIComponent(log.id)}/stop`); });

const LAST_VIEWED = 'pokecal-tracker.battle';
const lastViewed = () => { try { return localStorage.getItem(LAST_VIEWED); } catch { return null; } };
let battles = null; // the list of battles, when the page was opened without one
async function start() {
  const id = params.get('id');
  try {
    if (!id) {
      // Battle with nothing picked opens the capture that is running, else the battle looked at last; the list is
      // one step from either ("Battles" above the field), and is what shows when there is neither.
      if (!params.has('list')) {
        const logs = await api('/api/logs');
        const open = logs.find((s) => s.state === 'live') ?? logs.find((s) => s.state === 'done' && s.id === lastViewed());
        if (open) { location.replace(`./replay.html?id=${encodeURIComponent(open.id)}`); return; }
      }
      battles = battleList($('[data-logs]'), { empty: $('[data-none]'), some: $('[data-add]'), onRemoved: (gone) => { if (gone === lastViewed()) try { localStorage.removeItem(LAST_VIEWED); } catch { /* nothing kept */ } } });
      $('[data-picker]').hidden = false;
      await namesAsked; // the rows are named in the page's language from the first
      await battles.refresh();
      return;
    }
    [log] = await Promise.all([api(`/api/logs/${encodeURIComponent(id)}`), profilesKnown, namesAsked]);
    if (live()) { const first = log; log = undefined; useLive(first); return; }
    if (log.state !== 'done') { say(log.state === 'running' ? 'This video is still being read. Check Import for its progress.' : log.message ?? 'Reading this source failed.'); return; }
    games = splitGames(log.events).filter((g) => g.events.length);
    if (nothingToReplay()) return;
    // Remembered only once there is something to show: the tab comes back to it.
    try { localStorage.setItem(LAST_VIEWED, id); } catch { /* storage is off: Battle then shows the list */ }
    showGame(Math.max(0, Math.min(games.length - 1, Number(params.get('game') ?? 1) - 1)));
  } catch (e) { say(e); }
}
start();

// The heading and the tab's title; showGame names the game in the heading.
function nameThePage() {
  document.title = pageTitle();
  $('[data-title]').textContent = log?.name ?? log?.title ?? t('Battle');
}
// What this page's script drew, again in the other language: the same step, and a correction's form as it was filled in.
onLocaleChange(() => {
  nameThePage();
  nameSides();
  battles?.redraw();
  if (!log) return;
  sets.relabel();
  if (!replay) { if (live()) renderLive(); return; }
  const at = document.querySelector('[data-steps] .editor');
  draft = at?.draft() ?? null;
  shown = {};
  if (editing) suggestNames();
  gameLabels();
  if (replay.steps.length && !$('[data-replay]').hidden) { render(); keepHeight(); }
  draft = null;
});
nameThePage();
nameSides();
