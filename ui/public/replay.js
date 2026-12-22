// Replay page: plays one game of a turn log step by step. The model (ui/replay-model.mjs) rebuilds the field.
import { buildReplay, splitGames } from './replay-model.mjs';
import { teamView } from './team-view.mjs';
import { stepText, hpText, hpLabel } from './replay-text.mjs';
import { editor } from './edit.js';

import { $, el, say, api, clock } from './shared.js';

const TYPE_COLORS = { Normal: '#a8a77a', Fire: '#ee8130', Water: '#6390f0', Electric: '#d9b100', Grass: '#7ac74c', Ice: '#68b8b4', Fighting: '#c22e28', Poison: '#a33ea1', Ground: '#c9a04f', Flying: '#8f7fe0', Psychic: '#f95587', Bug: '#8a9a1a', Rock: '#b6a136', Ghost: '#735797', Dragon: '#6f35fc', Dark: '#705746', Steel: '#8a8aa8', Fairy: '#d685ad' };
const STATUS = { slp: 'SLP', brn: 'BRN', par: 'PAR', frz: 'FRZ', psn: 'PSN', tox: 'TOX' };
const STAGE = { atk: 'Atk', def: 'Def', spa: 'SpA', spd: 'SpD', spe: 'Spe', accuracy: 'Acc', evasion: 'Eva' };
const FIELD = { weather: (v) => ({ rain: 'Rain', sun: 'Sun', sand: 'Sandstorm', snow: 'Snow' }[v] ?? v), terrain: (v) => `${v[0].toUpperCase()}${v.slice(1)} Terrain` };
const SPEEDS = [0.5, 1, 2, 4];
const STEP_MS = 1400; // one step at 1× speed
const LABEL_EDGE_PX = 90; // keeps the move label inside the field
const SVG = 'http://www.w3.org/2000/svg';

const params = new URLSearchParams(location.search);
let log, games, replay, gameIndex = 0, at = 0, playing = false, speed = 1, timer, editing = false;

// One picture element per side and species for the whole log: each step's cards take the same element, so
// stepping never asks for the picture again. Per side, because both sides can field the same species, and
// an element can only stand in one card.
const sprites = new Map();
function sprite(side, species) {
  const key = `${side}.${species}`;
  if (sprites.has(key)) return sprites.get(key);
  // The initial shows until the sprite has loaded, and stays if it can't be fetched.
  const box = el('span', { className: 'sprite', textContent: species.slice(0, 1) });
  sprites.set(key, box);
  const id = log.pokemon[species]?.spriteId;
  if (!id) return box;
  const img = el('img', { alt: '' });
  img.addEventListener('load', () => box.replaceChildren(img), { once: true });
  img.src = `https://play.pokemonshowdown.com/sprites/gen5/${id}.png`;
  return box;
}

function monCard(mon, ref, focus) {
  if (!mon) return el('div', { className: 'mon empty', textContent: '—' });
  const types = log.pokemon[mon.species]?.types ?? [];
  const pct = mon.hp == null ? null : mon.hp.pct != null ? mon.hp.pct : mon.hp.max ? (mon.hp.cur / mon.hp.max) * 100 : null;
  const tags = [
    ...types.map((t) => { const b = el('span', { className: 'type-badge', textContent: t }); b.style.background = TYPE_COLORS[t] ?? '#777'; return b; }),
    mon.status ? el('span', { className: 'pill status', textContent: STATUS[mon.status] ?? mon.status }) : null,
    mon.fainted ? el('span', { className: 'pill danger', textContent: 'Fainted' }) : null,
    mon.ability ? el('span', { className: 'pill', textContent: mon.ability }) : null,
    mon.item ? el('span', { className: 'pill', textContent: mon.item }) : null,
    ...Object.entries(mon.stages ?? {}).filter(([, v]) => v).map(([k, v]) => el('span', { className: `pill ${v > 0 ? 'good' : 'warning'}`, textContent: `${STAGE[k] ?? k} ${v > 0 ? '+' : ''}${v}` })),
  ];
  // No percentage (HP never read, or read in points with the maximum unknown): a full striped bar, not an empty one.
  const unknown = pct == null && !mon.fainted;
  const bar = el('div', { className: `hp${mon.hpUnread || unknown ? ' unread' : pct != null && pct <= 20 ? ' low' : pct != null && pct <= 50 ? ' mid' : ''}` }, el('div'));
  bar.firstChild.style.width = `${unknown ? 100 : Math.max(0, Math.min(100, pct ?? 0))}%`;
  const card = el('article', { className: `mon${mon.fainted ? ' fainted' : ''}${focus.actor === ref ? ' actor' : ''}${focus.targets.includes(ref) && focus.actor !== ref ? ' target' : ''}` },
    el('div', { className: 'mon-top' }, sprite(ref.split('.')[0], mon.species), el('div', {}, el('div', { className: 'mon-name', textContent: mon.species }), el('div', { className: 'mon-tags' }, ...tags))),
    bar,
    el('div', { className: 'hp-text', textContent: hpLabel(mon) }));
  card.dataset.ref = ref;
  card.setAttribute('aria-label', `${mon.species}, ${mon.fainted ? 'fainted' : `HP ${hpText(mon.hp)}${mon.hpUnread ? ', new value not read' : ''}`}`);
  return card;
}

