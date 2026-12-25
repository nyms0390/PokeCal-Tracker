// The list of battles (the Battle tab with nothing open), and the pieces of a row that Import shows too.
import { getLocale, nameOf, t, tn, told } from './i18n.mjs';
import { el, say, api, clock } from './shared.js';
import { battlesOf, sidesOf } from './import-model.mjs';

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
// Draws the list in `host` and keeps it: `empty` is shown in its place while there is nothing; onRemoved gets the id of a
// battle that was deleted. refresh() asks the server again, redraw() draws what is known in the page's language now.
export function battleList(host, { empty, onRemoved = () => {} }) {
  let logs = [], timer, stopped = false;
  // The battle whose name is being typed: { id, value }. Its row shows the form in place of the name, also when the
  // list is drawn again (a capture grew, another row was deleted, the language changed); what was typed stays.
  let renaming = null;

  function nameForm(s) {
    const input = el('input', { type: 'text', value: renaming.value, maxLength: 120, autocomplete: 'off' });
    input.setAttribute('aria-label', t('Name of this battle'));
    input.placeholder = t('Empty: named by who played');
    input.addEventListener('input', () => { renaming.value = input.value; });
    const form = el('form', { className: 'name-form' }, input, el('button', { type: 'submit', textContent: t('Save') }), el('button', { type: 'button', className: 'link', textContent: t('Cancel') }));
    const close = () => { renaming = null; refresh(); };
    form.lastChild.addEventListener('click', close);
    input.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      try { await api(`/api/logs/${encodeURIComponent(s.id)}/name`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: input.value }) }); say(''); } catch (err) { say(err); }
      close();
    });
    return form;
  }

  async function remove(s, called) {
    if (!confirm(t('Delete "{title}" and its turn log?', { title: called }))) return;
    try { await api(`/api/logs/${encodeURIComponent(s.id)}`, { method: 'DELETE' }); say(''); onRemoved(s.id); } catch (e) { say(e); }
    refresh();
  }

  function row(s) {
    const failed = s.state === 'failed', live = s.state === 'live';
    const called = s.name ?? battleName(s).map((x) => x.textContent).join(' ');
    const rename = el('button', { type: 'button', className: 'link', textContent: t('Rename') });
    rename.setAttribute('aria-label', t('Rename {title}', { title: called }));
    rename.addEventListener('click', () => { renaming = { id: s.id, value: s.name ?? '' }; redraw(); host.querySelector('.name-form input')?.focus(); });
    const name = renaming?.id === s.id ? nameForm(s) : el('div', { className: 'name' }, ...battleName(s), rename);
    // A capture that is running is stopped on its own page, not deleted from under it.
    let remover = null;
    if (!live) {
      remover = el('button', { type: 'button', className: 'quiet', textContent: t('Delete') });
      remover.setAttribute('aria-label', t('Delete {title}', { title: called }));
      remover.addEventListener('click', () => remove(s, called));
    }
    const pills = s.games?.length ? gamePills(s.games) : [];
    return el('div', { className: 'battle-row' },
      el('div', {}, name, el('div', { className: 'from', textContent: sourceText(s) })),
      failed ? el('span', { className: 'status-line', textContent: told(s.message ?? 'Reading failed.') })
        : live ? el('span', { className: 'games' }, el('span', { className: 'pill danger', textContent: t('LIVE') }), ...pills)
          : pills.length ? el('span', { className: 'games' }, ...pills, s.message ? el('span', { className: 'status-line', textContent: t('Ended early: {why}', { why: told(s.message) }) }) : null)
            : el('span', { className: 'muted', textContent: told(s.message ?? s.hint ?? 'No battle found') }),
      el('span', { className: 'when', textContent: s.created ? when(s.created) : '' }),
      el('span', { className: 'actions' }, live ? replayLink(s, t('Follow'), 'button primary') : failed || !pills.length ? null : replayLink(s, t('Open')), remover));
  }

  // A name being typed keeps the focus and the caret it had.
  function redraw() {
    const was = host.querySelector('.name-form input'), held = was && document.activeElement === was ? [was.selectionStart, was.selectionEnd] : null;
    if (renaming && !logs.some((s) => s.id === renaming.id)) renaming = null;
    empty.hidden = logs.length > 0;
    host.replaceChildren(...logs.map(row));
    const now = host.querySelector('.name-form input');
    if (held && now) { now.focus(); now.setSelectionRange(...held); }
    return logs.length;
  }

  async function refresh() {
    clearTimeout(timer);
    try { logs = battlesOf(await api('/api/logs')); } catch (e) { say(e); return logs.length; }
    if (stopped) return logs.length;
    redraw();
    if (logs.some((s) => s.state === 'live')) timer = setTimeout(refresh, POLL_MS);
    return logs.length;
  }

  return { refresh, redraw, count: () => logs.length, stop: () => { stopped = true; clearTimeout(timer); } };
}
