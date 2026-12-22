// Import page: three sources in, a turn log out. Talks to ui/server.mjs.
import { $, el, say, api, clock } from './shared.js';

const day = (iso) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const span = (s) => (s.from != null || s.to != null ? ` ${clock(s.from ?? 0)}–${s.to != null ? clock(s.to) : 'end'}` : '');
const sourceText = (s) => (s?.kind === 'video' ? s.name : s?.kind === 'ocr' ? `OCR file ${s.name}` : s?.kind === 'youtube' ? `YouTube${span(s)}` : s?.name ?? '');

function gamePills(games) {
  return games.map((g, i) => {
    const label = `G${i + 1}`;
    const result = g.draw ? 'draw' : g.winner === 'you' ? 'won' : g.winner === 'opp' ? 'lost' : g.forfeit ? 'forfeit' : g.ended ? 'ended' : 'no result';
    return el('span', { className: `pill${g.winner === 'you' ? ' good' : ''}`, textContent: `${label} · ${g.turns} turn${g.turns === 1 ? '' : 's'} · ${g.partial ? 'partial, ' : ''}${result}` });
  });
}

function jobCard(s) {
  const downloading = s.state === 'downloading';
  const waiting = { copying: 'Copying the video', parsing: 'Reading the OCR file' }[s.state]
    ?? (downloading ? `Downloading${span(s.source ?? {})}${s.percent != null ? ` · ${Math.round(s.percent)}%` : ''}` : null);
  const known = downloading ? s.percent != null : !waiting && s.duration > 0;
  const pct = downloading ? (known ? s.percent : 0) : known ? Math.min(100, (s.read / s.duration) * 100) : 0;
  const bar = el('div', { className: `bar${known ? '' : ' unknown'}` }, el('div'));
  if (known) bar.firstChild.style.width = `${pct}%`;
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-label', `${downloading ? 'Downloading' : 'Reading'} ${s.title}`);
  if (known) bar.setAttribute('aria-valuenow', String(Math.round(pct)));
  const cancel = el('button', { type: 'button', textContent: 'Cancel' });
  cancel.addEventListener('click', () => removeLog(s, false));
  return el('section', { className: 'card' },
    el('div', { className: 'job-head' },
      el('div', {}, el('h3', { textContent: s.source?.kind === 'youtube' ? `YouTube · ${s.title}` : s.source?.name ?? s.title }), el('p', { className: 'supporting', textContent: waiting ?? (known ? `${clock(s.read)} of ${clock(s.duration)} read` : `${clock(s.read)} read`) })),
      cancel),
    bar);
}

function logRow(s) {
  const failed = s.state === 'failed';
  const remove = el('button', { type: 'button', className: 'danger-text', textContent: 'Delete' });
  remove.setAttribute('aria-label', `Delete ${s.title}`);
  remove.addEventListener('click', () => removeLog(s, true));
  return el('div', { className: 'log-row' },
    el('span', { className: 'title', textContent: s.title }),
    el('span', { className: 'muted', textContent: sourceText(s.source) }),
    failed ? el('span', { className: 'status-line', textContent: s.message ?? 'Reading failed.' }) : s.games?.length ? el('span', { className: 'games' }, ...gamePills(s.games)) : el('span', { className: 'muted', textContent: s.hint ?? 'No battle found' }),
    el('span', { className: 'muted', textContent: s.created ? day(s.created) : '' }),
    el('span', { className: 'actions' }, failed || !s.games?.length ? null : el('a', { className: 'button', href: `./replay.html?id=${encodeURIComponent(s.id)}`, textContent: 'Replay' }), remove));
}

const SHOW_JOB_AFTER_MS = 300; // an import answers only when it is done; show its job card meanwhile
let timer;
async function refresh() {
  clearTimeout(timer);
  let logs;
  try { logs = await api('/api/logs'); } catch (e) { say(e.message); return; }
  const busy = (s) => ['running', 'copying', 'downloading', 'parsing'].includes(s.state);
  const running = logs.filter(busy);
  const rest = logs.filter((s) => !busy(s));
  $('[data-jobs]').replaceChildren(...running.map(jobCard));
  $('[data-count]').textContent = rest.length ? String(rest.length) : '';
  $('[data-logs]').replaceChildren(...(rest.length ? rest.map(logRow) : [el('p', { className: 'empty-state', textContent: 'No turn logs yet.' })]));
  if (running.length) timer = setTimeout(refresh, 1000);
}

async function removeLog(s, ask) {
  if (ask && !confirm(`Delete "${s.title}" and its turn log?`)) return;
  try { await api(`/api/logs/${encodeURIComponent(s.id)}`, { method: 'DELETE' }); say(''); } catch (e) { say(e.message); }
  refresh();
}

async function importFile(file) {
  say('');
  setTimeout(refresh, SHOW_JOB_AFTER_MS);
  try {
    const made = await api(`/api/import/file?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file });
    location.href = `./replay.html?id=${encodeURIComponent(made.id)}`;
  } catch (e) { say(`${file.name}: ${e.message}`); }
}

// The screen chosen for the next video: a profile's name, or '' to let the reader pick.
const profile = () => $('[data-profiles]').value;
const LANGUAGE = { en: 'English', 'zh-TW': 'Traditional Chinese' };
api('/api/profiles').then((all) => $('[data-profiles]').append(...all.map((p) => el('option', { value: p.name, textContent: `${p.name} (${LANGUAGE[p.language] ?? p.language ?? 'any language'})` }))), () => {});

async function importVideoPath(path) {
  say('');
  try { await api('/api/import/video', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path, profile: profile() }) }); } catch (e) { say(e.message); }
  refresh();
}

async function importVideoFile(file) {
  // Ask before sending: the server would cut an oversized upload off, and the browser then shows no reason.
  try {
    const { maxUploadBytes } = await api('/api/limits');
    if (file.size > maxUploadBytes) { say(`${file.name}: larger than the limit for a dropped file (${+(maxUploadBytes / 1024 ** 3).toFixed(2)} GB). Paste its path instead: a video read by path is not copied.`); return; }
  } catch (e) { say(e.message); return; }
  say(`Copying ${file.name} to the tracker…`);
  setTimeout(refresh, SHOW_JOB_AFTER_MS);
  try { await api(`/api/import/video-upload?name=${encodeURIComponent(file.name)}&profile=${encodeURIComponent(profile())}`, { method: 'POST', body: file }); say(''); } catch (e) { say(`${file.name}: ${e.message}`); }
  refresh();
}

for (const zone of document.querySelectorAll('[data-drop]')) {
  zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('over'));
  zone.addEventListener('drop', (e) => {
    e.preventDefault();
    zone.classList.remove('over');
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    if (zone.dataset.drop === 'video') importVideoFile(file); else importFile(file);
  });
}
$('[data-file-input]').addEventListener('change', (e) => { const f = e.target.files?.[0]; if (f) importFile(f); e.target.value = ''; });
async function importYouTube(url, from, to) {
  say('');
  try { await api('/api/import/youtube', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url, from, to, profile: profile() }) }); } catch (e) { say(e.message); }
  refresh();
}

$('[data-video-form]').addEventListener('submit', (e) => {
  e.preventDefault();
  const form = new FormData(e.target);
  const path = form.get('path').trim(), url = form.get('youtube').trim();
  if (path && url) say('Give a path or a YouTube link, not both.');
  else if (url) importYouTube(url, form.get('from').trim(), form.get('to').trim());
  else if (path) importVideoPath(path);
  else say('Type the path of a video file or a YouTube link first.');
});
refresh();