function drawArrow(focus) {
  const svg = $('[data-arrow]'), label = $('[data-move-label]'), stage = $('[data-stage]');
  for (const line of svg.querySelectorAll('line')) line.remove(); // the arrowhead marker in replay.html stays
  label.hidden = true;
  if (!focus.move) return;
  const box = stage.getBoundingClientRect();
  const centre = (ref) => { const r = stage.querySelector(`[data-ref="${ref}"]`)?.getBoundingClientRect(); return r ? { x: r.left + r.width / 2 - box.left, y: r.top + r.height / 2 - box.top, h: r.height, w: r.width } : null; };
  const from = focus.actor ? centre(focus.actor) : null;
  const points = [];
  for (const t of focus.targets) {
    const to = centre(t);
    if (!from || !to || t === focus.actor) continue;
    // Stop the line at the cards' edges so it never covers their text.
    const dy = to.y - from.y, dx = to.x - from.x;
    const edge = (p) => Math.min(Math.abs(dx) > 1 ? (p.w / 2 + 6) / Math.abs(dx) : Infinity, Math.abs(dy) > 1 ? (p.h / 2 + 6) / Math.abs(dy) : Infinity);
    const ka = Math.min(edge(from), 0.45), kb = Math.min(edge(to), 0.45);
    const a = { x: from.x + dx * ka, y: from.y + dy * ka }, b = { x: to.x - dx * kb, y: to.y - dy * kb };
    const line = document.createElementNS(SVG, 'line');
    for (const [k, v] of [['x1', a.x], ['y1', a.y], ['x2', b.x], ['y2', b.y], ['marker-end', 'url(#arrow-head)']]) line.setAttribute(k, v);
    svg.append(line);
    points.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  }
  const anchor = points[0] ?? (from ? { x: from.x, y: from.y + (from.y < box.height / 2 ? 1 : -1) * (from.h / 2 + 22) } : null);
  if (!anchor) return;
  const effect = focus.effect === 'super' ? el('span', { className: 'pill danger', textContent: 'super effective' }) : focus.effect === 'resisted' ? el('span', { className: 'pill', textContent: 'resisted' }) : focus.effect === 'immune' ? el('span', { className: 'pill', textContent: 'no effect' }) : null;
  label.replaceChildren(focus.move, effect ?? '', focus.crit ? el('span', { className: 'pill warning', textContent: 'critical hit' }) : '');
  label.style.left = `${Math.max(LABEL_EDGE_PX, Math.min(box.width - LABEL_EDGE_PX, anchor.x))}px`;
  label.style.top = `${anchor.y}px`;
  label.hidden = false;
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
  if (atEnd()) showGame(gameIndex + 1, 0, { keepPlaying: true }); else { at += 1; render(); }
  return true;
}
let shown = {}; // what the step list and the turn ticks were last built for
function render() {
  const step = replay.steps[at];
  const state = step.state;
  $('[data-turn]').textContent = state.turn ? `Turn ${state.turn}` : 'Before turn 1';
  $('[data-field]').replaceChildren(...[
    state.field.weather ? el('span', { className: 'pill selected', textContent: `${FIELD.weather(state.field.weather)}${state.field.weatherTurns ? ` · ${state.field.weatherTurns}` : ''}` }) : null,
    state.field.terrain ? el('span', { className: 'pill good', textContent: FIELD.terrain(state.field.terrain) }) : null,
    state.field.trickRoom ? el('span', { className: 'pill selected', textContent: 'Trick Room' }) : null,
    ...['you', 'opp'].filter((s) => state.field.tailwind?.[s]).map((s) => el('span', { className: 'pill selected', textContent: `Tailwind: ${s === 'you' ? 'yours' : 'theirs'}` })),
    ...['you', 'opp'].flatMap((s) => (state.field.screens?.[s] ?? []).map((x) => el('span', { className: 'pill selected', textContent: `${x}: ${s === 'you' ? 'yours' : 'theirs'}` }))),
  ].filter(Boolean));
  for (const side of ['opp', 'you']) $(`[data-side="${side}"]`).replaceChildren(...['left', 'right'].map((slot) => monCard(state.active[side][slot], `${side}.${slot}`, step.focus)));
  $('[data-message]').textContent = step.event.type === 'turn' ? `Turn ${step.event.n}` : step.event.raw || stepText(step);
  const bench = ['you', 'opp'].flatMap((side) => state.bench[side].map((b) => el('span', { className: `pill${b.fainted ? ' danger' : ''}`, textContent: `${side === 'opp' ? 'Their ' : ''}${b.species} · ${b.fainted ? 'fainted' : hpLabel(b)}` })));
  $('[data-bench]').replaceChildren(...(bench.length ? [el('span', { className: 'caption', textContent: 'Bench' }), ...bench] : []));

  const inTurn = replay.steps.filter((s) => s.turnIndex === step.turnIndex);
  $('[data-steps-title]').textContent = step.turn ? `Turn ${step.turn}` : 'Before turn 1';
  $('[data-steps-count]').textContent = `${inTurn.indexOf(step) + 1} / ${inTurn.length}`;
  // The step list is built once per turn and the turn ticks once per game; a step only moves the marks.
  // A clicked step or tick gives up focus, so Space goes on playing and pausing afterwards.
  if (shown.replay !== replay) {
    $('[data-turns]').replaceChildren(...replay.turns.map(({ index, n }) => {
      const b = el('button', { type: 'button', className: 'turn-tick', textContent: index ? `T${n}` : 'Start' });
      b.setAttribute('aria-label', index ? `Turn ${n}` : 'Before turn 1');
      b.dataset.index = index;
      b.addEventListener('click', () => { b.blur(); go(replay.steps.findIndex((s) => s.turnIndex === index)); });
      return b;
    }));
  }
  // While correcting, the editor stands in place of the current step, so the list follows every step.
  if (shown.replay !== replay || shown.turnIndex !== step.turnIndex || editing || shown.editing) {
    $('[data-steps]').replaceChildren(...inTurn.map((s) => {
      if (editing && s.index === at) return el('li', {}, editor({ step: s, index: games[gameIndex].first + s.index, canJoin: !!games[gameIndex].match && games[gameIndex].first > 1, send: sendEdit, close: () => setEditing(false) }));
      const words = el('span', { textContent: stepText(s) });
      // A step a person changed or added says so.
      if (s.event.src === 'manual') words.append(' ', el('span', { className: 'pill warning', textContent: 'edited' }));
      const b = el('button', { type: 'button', className: 'step' }, el('span', { className: 'time', textContent: clock(s.event.t) }), words);
      b.dataset.index = s.index;
      b.addEventListener('click', () => { b.blur(); go(s.index); });
      return el('li', {}, b);
    }));
  }
  shown = { replay, turnIndex: step.turnIndex, editing };
  $('[data-edit]').setAttribute('aria-pressed', String(editing));
  $('[data-edit]').hidden = live(); // a log that is still being written can't be corrected
  $('[data-revert="panel"]').hidden = !(editing && log.edited);
  mark('[data-steps] button', at, 'step');
  mark('[data-turns] button', step.turnIndex, 'true');
  $('[data-steps] [aria-current], [data-steps] .editor')?.scrollIntoView({ block: 'nearest' });

  const play = $('[data-act="play"]');
  play.textContent = playing ? 'Pause' : !atNewest() ? 'Play' : live() ? 'Live' : 'Replay';
  play.disabled = live() && !playing && atNewest();
  $('[data-act="prev"]').disabled = $('[data-act="start"]').disabled = at === 0;
  $('[data-act="next"]').disabled = atNewest();
  $('[data-act="speed"]').textContent = `${speed}×`;
  drawArrow(step.focus);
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
    if (live() && atNewest()) return; // nothing newer to play
    editing = false; // playing and correcting don't go together
    if (atNewest()) at = 0;
    playing = true; render(); schedule();
  },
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
window.addEventListener('resize', () => { if (replay) drawArrow(replay.steps[at].focus); });

