// The overlay over the game's picture on the Battle page, while you choose moves: who is faster, their likely items,
// what your moves do and what theirs do. The app works the numbers out (ui/live-help.mjs); this file draws them and
// looks at the picture four times a second to tell whose move list is open (ui/overlay-model.mjs).
import { nameOf, onLocaleChange, t } from './i18n.mjs';
import { SCREENS, hardest, hitView, itemsShown, menuOf, speedText } from './overlay-model.mjs';
import { $, api, el, itemIcon } from './shared.js';

const SECTIONS = [['speed', 'Speed'], ['items', 'Items'], ['yours', 'Your hits'], ['theirs', 'Their hits']];
const NEEDS_TEAM = new Set(['yours', 'theirs']); // worked out from your own stat points
const KEY = 'pokecal-tracker.overlay'; // the hidden sections, in the browser
const FLOAT_KEY = 'pokecal-tracker.overlay-floats';
const LOOK_MS = 250, LOOK_WIDTH = 960;
const STILL_MS = 2500; // the full screen's buttons go away this long after the pointer stopped, where they cover the game
const GAP_EM = 1.8, SMALLEST = 0.72; // between Their hits and Your hits, and how small the first may be set for it
const SIDE_PX = 72; // their column's width

const span = (className, ...children) => el('span', { className }, ...children);
const xIcon = () => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); s.setAttribute('viewBox', '0 0 12 12'); s.setAttribute('aria-hidden', 'true'); p.setAttribute('d', 'M3 3l6 6M9 3l-6 6'); s.append(p); return s; };

