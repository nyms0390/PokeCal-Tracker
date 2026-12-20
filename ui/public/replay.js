// Replay page: plays one game of a turn log step by step. The model (ui/replay-model.mjs) rebuilds the field.
import { buildReplay, splitGames, hpText } from './replay-model.mjs';

const $ = (sel) => document.querySelector(sel);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null));
  return node;
};
const statusLine = $('[data-status]');
const say = (text) => { statusLine.textContent = text ?? ''; statusLine.hidden = !text; };
const TYPE_COLORS = { Normal: '#a8a77a', Fire: '#ee8130', Water: '#6390f0', Electric: '#d9b100', Grass: '#7ac74c', Ice: '#68b8b4', Fighting: '#c22e28', Poison: '#a33ea1', Ground: '#c9a04f', Flying: '#8f7fe0', Psychic: '#f95587', Bug: '#8a9a1a', Rock: '#b6a136', Ghost: '#735797', Dragon: '#6f35fc', Dark: '#705746', Steel: '#8a8aa8', Fairy: '#d685ad' };
const STATUS = { slp: 'SLP', brn: 'BRN', par: 'PAR', frz: 'FRZ', psn: 'PSN', tox: 'TOX' };
const STAGE = { atk: 'Atk', def: 'Def', spa: 'SpA', spd: 'SpD', spe: 'Spe', accuracy: 'Acc', evasion: 'Eva' };
const FIELD = { weather: (v) => ({ rain: 'Rain', sun: 'Sun', sand: 'Sandstorm', snow: 'Snow' }[v] ?? v), terrain: (v) => `${v[0].toUpperCase()}${v.slice(1)} Terrain` };
const SPEEDS = [0.5, 1, 2, 4];
const SVG = 'http://www.w3.org/2000/svg';
const clock = (s) => (typeof s === 'number' ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '');

const params = new URLSearchParams(location.search);
let log, games, replay, gameIndex = 0, at = 0, playing = false, speed = 1, timer;

async function api(path) {
  const res = await fetch(path);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `The tracker app answered ${res.status}.`);
  return data;
}

function sprite(species) {
  // The initial shows until the sprite has loaded, and stays if it can't be fetched.
  const box = el('span', { className: 'sprite', textContent: species.slice(0, 1) });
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
    el('div', { className: 'mon-top' }, sprite(mon.species), el('div', {}, el('div', { className: 'mon-name', textContent: mon.species }), el('div', { className: 'mon-tags' }, ...tags))),
    bar,
    el('div', { className: 'hp-text', textContent: mon.hpUnread ? `${hpText(mon.hp)} → not read` : mon.hp == null ? 'HP not read' : mon.hp.pct == null && mon.hp.max == null ? `${mon.hp.cur} HP` : hpText(mon.hp) }));
  card.dataset.ref = ref;
  card.setAttribute('aria-label', `${mon.species}, ${mon.fainted ? 'fainted' : `HP ${hpText(mon.hp)}${mon.hpUnread ? ', new value not read' : ''}`}`);
  return card;
}

