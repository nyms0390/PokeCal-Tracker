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
// Draws the list in `host` and keeps it: `empty` is shown in its place while there is nothing and `some` only while
// there is something; onRemoved gets the id of a battle that was deleted. refresh() asks the server again, redraw() draws what is known in the page's language now.
export function battleList(host, { empty, some, onRemoved = () => {} }) {
  let logs = [], timer;
  // The battle whose name is being typed: { id, value }. Its row shows the form in place of the name, also when the
  // list is drawn again (a capture grew, another row was deleted, the language changed); what was typed stays.
  let renaming = null;

  // The form's words, in the page's language now.
  function wordForm(form) {
    const [input, save, cancel] = form.children;
    input.setAttribute('aria-label', t('Name of this battle'));
    input.placeholder = t('Empty: named by who played');
    save.textContent = t('Save');
    cancel.textContent = t('Cancel');
  }
  function nameForm(s) {
    const input = el('input', { type: 'text', value: renaming.value, maxLength: 120, autocomplete: 'off' });
    const form = el('form', { className: 'name-form' }, input, el('button', { type: 'submit' }), el('button', { type: 'button', className: 'link' }));
    wordForm(form);
    const close = () => { renaming = null; refresh(); };
    form.lastChild.addEventListener('click', close);
    input.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      // A name that could not be saved stays in the form.
      try { await api(`/api/logs/${encodeURIComponent(s.id)}/name`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: input.value }) }); say(''); } catch (err) { say(err); return; }
      close();
    });
    return form;
  }

  async function remove(s, called) {
    if (!confirm(t('Delete "{title}" and its turn log?', { title: called }))) return;
    try { await api(`/api/logs/${encodeURIComponent(s.id)}`, { method: 'DELETE' }); say(''); onRemoved(s.id); } catch (e) { say(e); }
    refresh();
  }

  // Save and Delete are drawn, with their word as the tooltip and the battle's name in the label a screen reader says.
  const icon = (d) => `<svg viewBox="0 0 16 16" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const ICONS = {
    save: icon('<path d="M8 2.5v7.5M4.8 7.2 8 10.4l3.2-3.2M3 13h10"/>'),
    remove: icon('<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5M6.8 7v4M9.2 7v4"/>'),
  };

  async function save(s) {
    try {
      const { name, text } = await api(`/api/logs/${encodeURIComponent(s.id)}/file`);
      const link = el('a', { href: URL.createObjectURL(new Blob([text], { type: 'application/x-ndjson' })), download: name });
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      say('');
    } catch (e) { say(e); }
  }

  function row(s) {
    const failed = s.state === 'failed', live = s.state === 'live';
    const called = s.name ?? battleName(s).map((x) => x.textContent).join(' ');
    const rename = el('button', { type: 'button', className: 'link', textContent: t('Rename') });
    rename.setAttribute('aria-label', t('Rename {title}', { title: called }));
    rename.addEventListener('click', () => { renaming = { id: s.id, value: s.name ?? '' }; redraw(); host.querySelector('.name-form input')?.focus(); });
    // A battle that can be opened is opened by its whole row: its name is the link, stretched over the row (app.css),
    // so the keyboard, a middle click and a screen reader get a plain link. Rename, Save and Delete lie above it.
    const opens = !live && !failed && Boolean(s.games?.length);
    const title = opens ? [el('a', { className: 'open', href: `./replay.html?id=${encodeURIComponent(s.id)}` }, ...battleName(s))] : battleName(s);
    const name = renaming?.id === s.id ? nameForm(s) : el('div', { className: 'name' }, ...title, rename);
    // A capture that is running is stopped on its own page, not deleted from under it.
    let remover = null;
    if (!live) {
      remover = el('button', { type: 'button', className: 'quiet icon', innerHTML: ICONS.remove, title: t('Delete') });
      remover.setAttribute('aria-label', t('Delete {title}', { title: called }));
      remover.addEventListener('click', () => remove(s, called));
    }
    const pills = s.games?.length ? gamePills(s.games) : [];
    // A battle that can be opened can be saved as a file, to keep or to pass on; Import opens it again.
    let saver = null;
    if (opens) {
      saver = el('button', { type: 'button', className: 'quiet plain icon', innerHTML: ICONS.save, title: t('Save as a file') });
      saver.setAttribute('aria-label', t('Save {title} as a file', { title: called }));
      saver.addEventListener('click', () => save(s));
    }
    const line = el('div', { className: 'battle-row' },
      el('div', {}, name, el('div', { className: 'from', textContent: sourceText(s) })),
      failed ? el('span', { className: 'status-line', textContent: told(s.message ?? 'Reading failed.') })
        : live ? el('span', { className: 'games' }, el('span', { className: 'pill danger', textContent: t('LIVE') }), ...pills)
          : pills.length ? el('span', { className: 'games' }, ...pills, s.message ? el('span', { className: 'status-line', textContent: t('Ended early: {why}', { why: told(s.message) }) }) : null)
            : el('span', { className: 'muted', textContent: told(s.message ?? s.hint ?? 'No battle found') }),
      el('span', { className: 'when', textContent: s.created ? when(s.created) : '' }),
      el('span', { className: 'actions' }, live ? replayLink(s, t('Follow'), 'button primary') : null, saver, remover));
    line.classList.toggle('opens', opens && renaming?.id !== s.id);
    line.dataset.id = s.id;
    return line;
  }

  // The form of the name being typed stays the very same node, in its row, while the rest is drawn again, so the focus
  // (also on Save or Cancel), the caret and a character still being composed are kept.
  function redraw() {
    if (renaming && !logs.some((s) => s.id === renaming.id)) renaming = null;
    const kept = renaming ? [...host.children].find((r) => r.dataset.id === renaming.id && r.querySelector('.name-form')) : null;
    empty.hidden = logs.length > 0;
    some.hidden = !logs.length;
    const rows = logs.map((s) => {
      if (!kept || s.id !== renaming.id) return row(s);
      // Only the form stays; every other cell of its row is built again, for a capture that ended or another language.
      const form = kept.querySelector('.name-form'), fresh = row(s);
      wordForm(form);
      form.nextElementSibling.textContent = fresh.querySelector('.from').textContent;
      while (kept.children.length > 1) kept.lastElementChild.remove();
      kept.append(...[...fresh.children].slice(1));
      return kept;
    });
    for (const child of [...host.children]) if (child !== kept) child.remove();
    rows.forEach((node, i) => { if (host.children[i] !== node) host.insertBefore(node, host.children[i] ?? null); });
  }

  // Asked again every few seconds while a capture runs, also after a request that failed.
  async function refresh() {
    clearTimeout(timer);
    try { logs = battlesOf(await api('/api/logs')); } catch (e) { say(e); }
    redraw();
    if (logs.some((s) => s.state === 'live')) timer = setTimeout(refresh, POLL_MS);
  }

  return { refresh, redraw };
}