// Corrections. The server applies one (ui/log-edit.mjs) and answers with the whole log again.
function setEditing(on) {
  editing = on;
  if (on) {
    stop();
    // Names to suggest while typing a Pokémon, asked for once.
    const names = $('#pokemon-names');
    if (!names.childElementCount) api('/api/pokemon-names').then((all) => names.replaceChildren(...all.map((n) => el('option', { value: n }))), () => {});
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
$('[data-edit]').addEventListener('click', () => setEditing(!editing));
// A log with nothing left to replay (every step deleted) still offers the way back.
function nothingToReplay() {
  const none = !games.length;
  if (none) { $('[data-replay]').hidden = true; say('This turn log has no events to replay.'); }
  $('[data-revert="empty"]').hidden = !(none && log.edited);
  return none;
}
for (const b of document.querySelectorAll('[data-revert]')) {
  b.addEventListener('click', async () => {
    if (!confirm('Undo every correction and bring back the turn log as it was first read?')) return;
    const line = games.length ? games[gameIndex].first + at : 0;
    try { useLog(await api(`/api/logs/${encodeURIComponent(log.id)}/revert`, { method: 'POST' }), line); } catch (e) { say(e.message); }
  });
}

// The game's own team, from its match line: per set what it holds, and for your in-game team sheet whether its
// stat points are exact.
const SOURCE = { 'team-screen': 'From the in-game team sheet', 'open-sheet': 'From the open team sheet', preview: 'From team preview' };
// Screens (profiles) that read your own team sheet; until they are known a paste is named by what it holds.
let ownSheetProfiles = new Set();
const profilesKnown = api('/api/profiles').then((all) => { ownSheetProfiles = new Set(all.filter((p) => p.teamScreen).map((p) => p.name)); }, () => {});
function showTeam(match) {
  const text = match?.yourTeam;
  const v = teamView(text, { ownSheet: ownSheetProfiles.has(match?.profile) });
  $('[data-team]').hidden = !v.sets.length;
  if (!v.sets.length) return;
  const screen = v.source === 'team-screen';
  $('[data-team-source]').textContent = `${SOURCE[v.source]}${screen ? ` · ${v.exact} of ${v.onSheet} exact ·` : ' ·'}`;
  $('[data-team-copy]').onclick = () => (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(() => say(''), () => say('Could not copy: the browser did not allow it.'));
  $('[data-team-sets]').replaceChildren(...v.sets.map((s) => {
    const why = s.missing.length ? `${s.missing.join(' and ')} not read` : 'not read';
    if (s.fromPreview) {
      return el('div', { className: 'team-set' },
        el('div', { className: 'team-set-head' }, el('strong', { textContent: s.species })),
        el('div', { className: 'supporting', textContent: [s.item, 'from team preview, not on the sheet'].filter(Boolean).join(' · ') }));
    }
    const pill = screen ? el('span', { className: `pill ${s.exact ? 'good' : 'warning'}`, textContent: s.exact ? 'Exact' : 'Stat points not read' }) : null;
    const facts = [s.item ?? (screen ? 'item not read' : null), s.ability, s.nature].filter(Boolean).join(' · ');
    return el('div', { className: 'team-set' },
      el('div', { className: 'team-set-head' }, el('strong', { textContent: s.nickname ? `${s.nickname} (${s.species})` : s.species }), pill),
      facts ? el('div', { className: 'supporting', textContent: facts }) : null,
      screen ? el('div', { className: s.exact ? 'sps' : 'supporting', textContent: s.exact ? s.sps : `Stat points assumed (${why})` }) : null,
      s.moves.length ? el('div', { className: 'moves' }, ...s.moves.map((m) => el('span', { className: 'pill', textContent: m }))) : null);
  }));
}

function showGame(index, stepIndex = 0, { keepPlaying = false } = {}) {
  if (!keepPlaying) stop(); // the step already waited for comes when it was due
  gameIndex = index;
  replay = buildReplay(games[index].events, games[index].match);
  at = Math.max(0, Math.min(replay.steps.length - 1, stepIndex));
  const label = (g, i) => `Game ${g.match?.game ?? i + 1}`;
  const picker = $('[data-games]');
  picker.hidden = games.length < 2;
  picker.replaceChildren(...games.map((g, i) => {
    const b = el('button', { type: 'button', textContent: label(g, i) });
    b.setAttribute('aria-pressed', String(i === index));
    b.addEventListener('click', () => { const u = new URL(location.href); u.searchParams.set('game', String(i + 1)); history.replaceState(null, '', u); showGame(i); });
    return b;
  }));
  showTeam(games[index].match);
  $('[data-title]').textContent = `${log.title}, ${label(games[index], index)}`;
  document.title = `${log.title} · Replay · PokéCal Tracker`;
  if (!replay.steps.length) { $('[data-replay]').hidden = true; say('This game has no events to replay.'); return; }
  say('');
  $('[data-replay]').hidden = false;
  render();
}

const LIVE_POLL_MS = 1000;
let liveTimer;
// What the page says about the capture itself, beside the battle.
function showLive() {
  for (const sel of ['[data-live]', '[data-live-source]', '[data-live-stop]']) $(sel).hidden = !live();
  $('[data-behind]').hidden = !(live() && log.behind != null);
  if (!live()) return;
  $('[data-live-source]').textContent = log.source.name;
  $('[data-behind]').textContent = `${Number(log.behind ?? 0).toFixed(1)} s behind`;
  const stop = $('[data-live-stop]');
  stop.disabled = log.stopping;
  stop.textContent = log.stopping ? 'Stopping…' : 'Stop';
}
// Takes the newest state of a live capture: grown, unchanged or ended.
function useLive(next) {
  const grew = !log || next.rev !== log.rev;
  const was = replay && { game: gameIndex, event: replay.steps[at].event, at, following: atNewest() && !playing };
  log = next;
  showLive();
  if (log.state === 'failed') { $('[data-picker]').hidden = $('[data-replay]').hidden = true; say(log.message); return; }
  if (grew || !live()) {
    games = splitGames(log.events ?? []).filter((g) => g.events.length);
    if (games.length) {
      $('[data-picker]').hidden = true;
      const g = !was || was.following ? games.length - 1 : Math.min(was.game, games.length - 1);
      // Reading on can add a step before the one shown, so that one is found again by its time and type.
      const same = was ? games[g].events.findIndex((e) => e.t === was.event.t && e.type === was.event.type && e.side === was.event.side && e.slot === was.event.slot) : -1;
      showGame(g, !was || was.following ? games[g].events.length - 1 : same >= 0 ? same : was.at, { keepPlaying: live() });
    }
  }
  if (live()) {
    if (!games.length) {
      $('[data-replay]').hidden = true;
      $('[data-picker]').hidden = false;
      $('[data-picker]').textContent = log.picture ? `Reading ${log.source.name}. The battle shows here with its first text.` : `Waiting for a picture from ${log.source.name}…`;
    }
    liveTimer = setTimeout(watch, LIVE_POLL_MS);
    return;
  }
  // Ended: from here on it is a turn log like any other.
  if (!games.length) { $('[data-picker]').hidden = true; nothingToReplay(); say(log.message ?? log.hint ?? 'No battle was read.'); }
  else if (log.message) say(`The capture ended early: ${log.message}`);
}
async function watch() {
  clearTimeout(liveTimer);
  try {
    const next = await api(`/api/logs/${encodeURIComponent(params.get('id'))}`);
    if (live()) say('');
    useLive(next);
  } catch (e) {
    say(e.message);
    // Deleted meanwhile: nothing more will come. Any other failure (the app restarting) is asked again.
    if (e.status === 404) { stop(); log = { ...log, state: 'gone' }; showLive(); if (replay && !$('[data-replay]').hidden) render(); else $('[data-picker]').hidden = true; return; }
    liveTimer = setTimeout(watch, LIVE_POLL_MS); }
}
$('[data-live-stop]').addEventListener('click', async () => {
  log.stopping = true;
  showLive();
  try { await api(`/api/logs/${encodeURIComponent(log.id)}/stop`, { method: 'POST' }); } catch (e) { say(e.message); }
  watch();
});

async function start() {
  const id = params.get('id');
  try {
    if (!id) {
      const logs = (await api('/api/logs')).filter((s) => s.state === 'done' || s.state === 'live');
      const picker = $('[data-picker]');
      picker.hidden = false;
      picker.replaceChildren(...(logs.length
        ? [el('h2', { textContent: 'Pick a turn log' }), el('div', { className: 'picker-list' }, ...logs.map((s) => el('a', { className: 'button', href: `./replay.html?id=${encodeURIComponent(s.id)}`, textContent: s.state === 'live' ? `${s.title} · live now` : s.title })))]
        : [el('p', { textContent: 'No turn logs yet.' }), el('a', { className: 'button', href: './', textContent: 'Import one' })]));
      return;
    }
    [log] = await Promise.all([api(`/api/logs/${encodeURIComponent(id)}`), profilesKnown]);
    if (live()) { const first = log; log = undefined; useLive(first); return; }
    if (log.state !== 'done') { say(log.state === 'running' ? 'This video is still being read. Check Import for its progress.' : log.message ?? 'Reading this source failed.'); return; }
    games = splitGames(log.events).filter((g) => g.events.length);
    if (nothingToReplay()) return;
    showGame(Math.max(0, Math.min(games.length - 1, Number(params.get('game') ?? 1) - 1)));
  } catch (e) { say(e.message); }
}
start();