// overlay({ sprite, picture }): sprite(place, species, info) gives a picture of a Pokémon, one for each place; picture()
// -> { video, area } of the shared window. show(about) is called whenever the page is drawn; about: null while there is
// no picture to draw on, or { host, area, id, game, rev, screen, choosing }: the live picture's box, its game's box, what to
// ask the app for (again when rev changes), the profile's name, and the turn whose choose screen is up (else null). host is
// null while the page shows something else: then the overlay stands only where it floats.
// In the desktop app the overlay can float over the game's own window (desktop/float.mjs): the same nodes, in a see-through
// window the app keeps on the game. picture() also says which share it is ({ share }) and floats() whether it floats.
export function overlay({ sprite, picture }) {
  let hidden = new Set();
  try { hidden = new Set(JSON.parse(localStorage.getItem(KEY) ?? '[]').filter((k) => SECTIONS.some(([key]) => key === k))); } catch { /* nothing kept, or not readable */ }
  let about = null, help = null, asked = null, info = {}, menu = null, drawn = null, timer = null, still = null;
  const layer = el('div', { className: 'overlay-layer', hidden: true }), side = el('div', { className: 'overlay-side' });
  const canvas = document.createElement('canvas');
  const switches = $('[data-overlay-switches]'), fill = $('[data-fill]'), over = $('[data-float]');
  const app = window.pokecalFloat ?? null; // desktop/preload.cjs; a browser has none
  let floating = null, lostWindow = false, wantsFloat = false; // floating: the see-through window
  try { wantsFloat = Boolean(app) && localStorage.getItem(FLOAT_KEY) === 'yes'; } catch { /* not readable */ }

  function toggle(key) {
    if (hidden.has(key)) hidden.delete(key); else hidden.add(key);
    try { localStorage.setItem(KEY, JSON.stringify([...hidden])); } catch { /* it holds for this page then */ }
    controls(); draw();
  }

  // ----- the switches, under the picture and beside it on the full screen -----
  const lacksTeam = () => Boolean(help) && !help.theirs.targets.length;
  function switchRow() {
    return SECTIONS.map(([key, name]) => {
      const b = el('button', { type: 'button', className: 'overlay-switch', textContent: t(name), onclick: () => toggle(key) });
      const off = NEEDS_TEAM.has(key) && lacksTeam();
      b.dataset.section = key;
      b.disabled = off;
      if (off) b.title = t('Your stat points are needed');
      b.setAttribute('aria-pressed', String(!hidden.has(key) && !off));
      return b;
    });
  }
  function controls() {
    for (const [host, before] of [[switches, [span('overlay-label', t(lostWindow ? 'The game\'s window was not found' : 'Overlay'))]], [side, [el('button', { type: 'button', textContent: t('Exit'), onclick: leave }), span('overlay-label', t('Overlay'))]]]) {
      const at = host.contains(document.activeElement) ? [...host.querySelectorAll('button')].indexOf(document.activeElement) : -1;
      host.replaceChildren(...before, ...switchRow());
      if (at >= 0) host.querySelectorAll('button')[at]?.focus({ preventScroll: true });
    }
  }

  // ----- the full screen -----
  const isFull = () => Boolean(about?.host) && document.fullscreenElement === about.host;
  function leave() { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); }
  // Where no black is left beside the game, the column stands on it and shows only while the pointer moves.
  function fit() {
    const box = about?.host?.querySelector('.area-view');
    side.classList.toggle('over', !box || about.host.clientWidth - box.getBoundingClientRect().right < SIDE_PX);
  }
  function moved() { side.classList.add('stir'); clearTimeout(still); still = setTimeout(() => side.classList.remove('stir'), STILL_MS); }
  fill.addEventListener('click', () => { about?.host?.requestFullscreen().catch(() => { fill.hidden = true; }); });
  document.addEventListener('fullscreenchange', () => { stand(); if (isFull()) { fit(); moved(); } });
  window.addEventListener('resize', () => { if (isFull()) fit(); });

  // ----- over the game's own window -----
  // A whole screen that is shared would show the overlay to the reader, and there is no window to stand on.
  const sharedAs = () => picture()?.video?.srcObject?.getVideoTracks()[0]?.getSettings() ?? {};
  const canFloat = () => Boolean(app && about) && sharedAs().displaySurface !== 'monitor';
  const floats = () => wantsFloat && canFloat();
  // Its page's body, once that has loaded.
  function floatBody() {
    const { document: d } = floating;
    if (d.readyState !== 'complete' || !d.documentElement.classList.contains('overlay-floats')) return null;
    if (d.body.onmousemove) return d.body;
    // Clicks go through to the game, but for the × of a section.
    let held = false;
    const hold = (on) => { if (on !== held) { held = on; app.hold(on); } };
    d.body.onmousemove = (e) => hold(Boolean(e.target.closest('button')));
    d.documentElement.onmouseleave = () => hold(false);
    floating.onresize = apart;
    return d.body;
  }
  function closeFloat() { if (!floating) return; floating = null; lostWindow = false; app.place(null); controls(); }
  app?.onFound((found) => { lostWindow = Boolean(floating) && !found; controls(); });
  over.addEventListener('click', () => {
    wantsFloat = !wantsFloat;
    try { localStorage.setItem(FLOAT_KEY, wantsFloat ? 'yes' : 'no'); } catch { /* it holds for this page then */ }
    if (about) show(about);
  });
  // Puts the overlay where it belongs: on the full screen, over the game's window, or on the page's picture.
  function stand() {
    if (!about) return;
    if (!floats()) closeFloat(); else if (!floating || floating.closed) floating = window.open('./floating.html', app.name);
    const { video, area, share } = picture() ?? {};
    if (floating && video?.videoWidth && area) {
      const next = { share, source: sharedAs().deviceId ?? null, width: video.videoWidth, height: video.videoHeight, area: { x: area.x, y: area.y, w: area.w, h: area.h } };
      if (JSON.stringify(next) !== JSON.stringify(floating.placed)) { floating.placed = next; app.place(next); }
    }
    const box = floating && !isFull() ? floatBody() : about.host?.querySelector('.area-view');
    if (!box) layer.remove(); else if (layer.parentNode !== box) box.append(layer);
    if (about.host && side.parentElement !== about.host) about.host.append(side);
  }

  // ----- what the app and the picture say -----
  async function load() {
    const key = asked = `${about.id} ${about.game} ${about.rev}`;
    try {
      const got = await api(`/api/logs/${encodeURIComponent(about.id)}/review?game=${about.game}`);
      if (asked !== key) return;
      help = got.help ?? null; info = got.pokemon ?? {}; drawn = null;
    } catch { if (asked !== key) return; help = null; } // Their sets says why; asked again with the next turn
    controls(); draw();
  }
  function look() {
    const { video, area } = picture() ?? {};
    if (!about || (document.hidden && !floating) || !video?.videoWidth || !area) return;
    const width = LOOK_WIDTH, height = Math.max(1, Math.round((width * area.h * video.videoHeight) / (area.w * video.videoWidth)));
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    const g = canvas.getContext('2d', { willReadFrequently: true });
    g.drawImage(video, area.x * video.videoWidth, area.y * video.videoHeight, area.w * video.videoWidth, area.h * video.videoHeight, 0, 0, width, height);
    if (floating) stand();
    menu = menuOf(g.getImageData(0, 0, width, height), SCREENS[about.screen]);
    draw();
  }

  function show(next) {
    const on = next && SCREENS[next.screen] ? next : null;
    if (isFull() && about.host !== on?.host) leave();
    about = on;
    switches.hidden = !about;
    fill.hidden = !about?.host || !document.fullscreenEnabled;
    over.hidden = !canFloat();
    over.setAttribute('aria-pressed', String(floats()));
    if (!about) { clearInterval(timer); timer = null; layer.hidden = true; closeFloat(); layer.remove(); side.remove(); menu = null; return; }
    stand();
    if (isFull()) fit();
    if (about.host) about.host.onpointermove = moved;
    timer ??= setInterval(look, LOOK_MS);
    if (!switches.childElementCount) controls();
    if (about.rev != null && asked !== `${about.id} ${about.game} ${about.rev}`) load();
    draw();
  }

  // ----- the drawing -----
  const mon = (place, side, species) => {
    const s = sprite(`overlay-${place}-${side}`, species, info[species]);
    s.setAttribute('role', 'img');
    s.setAttribute('aria-label', t(side === 'you' ? 'Your {name}' : 'Their {name}', { name: nameOf('pokemon', species) }));
    s.title = s.getAttribute('aria-label');
    return s;
  };
  const hide = (key) => {
    const b = el('button', { type: 'button', className: 'overlay-hide', onclick: () => toggle(key) }, xIcon());
    b.title = t('Hide {section}', { section: t(SECTIONS.find(([k]) => k === key)[1]) });
    b.setAttribute('aria-label', b.title);
    return b;
  };
  const hpBar = ({ stays, may, had, tone }) => { const b = el('i', { className: `overlay-hp ${tone}` }); for (const [k, v] of [['--a', stays], ['--b', may], ['--c', had]]) b.style.setProperty(k, v); return b; };
  const koPill = (ko) => span(`overlay-ko ${ko === 'sure' ? 'sure' : 'chance'}`, ko === 'sure' ? t('KO') : t('KO {n}%', { n: ko }));
  const place = (node, at) => { for (const [k, v] of Object.entries(at)) node.style[k] = `${v}%`; return node; };

  function speedPart(at) {
    return place(el('div', { className: 'overlay-speed shade' }, ...help.speed.map((s, i) => {
      const mine = s.side === 'you', now = mine && menu.chooser === s.slot;
      return span(`one${mine ? ' mine' : ''}${now ? ' now' : ''}`, span('nth', String(i + 1)), mon('speed', s.side, s.species), span('figure', speedText(s)), now ? span('tag', t('you', {}, 'overlay')) : null);
    }), hide('speed')), at);
  }

  function itemsPart(slot, at) {
    const items = itemsShown(help.items[slot] ?? []);
    if (!items.length) return null;
    return place(el('div', { className: 'overlay-items shade' }, ...items.map((item, i) => {
      const name = nameOf('item', item.name), icon = itemIcon(item.name, name);
      icon.classList.add('item');
      icon.setAttribute('role', 'img'); icon.setAttribute('aria-label', name);
      const one = span(i ? '' : 'top', icon, ...(item.seen ? [t('seen')] : [String(Math.round(item.share * 100)), el('small', { textContent: '%' })]));
      one.title = name;
      return one;
    }), hide('items')), at);
  }

  // One line per move, level with its button in the game; one column per target.
  function yoursPart(screen) {
    const mine = help.yours[menu.chooser];
    if (!mine?.moves.length || menu.rows < mine.moves.length || !mine.targets.length) return null;
    const best = hardest(mine.moves), rows = screen.rows.slice(0, mine.moves.length), { right } = screen.help.yours;
    const lane = el('div', { className: `overlay-yours${mine.paste ? ' named' : ''}` });
    for (const [k, v] of [['--right', `${right}%`], ['--first', `${rows[0]}%`], ['--last', `${rows.at(-1)}%`], ['--targets', mine.targets.length]]) lane.style.setProperty(k, v);
    // A pasted team may list its moves in another order than the game: then each line says whose it is.
    const name = (m) => (mine.paste ? span('move', nameOf('move', m.name)) : null);
    lane.append(el('div', { className: 'panel-shade' }, hide('yours')),
      el('div', { className: 'heads' }, mine.paste ? span('') : null, ...mine.targets.map((x) => mon(`yours-${x.slot}`, 'opp', x.species))),
      ...mine.moves.map((m, i) => {
        const line = el('div', { className: 'line' }, name(m));
        line.style.top = `${rows[i]}%`;
        if (m.off) line.append(span('off', t('Fails'), span('why', ` · ${t('not first turn')}`)));
        else for (const [k, h] of (m.hits ?? []).entries()) {
          if (!h) { line.append(span('figure', '–')); continue; }
          const v = hitView(h);
          line.append(span(`figure${best[k] === i ? ' top' : ''}`, v.text, el('small', { textContent: '%' }), v.bar && hpBar(v.bar), v.ko && koPill(v.ko)));
        }
        return line;
      }));
    return lane;
  }

  // The strongest hit of each of them on each of yours.
  function theirsPart(at) {
    const { targets, hitters } = help.theirs, hits = hitters.flatMap((h) => h.hits).filter(Boolean);
    if (!hits.length) return null;
    const unseen = hits.filter((h) => !h.seen).length, mixed = unseen > 0 && unseen < hits.length;
    const grid = el('div', { className: `grid${targets.length > 1 ? ' two' : ''}` });
    const cell = (node, column, row, to = column + 1) => { node.style.gridArea = `${row} / ${column} / ${row + 1} / ${to}`; return node; };
    for (const [k, x] of targets.entries()) grid.append(cell(span('on', t('On {name}', { name: nameOf('pokemon', x.species) })), k ? 5 : 1, 1, k ? 7 : 4));
    if (targets.length > 1) { const rule = span('rule'); rule.style.gridArea = `1 / 4 / ${2 + hitters.length * 2} / 5`; grid.append(rule); }
    for (const [i, from] of hitters.entries()) {
      const row = 2 + i * 2;
      grid.append(cell(mon('theirs', 'opp', from.species), 1, row));
      for (const [k, h] of from.hits.entries()) {
        const column = k ? 5 : 2;
        if (!h) { grid.append(cell(span('dim', '–'), column, row)); continue; }
        const v = hitView(h);
        grid.append(cell(span('move', `${nameOf('move', h.move)}${mixed && !h.seen ? ' ?' : ''}`), column, row),
          cell(span('result', v.ko ? koPill(v.ko) : span('figure', v.text, el('small', { textContent: '%' }))), column + 1, row));
        if (v.bar) grid.append(cell(span('hp-left', hpBar(v.bar)), k ? 5 : 1, row + 1, k ? 7 : 4));
      }
    }
    return place(el('div', { className: 'overlay-theirs shade' }, el('div', { className: 'about', textContent: mixed ? t('? = most used on ladder, not seen yet') : unseen ? t('Most used on ladder · not seen yet') : t('Seen in this game') }), grid, hide('theirs')), at);
  }

  function draw() {
    if (!about) return;
    const screen = SCREENS[about.screen], on = Boolean(help && menu && about.choosing === help.turn);
    layer.hidden = !on;
    const key = on ? JSON.stringify([asked, about.screen, menu, [...hidden], help.missing]) : null;
    if (key === drawn || !on) return;
    drawn = key;
    const { speed, items, theirs } = screen.help, wants = (k) => !hidden.has(k);
    layer.replaceChildren(el('div', { className: 'overlay' }, ...[
      wants('speed') && help.speed.length ? speedPart(speed) : null,
      ...(wants('items') ? ['left', 'right'].map((slot) => itemsPart(slot, items[slot])) : []),
      wants('yours') ? yoursPart(screen) : null,
      wants('theirs') ? theirsPart(theirs) : null,
    ].filter(Boolean)));
    apart();
  }
  // Their hits stands left of Your hits (of the game's move list, with that section away): set smaller when its names
  // do not fit there, and below SMALLEST the names are cut. Said again whenever the picture changes size.
  function apart() {
    const theirs = layer.querySelector('.overlay-theirs'), yours = layer.querySelector('.overlay-yours .panel-shade');
    if (!theirs || !layer.clientWidth) return;
    theirs.style.fontSize = theirs.style.maxWidth = '';
    const box = theirs.getBoundingClientRect(), all = layer.getBoundingClientRect(), gap = GAP_EM * parseFloat(getComputedStyle(theirs).fontSize);
    const edge = yours ? yours.getBoundingClientRect().left : all.left + all.width * (1 - SCREENS[about.screen].help.yours.right / 100), room = edge - gap - box.left;
    if (box.width <= room) return;
    theirs.style.fontSize = `${Math.max(SMALLEST, room / box.width)}em`;
    theirs.style.maxWidth = `${room}px`;
  }
  new ResizeObserver(apart).observe(layer);
  onLocaleChange(() => { drawn = null; controls(); draw(); });

  // again: what the app was asked for changed although the turn did not (a team was pasted, a form chosen).
  return { show, floats: () => Boolean(floating), again() { asked = null; if (about) show(about); } };
}
