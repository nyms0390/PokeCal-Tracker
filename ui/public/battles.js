// The list of battles (the Battles tab with nothing open): a row per game, with search and filters, and the pieces of
// a row that Import shows too.
import { getLocale, nameOf, t, tn, told } from './i18n.mjs';
import { el, say, api, clock } from './shared.js';
import { sidesOf } from './import-model.mjs';
import { filterRows, gameRows, shownName, teamsOf } from './games-model.mjs';

// In the page's language, and in the browser's own form of it (en-GB: 24 Dec).
const dateLocale = () => navigator.languages.find((l) => l.startsWith(getLocale())) ?? getLocale();
const when = (iso) => new Date(iso).toLocaleString(dateLocale(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
export const span = (s) => (s.from != null || s.to != null ? ` ${clock(s.from ?? 0)}–${s.to != null ? clock(s.to) : t('end')}` : '');
// Where a battle came from, under its name. A YouTube video goes by its own title, which is the log's.
const sourceText = ({ source: s, title }) => (s?.kind === 'ocr' ? t('OCR file {name}', { name: s.name }) : s?.kind === 'live' ? t('Live capture, {name}', { name: told(s.name) }) : s?.kind === 'youtube' ? `YouTube · ${title}${span(s)}` : s?.name ?? '');

export function gamePills(games) {
  return games.map((g, i) => {
    const result = g.draw ? 'draw' : g.winner === 'you' ? 'won' : g.winner === 'opp' ? 'lost' : g.forfeit ? 'forfeit' : g.ended ? 'ended' : 'no result';
    // One game needs no number.
    return el('span', { className: `pill${g.winner === 'you' ? ' good' : ''}`, textContent: [games.length > 1 ? t('G{n}', { n: i + 1 }) : null, tn(g.turns, '{n} turn', '{n} turns'), `${g.partial ? t('partial, ') : ''}${t(result)}`].filter(Boolean).join(' · ') });
  });
}

export const replayLink = (s, textContent, className = 'button') => el('a', { className, href: `./replay.html?id=${encodeURIComponent(s.id)}`, textContent });

// What a battle is called: the name a person gave it; else who played, each side by its player's name or the two
// Pokémon it led with; else the import's own title.
export function battleName(s) {
  const sides = s.name ? null : sidesOf(s.games ?? []);
  if (!sides) return [el('span', { textContent: s.name ?? s.title })];
  const side = (x) => (x.player ?? (x.players ? tn(x.players, '{n} player', '{n} players') : x.leads.length ? x.leads.map((n) => nameOf('pokemon', n)).join(' + ') : t('Unknown player')));
  return [el('span', { textContent: side(sides.you) }), el('span', { className: 'vs', textContent: t('vs') }), el('span', { textContent: side(sides.opp) })];
}

const POLL_MS = 2000; // while a capture runs, its games grow
// The choices of the time filter: how many days back, today included.
const SINCE = [['', 'Any time'], ['1', 'Today'], ['7', 'Last 7 days'], ['30', 'Last 30 days']];
const RESULTS = [['', 'Any result'], ['won', 'Won'], ['lost', 'Lost'], ['none', 'No result']];
const RESULT_PILL = { won: ['Won', 'good'], lost: ['Lost', 'bad'], draw: ['Draw', ''], none: ['No result', ''] };

// Draws the list in `host` and keeps it: `empty` is shown in its place while there is nothing and `some` only while
// there is something; onRemoved gets the id of a battle that was deleted. refresh() asks the server again, redraw() draws what is known in the page's language now.
export function battleList(host, { empty, some, onRemoved = () => {} }) {
  let logs = [], timer, sprites = {}, drawn = false;
  const filters = { text: '', result: '', team: '', days: '', starred: false };

  // Save, Delete and the star are drawn, with their word as the tooltip and the battle's name in the label a screen reader says.
  const icon = (d, more = '') => `<svg viewBox="0 0 16 16" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${more}>${d}</svg>`;
  const ICONS = {
    save: icon('<path d="M8 2.5v7.5M4.8 7.2 8 10.4l3.2-3.2M3 13h10"/>'),
    remove: icon('<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5M6.8 7v4M9.2 7v4"/>'),
    star: icon('<path d="M8 1.8l1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6z"/>'),
    edit: icon('<path d="M10.8 2.8l2.4 2.4M3 13l.6-3 7.2-7.2 2.4 2.4L6 12.4z"/>', ' style="width:14px;height:14px"'),
    search: icon('<circle cx="7" cy="7" r="4.2"/><path d="M10.2 10.2 13.5 13.5"/>'),
  };

  // The search and the filters stay the same nodes while the rows are drawn again, so what is being typed is kept.
  const search = el('input', { type: 'search', autocomplete: 'off' });
  const pick = (name) => { const node = el('select', { className: 'chip' }); node.addEventListener('change', () => { filters[name] = node.value; redraw(); }); return node; };
  const result = pick('result'), team = pick('team'), since = pick('days');
  const starred = el('button', { type: 'button', className: 'chip star-filter' });
  const count = el('span', { className: 'count' });
  const tools = el('div', { className: 'battle-tools' }, el('label', { className: 'search', innerHTML: ICONS.search }, search), result, team, since, starred, count);
  const rowsHost = el('div', { className: 'game-rows' });
  search.addEventListener('input', () => { filters.text = search.value; redraw(); });
  starred.addEventListener('click', () => { filters.starred = !filters.starred; redraw(); });
  host.replaceChildren(tools, rowsHost);

  // Filled again only when its choices or their words changed: an open list is not closed under the hand by a redraw.
  const options = (node, list, value) => {
    const sign = JSON.stringify(list);
    if (node.dataset.sign !== sign) { node.dataset.sign = sign; node.replaceChildren(...list.map(([v, text]) => el('option', { value: v, textContent: text }))); }
    node.value = list.some(([v]) => v === value) ? value : '';
  };
  // The tools' words, in the page's language now; a team that is no longer there is no longer asked for.
  function wordTools(rows) {
    search.placeholder = t('Opponent or Pokémon');
    search.setAttribute('aria-label', t('Search the battles'));
    options(result, RESULTS.map(([v, text]) => [v, t(text)]), filters.result);
    result.setAttribute('aria-label', t('Result'));
    options(team, [['', t('Any team')], ...teamsOf(rows).map((x) => [x.key, x.six.slice(0, 2).map((n) => nameOf('pokemon', n)).join(' ')])], filters.team);
    filters.team = team.value;
    team.setAttribute('aria-label', t('Team'));
    options(since, SINCE.map(([v, text]) => [v, t(text)]), filters.days);
    since.setAttribute('aria-label', t('Time'));
    starred.innerHTML = ICONS.star;
    starred.append(t('Starred'));
    starred.setAttribute('aria-pressed', String(filters.starred));
  }

  async function remove(log, called, games) {
    if (!confirm(games > 1 ? t('Delete "{title}" and all {n} of its games?', { title: called, n: games }) : t('Delete "{title}" and its turn log?', { title: called }))) return;
    try { await api(`/api/logs/${encodeURIComponent(log.id)}`, { method: 'DELETE' }); say(''); onRemoved(log.id); } catch (e) { say(e); }
    refresh();
  }

  async function save(log) {
    try {
      const { name, text } = await api(`/api/logs/${encodeURIComponent(log.id)}/file`);
      const link = el('a', { href: URL.createObjectURL(new Blob([text], { type: 'application/x-ndjson' })), download: name });
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      say('');
    } catch (e) { say(e); }
  }

  async function star(row) {
    try { await api(`/api/logs/${encodeURIComponent(row.id)}/star`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ game: row.key, on: !row.starred }) }); say(''); } catch (e) { say(e); }
    refresh();
  }

  // A Pokémon's picture; its initial shows until the picture has loaded, and stays if it can't be fetched.
  function sprite(m) {
    const name = nameOf('pokemon', m.species);
    const box = el('span', { className: `sprite${m.picked ? '' : ' out'}`, textContent: name.slice(0, 1), title: m.picked ? name : t('{name}, not picked', { name }) });
    const id = sprites[m.species] ?? sprites[m.species.replace(/-.*$/, '')];
    if (id) {
      const img = el('img', { alt: '' });
      img.addEventListener('load', () => box.replaceChildren(img), { once: true });
      img.src = `https://play.pokemonshowdown.com/sprites/gen5/${id}.png`;
    }
    return box;
  }
  // A side's six: the two leads, a gap, the others it picked, then those left out, greyed.
  const six = (list) => el('span', { className: 'six' }, ...list.flatMap((m, i) => [i > 0 && list[i - 1].lead && !m.lead ? el('span', { className: 'gap' }) : null, sprite(m)]));

  const removerOf = (log, called, games) => {
    const node = el('button', { type: 'button', className: 'quiet icon', innerHTML: ICONS.remove, title: t('Delete') });
    node.setAttribute('aria-label', t('Delete {title}', { title: called }));
    node.addEventListener('click', () => remove(log, called, games));
    return node;
  };

  // The pencil beside a player's name: the name becomes a box, Enter keeps what was typed and Escape leaves it. Your
  // name is kept on every game of the import, theirs on this game.
  function nameEditor(r, side, shown, holder) {
    const pencil = el('button', { type: 'button', className: 'quiet plain icon edit-name', innerHTML: ICONS.edit, title: t('Correct the name') });
    pencil.setAttribute('aria-label', side === 'you' ? t('Correct your name') : t('Correct the name of {name}', { name: shown }));
    pencil.addEventListener('click', () => {
      const box = el('input', { type: 'text', className: 'name-box', value: r[side].player ?? '', maxLength: 40 });
      box.setAttribute('aria-label', side === 'you' ? t('Your name') : t('Their name'));
      let done = false;
      const keep = async (save) => {
        if (done) return;
        done = true;
        if (save && box.value.trim() !== (r[side].player ?? '')) {
          try { await api(`/api/logs/${encodeURIComponent(r.id)}/players`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ game: r.key, side, name: box.value, all: side === 'you' }) }); say(''); } catch (e) { say(e); }
          return refresh();
        }
        redraw();
      };
      box.addEventListener('keydown', (e) => { if (e.key === 'Enter') keep(true); if (e.key === 'Escape') keep(false); });
      box.addEventListener('blur', () => keep(true));
      holder.replaceChildren(box);
      box.focus();
      box.select();
    });
    return pencil;
  }

  // A game: its result and time, their side, your side, and the star, Save and Delete. The whole row opens the game:
  // their name is the link, stretched over the row (app.css), and the buttons lie above it.
  function gameRow(r, rows) {
    const [word, look] = RESULT_PILL[r.result];
    const time = r.at ? new Date(r.at).toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : '';
    const theirs = r.opp.player ?? t('Name not read'), yours = shownName(r, rows) ?? t('Name not read');
    const called = `${yours} ${t('vs')} ${theirs}`;
    const open = el('a', { className: `open${r.opp.player ? '' : ' unread'}`, href: `./replay.html?id=${encodeURIComponent(r.id)}&game=${r.game + 1}`, textContent: theirs });
    const teamName = r.you.team.length ? el('span', { className: 'pill', textContent: r.you.team.slice(0, 2).map((n) => nameOf('pokemon', n.replace(/-Mega.*$/, ''))).join(' ') }) : null;
    const starButton = el('button', { type: 'button', className: `quiet plain icon star${r.starred ? ' on' : ''}`, innerHTML: ICONS.star, title: r.starred ? t('Remove the star') : t('Star') });
    starButton.setAttribute('aria-label', r.starred ? t('Remove the star from {title}', { title: called }) : t('Star {title}', { title: called }));
    starButton.setAttribute('aria-pressed', String(r.starred));
    starButton.addEventListener('click', () => star(r));
    const saver = el('button', { type: 'button', className: 'quiet plain icon', innerHTML: ICONS.save, title: t('Save as a file') });
    saver.setAttribute('aria-label', t('Save {title} as a file', { title: called }));
    saver.addEventListener('click', () => save(r.log));
    // A running capture's log is still being written, so its names are corrected once it has stopped.
    const theirHead = el('div', { className: 'name' }), yourHead = el('div', { className: 'name' });
    theirHead.append(...[open, r.live ? null : nameEditor(r, 'opp', theirs, theirHead), r.log.name ? el('span', { className: 'pill', textContent: r.log.name }) : null].filter(Boolean));
    yourHead.append(...[el('span', { className: shownName(r, rows) ? '' : 'unread', textContent: yours }), r.live ? null : nameEditor(r, 'you', yours, yourHead), teamName].filter(Boolean));
    const line = el('div', { className: `battle-row game opens ${r.result}` },
      el('div', { className: 'result' }, el('span', { className: `pill ${look}`.trim(), textContent: t(word) }), el('span', { className: 'time', textContent: [time, tn(r.turns, '{n} turn', '{n} turns')].filter(Boolean).join(' · ') }),
        r.log.message ? el('span', { className: 'status-line', textContent: t('Ended early: {why}', { why: told(r.log.message) }) }) : null),
      el('div', { className: 'side' }, theirHead, six(r.opp.six)),
      el('span', { className: 'vs', textContent: t('vs') }),
      el('div', { className: 'side' }, yourHead, six(r.you.six)),
      // A capture that is running is stopped on its own page, not deleted from under it.
      el('span', { className: 'actions' }, starButton, saver, r.live ? null : removerOf(r.log, r.log.name ?? r.log.title ?? called, r.of)));
    line.dataset.id = r.id;
    return line;
  }

  // An import with no game to show: a capture that is running, a reading that failed, a log with no battle.
  function plainRow(r) {
    const s = r.log, failed = s.state === 'failed', live = s.state === 'live';
    const called = s.name ?? battleName(s).map((x) => x.textContent).join(' ');
    const line = el('div', { className: 'battle-row' },
      el('div', {}, el('div', { className: 'name' }, ...battleName(s)), el('div', { className: 'from', textContent: sourceText(s) })),
      failed ? el('span', { className: 'status-line', textContent: told(s.message ?? 'Reading failed.') })
        : live ? el('span', { className: 'games' }, el('span', { className: 'pill danger', textContent: t('LIVE') }), ...gamePills(s.games ?? []))
          : el('span', { className: 'muted', textContent: told(s.message ?? s.hint ?? 'No battle found') }),
      el('span', { className: 'when', textContent: s.created ? when(s.created) : '' }),
      el('span', { className: 'actions' }, live ? replayLink(s, t('Follow'), 'button primary') : removerOf(s, called, 0)));
    line.dataset.id = s.id;
    return line;
  }

  // The day a game was played, as a heading: "Sun 27 Dec", with how its games went.
  function dayHead(day, rows) {
    const won = rows.filter((r) => r.result === 'won').length, lost = rows.filter((r) => r.result === 'lost').length;
    return el('div', { className: 'day' }, el('strong', { textContent: day }),
      el('span', { textContent: [tn(rows.length, '{n} game', '{n} games'), won + lost ? t('{won} won, {lost} lost', { won, lost }) : null].filter(Boolean).join(' · ') }));
  }

  function redraw() {
    drawn = true;
    const all = gameRows(logs);
    empty.hidden = all.length > 0;
    some.hidden = !all.length;
    tools.hidden = !all.some((r) => !r.plain);
    wordTools(all);
    const since = filters.days ? (() => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - (Number(filters.days) - 1)); return d.toISOString(); })() : '';
    const shown = filterRows(all, { ...filters, since }, (n) => nameOf('pokemon', n));
    const games = all.filter((r) => !r.plain).length, kept = shown.filter((r) => !r.plain).length;
    count.textContent = kept < games ? t('{kept} of {all} games', { kept, all: games }) : tn(games, '{n} game', '{n} games');
    const nodes = [];
    let day = null, ofDay = [];
    const dayOf = (r) => (r.at ? new Date(r.at).toLocaleDateString(dateLocale(), { weekday: 'short', day: 'numeric', month: 'short' }) : '');
    for (const r of shown) {
      if (r.plain) { nodes.push(plainRow(r)); continue; }
      if (dayOf(r) !== day) { day = dayOf(r); ofDay = shown.filter((x) => !x.plain && dayOf(x) === day); nodes.push(dayHead(day, ofDay)); }
      nodes.push(gameRow(r, all));
    }
    if (!nodes.length && all.length) nodes.push(el('p', { className: 'muted none-fit', textContent: t('No game fits.') }));
    rowsHost.replaceChildren(...nodes);
  }

  // Asked again every few seconds while a capture runs, also after a request that failed.
  async function refresh() {
    clearTimeout(timer);
    const before = JSON.stringify(logs), had = Object.keys(sprites).length;
    try { [logs, sprites] = await Promise.all([api('/api/logs'), had ? sprites : api('/api/sprites').catch(() => ({}))]); } catch (e) { say(e); }
    // A poll that brought nothing new leaves the rows alone: their pictures and the focus stay.
    if (!drawn || JSON.stringify(logs) !== before || Object.keys(sprites).length !== had) redraw();
    if (logs.some((s) => s.state === 'live')) timer = setTimeout(refresh, POLL_MS);
  }

  return { refresh, redraw };
}