function drawArrow(focus) {
  const svg = $('[data-arrow]'), label = $('[data-move-label]'), stage = $('[data-stage]');
  const head = document.createElementNS(SVG, 'marker');
  for (const [k, v] of [['id', 'arrow-head'], ['viewBox', '0 0 10 10'], ['refX', '8'], ['refY', '5'], ['markerWidth', '5'], ['markerHeight', '5'], ['orient', 'auto']]) head.setAttribute(k, v);
  const tip = document.createElementNS(SVG, 'path');
  tip.setAttribute('d', 'M0 0 L10 5 L0 10 z');
  head.append(tip);
  svg.replaceChildren(head);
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
  label.style.left = `${Math.max(90, Math.min(box.width - 90, anchor.x))}px`;
  label.style.top = `${anchor.y}px`;
  label.hidden = false;
}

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
  $('[data-message]').textContent = step.event.type === 'turn' ? `Turn ${step.event.n}` : step.event.raw || step.text;
  const bench = ['you', 'opp'].flatMap((side) => state.bench[side].map((b) => el('span', { className: `pill${b.fainted ? ' danger' : ''}`, textContent: `${side === 'opp' ? 'Their ' : ''}${b.species}${b.fainted ? ' · fainted' : ''}` })));
  $('[data-bench]').replaceChildren(...(bench.length ? [el('span', { className: 'caption', textContent: 'Bench' }), ...bench] : []));

  const inTurn = replay.steps.filter((s) => s.turnIndex === step.turnIndex);
  $('[data-steps-title]').textContent = step.turn ? `Turn ${step.turn}` : 'Before turn 1';
  $('[data-steps-count]').textContent = `${inTurn.indexOf(step) + 1} / ${inTurn.length}`;
  $('[data-steps]').replaceChildren(...inTurn.map((s) => {
    const b = el('button', { type: 'button', className: `step${s.index < at ? ' done' : ''}` }, el('span', { className: 'time', textContent: clock(s.event.t) }), el('span', { textContent: s.text }));
    if (s.index === at) b.setAttribute('aria-current', 'step');
    b.addEventListener('click', () => go(s.index));
    return el('li', {}, b);
  }));
  $('[data-steps] [aria-current]')?.scrollIntoView({ block: 'nearest' });

  $('[data-turns]').replaceChildren(...replay.turns.map(({ index, n }) => {
    const b = el('button', { type: 'button', className: `turn-tick${index < step.turnIndex ? ' done' : ''}`, textContent: index ? `T${n}` : 'Start' });
    b.setAttribute('aria-label', index ? `Turn ${n}` : 'Before turn 1');
    if (index === step.turnIndex) b.setAttribute('aria-current', 'true');
    b.addEventListener('click', () => go(replay.steps.findIndex((s) => s.turnIndex === index)));
    return b;
  }));
  const play = $('[data-act="play"]');
  play.textContent = playing ? 'Pause' : at >= replay.steps.length - 1 ? 'Replay' : 'Play';
  $('[data-act="prev"]').disabled = $('[data-act="start"]').disabled = at === 0;
  $('[data-act="next"]').disabled = at >= replay.steps.length - 1;
  $('[data-act="speed"]').textContent = `${speed}×`;
  drawArrow(step.focus);
}

function stop() { playing = false; clearTimeout(timer); }
function schedule() {
  clearTimeout(timer);
  if (!playing) return;
  timer = setTimeout(() => {
    if (at >= replay.steps.length - 1) { stop(); render(); return; }
    at += 1; render(); schedule();
  }, 1400 / speed);
}
function go(index) { stop(); at = Math.max(0, Math.min(replay.steps.length - 1, index)); render(); }
const actions = {
  start: () => go(0),
  prev: () => go(at - 1),
  next: () => go(at + 1),
  play: () => {
    if (playing) { stop(); render(); return; }
    if (at >= replay.steps.length - 1) at = 0;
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

function showGame(index) {
  stop();
  gameIndex = index;
  replay = buildReplay(games[index].events, games[index].match);
  at = 0;
  const label = (g, i) => `Game ${g.match?.game ?? i + 1}`;
  const picker = $('[data-games]');
  picker.hidden = games.length < 2;
  picker.replaceChildren(...games.map((g, i) => {
    const b = el('button', { type: 'button', textContent: label(g, i) });
    b.setAttribute('aria-pressed', String(i === index));
    b.addEventListener('click', () => { const u = new URL(location.href); u.searchParams.set('game', String(i + 1)); history.replaceState(null, '', u); showGame(i); });
    return b;
  }));
  $('[data-title]').textContent = `${log.title}, ${label(games[index], index)}`;
  document.title = `${log.title} · Replay · PokéCal Tracker`;
  if (!replay.steps.length) { $('[data-replay]').hidden = true; say('This game has no events to replay.'); return; }
  say('');
  $('[data-replay]').hidden = false;
  render();
}

async function start() {
  const id = params.get('id');
  try {
    if (!id) {
      const logs = (await api('/api/logs')).filter((s) => s.state === 'done');
      const picker = $('[data-picker]');
      picker.hidden = false;
      picker.replaceChildren(...(logs.length
        ? [el('h2', { textContent: 'Pick a turn log' }), el('div', { style: 'display: flex; flex-direction: column; gap: 8px; align-items: center; margin-top: 12px' }, ...logs.map((s) => el('a', { className: 'button', href: `./replay.html?id=${encodeURIComponent(s.id)}`, textContent: s.title })))]
        : [el('p', { textContent: 'No turn logs yet.' }), el('a', { className: 'button', href: './', textContent: 'Import one' })]));
      return;
    }
    log = await api(`/api/logs/${encodeURIComponent(id)}`);
    if (log.state !== 'done') { say(log.state === 'running' ? 'This video is still being read. Check Import for its progress.' : log.message ?? 'Reading this source failed.'); return; }
    games = splitGames(log.events).filter((g) => g.events.length);
    if (!games.length) { say('This turn log has no events to replay.'); return; }
    showGame(Math.max(0, Math.min(games.length - 1, Number(params.get('game') ?? 1) - 1)));
  } catch (e) { say(e.message); }
}
start();
