// Import page: three sources in, a turn log out. Talks to ui/server.mjs.
import { translatePage } from './language.js';
import { getLocale, listOf, onLocaleChange, t, tn, told } from './i18n.mjs';
import { $, el, say, api, clock } from './shared.js';
import { battlePage } from './battle.js';
import * as share from './share.js';
import { areaEditor, guessArea } from './game-area.js';
import { screenPicker } from './screen-picker.js';
import { nearestRatio, screenText } from './screens.mjs';

// In the page's language, and in the browser's own form of it (en-GB: 24 Dec).
const dateLocale = () => navigator.languages.find((l) => l.startsWith(getLocale())) ?? getLocale();
const day = (iso) => new Date(iso).toLocaleDateString(dateLocale(), { month: 'short', day: 'numeric' });
const span = (s) => (s.from != null || s.to != null ? ` ${clock(s.from ?? 0)}–${s.to != null ? clock(s.to) : t('end')}` : '');
const sourceText = (s) => (s?.kind === 'video' ? s.name : s?.kind === 'ocr' ? t('OCR file {name}', { name: s.name }) : s?.kind === 'live' ? t('Live capture, {name}', { name: told(s.name) }) : s?.kind === 'youtube' ? `YouTube${span(s)}` : s?.name ?? '');

function gamePills(games) {
  return games.map((g, i) => {
    const result = g.draw ? 'draw' : g.winner === 'you' ? 'won' : g.winner === 'opp' ? 'lost' : g.forfeit ? 'forfeit' : g.ended ? 'ended' : 'no result';
    return el('span', { className: `pill${g.winner === 'you' ? ' good' : ''}`, textContent: [t('G{n}', { n: i + 1 }), tn(g.turns, '{n} turn', '{n} turns'), `${g.partial ? t('partial, ') : ''}${t(result)}`].join(' · ') });
  });
}

const replayLink = (s, textContent, className = 'button') => el('a', { className, href: `./replay.html?id=${encodeURIComponent(s.id)}`, textContent });

// A live capture has no length, so its card says how long it has run and what it has found instead of a bar.
function liveCard(s) {
  const turns = s.games.reduce((n, g) => n + g.turns, 0);
  const facts = s.stopping ? [t('Stopping…')] : !s.picture ? [t('Waiting for a picture')]
    : [t('Live'), s.since ? clock(Date.now() / 1000 - s.since) : null, s.games.length ? listOf([tn(s.games.length, '{n} game', '{n} games'), tn(turns, '{n} turn', '{n} turns')]) : t('no battle yet')];
  const stop = el('button', { type: 'button', textContent: t('Stop'), disabled: s.stopping });
  stop.addEventListener('click', async () => {
    stop.disabled = true;
    try { await api(`/api/logs/${encodeURIComponent(s.id)}/stop`, { method: 'POST' }); say(''); } catch (e) { say(e); }
    refresh();
  });
  return el('section', { className: 'card' },
    el('div', { className: 'job-head' },
      el('div', {}, el('h3', { textContent: told(s.source.name) }), el('p', { className: 'supporting', textContent: facts.filter(Boolean).join(' · ') })),
      el('div', { className: 'actions' }, stop, replayLink(s, t('Open replay'), 'button primary'))));
}

function jobCard(s) {
  if (s.state === 'live') return liveCard(s);
  const downloading = s.state === 'downloading';
  const waiting = { copying: t('Copying the video'), parsing: t('Reading the OCR file') }[s.state]
    ?? (downloading ? `${t('Downloading')}${span(s.source ?? {})}${s.percent != null ? ` · ${Math.round(s.percent)}%` : ''}` : null);
  const known = downloading ? s.percent != null : !waiting && s.duration > 0;
  const pct = downloading ? (known ? s.percent : 0) : known ? Math.min(100, (s.read / s.duration) * 100) : 0;
  const bar = el('div', { className: `bar${known ? '' : ' unknown'}` }, el('div'));
  if (known) bar.firstChild.style.width = `${pct}%`;
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-label', t(downloading ? 'Downloading {title}' : 'Reading {title}', { title: s.title }));
  if (known) bar.setAttribute('aria-valuenow', String(Math.round(pct)));
  const cancel = el('button', { type: 'button', textContent: t('Cancel') });
  cancel.addEventListener('click', () => removeLog(s, false));
  return el('section', { className: 'card' },
    el('div', { className: 'job-head' },
      el('div', {}, el('h3', { textContent: s.source?.kind === 'youtube' ? `YouTube · ${s.title}` : s.source?.name ?? s.title }), el('p', { className: 'supporting', textContent: waiting ?? (known ? t('{done} of {all} read', { done: clock(s.read), all: clock(s.duration) }) : t('{done} read', { done: clock(s.read) })) })),
      cancel),
    bar);
}

function logRow(s) {
  const failed = s.state === 'failed';
  const remove = el('button', { type: 'button', className: 'danger-text', textContent: t('Delete') });
  remove.setAttribute('aria-label', t('Delete {title}', { title: s.title }));
  remove.addEventListener('click', () => removeLog(s, true));
  return el('div', { className: 'log-row' },
    el('span', { className: 'title', textContent: s.title }),
    el('span', { className: 'muted', textContent: sourceText(s.source) }),
    failed ? el('span', { className: 'status-line', textContent: told(s.message ?? 'Reading failed.') }) : s.games?.length ? el('span', { className: 'games' }, ...gamePills(s.games), s.message ? el('span', { className: 'status-line', textContent: t('Ended early: {why}', { why: told(s.message) }) }) : null) : el('span', { className: 'muted', textContent: told(s.message ?? s.hint ?? 'No battle found') }),
    el('span', { className: 'muted', textContent: s.created ? day(s.created) : '' }),
    el('span', { className: 'actions' }, failed || !s.games?.length ? null : replayLink(s, t('Replay')), remove));
}

const SHOW_JOB_AFTER_MS = 300; // an import answers only when it is done; show its job card meanwhile
let timer, left = false; // left: this document has become the Battle page
async function refresh() {
  clearTimeout(timer);
  let logs;
  try { logs = await api('/api/logs'); } catch (e) { say(e); return; }
  if (left) return;
  const busy = (s) => ['running', 'copying', 'downloading', 'parsing', 'live'].includes(s.state);
  const running = logs.filter(busy);
  const rest = logs.filter((s) => !busy(s));
  $('[data-jobs]').replaceChildren(...running.map(jobCard));
  $('[data-count]').textContent = rest.length ? String(rest.length) : '';
  $('[data-logs]').replaceChildren(...(rest.length ? rest.map(logRow) : [el('p', { className: 'empty-state', textContent: t('No turn logs yet.') })]));
  if (running.length) timer = setTimeout(refresh, 1000);
}

async function removeLog(s, ask) {
  if (ask && !confirm(t('Delete "{title}" and its turn log?', { title: s.title }))) return;
  try { await api(`/api/logs/${encodeURIComponent(s.id)}`, { method: 'DELETE' }); say(''); } catch (e) { say(e); }
  refresh();
}

async function importFile(file) {
  say('');
  setTimeout(refresh, SHOW_JOB_AFTER_MS);
  try {
    const made = await api(`/api/import/file?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file });
    location.href = `./replay.html?id=${encodeURIComponent(made.id)}`;
  } catch (e) { say('{file}: {why}', { file: file.name, why: () => told(e.message) }); }
}

// The screen chosen for the next video: a profile's name, or '' to let the reader pick.
const videoScreen = screenPicker($('[data-video-profile]'), { automatic: true });
const liveScreen = screenPicker($('[data-live-profile]'), { automatic: true });
const setupScreen = screenPicker($('[data-setup-profile]'), { onPick: (list) => { if (list === 'aspect') chosen = true; else like = setupScreen.like(); screenPicked(); } });
const profile = videoScreen.value;
let profiles = [];
async function knowProfiles() {
  if (profiles.length) return;
  profiles = await api('/api/profiles');
  for (const picker of [videoScreen, liveScreen, setupScreen]) picker.fill(profiles);
}
const asking = knowProfiles().catch(() => {}); // the video and device lists stay on Automatic; sharing asks again

// What can be captured now. Asked again when the page gets the focus back, so a device plugged in or an OBS
// camera started meanwhile shows up; the choice made stays while its device is still there.
const SHARED = { id: 'shared', label: 'A window or screen on this computer' }; // the browser's own picker chooses it
let listed = null, showCaptures = () => {};
async function listCaptures() {
  if (left) return;
  let choices = [], problem = 'No capture device found';
  try { choices = [...(share.canShare() ? [SHARED] : []), ...await api('/api/captures')]; } catch (e) { problem = e.message; }
  if (left) return;
  const found = JSON.stringify([choices, choices.length ? '' : problem]);
  if (found === listed) return;
  listed = found;
  showCaptures = () => {
    const select = $('[data-captures]'), chosen = select.value; // read now: it may have been changed while the list was fetched
    select.replaceChildren(...(choices.length ? choices.map((c) => el('option', { value: c.id, textContent: told(c.label) })) : [el('option', { value: '', textContent: told(problem) })]));
    if (choices.some((c) => c.id === chosen)) select.value = chosen;
    select.disabled = $('[data-live-start]').disabled = !choices.length;
    showSource();
  };
  showCaptures();
}
// A shared window is chosen first and its screen after that, beside the picture.
function showSource() {
  const shared = $('[data-captures]').value === SHARED.id;
  $('[data-live-profile]').hidden = shared;
  $('[data-share-hint]').hidden = !shared;
  $('[data-live-start]').textContent = t(shared ? 'Choose what to share…' : 'Start live');
}
$('[data-captures]').addEventListener('change', showSource);
listCaptures();
window.addEventListener('focus', listCaptures);

$('[data-live-form]').addEventListener('submit', async (e) => {
  e.preventDefault();
  say('');
  const source = $('[data-captures]').value, screen = liveScreen.value();
  if (source === SHARED.id) { chooseWindow(); return; }
  const button = $('[data-live-start]');
  button.disabled = true;
  try {
    const made = await api('/api/import/live', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source, profile: screen }) });
    location.href = `./replay.html?id=${encodeURIComponent(made.id)}`;
  } catch (err) { say(err); button.disabled = false; }
});

// ---------- sharing a window: pick it, check the game area, start ----------
let corrected = false, box = null, chosen = false, like = null; // chosen: the game screen was picked by a person, now or last time; like: the view and language picked, now

const showIntro = () => { $('[data-intro]').textContent = t($('[data-setup]').hidden ? 'Any source in, a turn log out.' : 'Live capture'); };
function showSetup(on) {
  $('[data-setup]').hidden = !on;
  for (const s of ['[data-sources]', '[data-jobs]', '[data-logs-card]']) $(s).hidden = on;
  showIntro();
}
const shape = () => { const { width, height } = share.source(); return width / height; };
const showStart = () => { $('[data-setup-start]').disabled = !setupScreen.value(); share.wantScreen(setupScreen.value()); };
function fitToScreen() {
  corrected = false;
  fitted = setupScreen.ratio();
  share.setGameArea(guessArea(share.source().video, fitted), fitted);
  showStart();
}
// A box set by hand stays when the view or language changes, not the shape.
let fitted = null;
function screenPicked() { if (corrected && setupScreen.ratio() === fitted) showStart(); else fitToScreen(); }
// Until the game is read: the shape of the likeliest rectangle in the picture (`ratio`), else of the picture itself;
// view and language are last time's, else the player's own view, which is what a shared window mostly shows.
const FIRST_TIME = { view: 'gameplay' };
const offerScreen = (ratio = null) => setupScreen.setRatio(ratio ?? shape(), like ?? profiles.find((p) => p.name === share.remembered().profile) ?? FIRST_TIME);
// Says what the app found in the picture, and takes it over: what was read settles the box and the lists; before a
// battle shows, the likeliest rectangle is a guess the person can correct.
function showFound() {
  const found = share.found();
  if (found?.sure) {
    if (setupScreen.value() !== found.profile) setupScreen.set(found.profile);
    chosen = corrected = false; fitted = setupScreen.ratio();
  } else if (found?.ratio && !chosen && !corrected && setupScreen.ratio() !== found.ratio) { offerScreen(found.ratio); fitted = setupScreen.ratio(); }
  sayFound();
  showStart();
  box?.set(share.gameArea());
}
function sayFound() {
  const found = share.found(), title = $('[data-setup-title]'), note = $('[data-setup-found]');
  if (found?.sure) {
    title.textContent = t('The game was found');
    note.textContent = t('Read as {screen}. Nothing to set.', { screen: screenText(profiles, found.profile) });
  } else {
    title.textContent = t(found ? 'Is only the game in the box?' : 'Looking for the game…');
    note.textContent = !found ? '' : t(found.failed ? 'The app could not look at the picture, so the box is a guess from its shape, and the lists are as you left them. Drag a corner to fix the box.'
        : 'No battle is showing yet, so this is a guess. It is checked by itself once a battle shows, here and while live. Drag a corner to fix it now.');
  }
}
async function chooseWindow() {
  say('');
  try {
    if (!await share.pick()) return;
    await asking;
    try { await knowProfiles(); } catch (e) { share.endShare(); showSetup(false); throw e; }
    like = null;
    const was = share.remembered();
    // The same window as last time keeps its screen, whatever its shape, when the box or the screen was set by hand.
    chosen = share.knownWindow() && profiles.some((p) => p.name === was.profile);
    if (chosen) setupScreen.set(was.profile); else offerScreen();
    box = null;
    fitted = setupScreen.ratio();
    corrected = share.chooseGameArea(setupScreen.value(), fitted);
    box = areaEditor($('[data-setup-picture]'), share.view(), share.gameArea(), (area) => { corrected = true; share.setGameArea(area); });
    translatePage();
    showFound();
    showSetup(true);
    $('[data-setup-start]').focus();
  } catch (e) { say(e); }
}
$('[data-setup-again]').addEventListener('click', chooseWindow);
$('[data-setup-cancel]').addEventListener('click', () => { say(''); showSetup(false); share.endShare(); });
share.onShareChange(() => {
  if (left || $('[data-setup]').hidden) return;
  if (!share.sharing()) { showSetup(false); say('Sharing ended before the capture started.'); return; }
  // A window can change size while it is looked at, most often right after it was picked.
  if (!share.found() && !chosen && !corrected && setupScreen.ratio() !== nearestRatio(profiles, shape())) { offerScreen(); fitToScreen(); }
  showFound();
});

$('[data-setup-form]').addEventListener('submit', async (e) => {
  e.preventDefault();
  say('');
  const start = $('[data-setup-start]'), screen = setupScreen.value(), aspect = setupScreen.ratio();
  start.disabled = true;
  share.remember(screen, chosen);
  let made;
  try {
    const becomeIt = await battlePage();
    made = await api('/api/import/live', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source: SHARED.id, profile: screen, share: share.shareId() }) });
    share.feed(made.id, aspect);
    left = true;
    clearTimeout(timer);
    await becomeIt(made.id);
  } catch (err) {
    // Once the capture runs, its own page is the way on: opened anew, it offers Share again and Finish.
    if (made) { location.href = `./replay.html?id=${encodeURIComponent(made.id)}`; return; }
    say(err); start.disabled = false;
  }
});

async function importVideoPath(path) {
  say('');
  try { await api('/api/import/video', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path, profile: profile() }) }); } catch (e) { say(e); }
  refresh();
}

async function importVideoFile(file) {
  // Ask before sending: the server would cut an oversized upload off, and the browser then shows no reason.
  try {
    const { maxUploadBytes } = await api('/api/limits');
    if (file.size > maxUploadBytes) { say('{file}: larger than the limit for a dropped file ({size} GB). Paste its path instead: a video read by path is not copied.', { file: file.name, size: +(maxUploadBytes / 1024 ** 3).toFixed(2) }); return; }
  } catch (e) { say(e); return; }
  say('Copying {file} to the tracker…', { file: file.name });
  setTimeout(refresh, SHOW_JOB_AFTER_MS);
  try { await api(`/api/import/video-upload?name=${encodeURIComponent(file.name)}&profile=${encodeURIComponent(profile())}`, { method: 'POST', body: file }); say(''); } catch (e) { say('{file}: {why}', { file: file.name, why: () => told(e.message) }); }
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
  try { await api('/api/import/youtube', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url, from, to, profile: profile() }) }); } catch (e) { say(e); }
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

// What this page's script drew, again in the other language. What is chosen, typed or running stays.
function relabel() {
  document.title = t('Import · PokéCal Tracker');
  showIntro();
}
onLocaleChange(() => {
  if (left) return;
  relabel();
  for (const picker of [videoScreen, liveScreen, setupScreen]) picker.relabel();
  showCaptures();
  if (!$('[data-setup]').hidden) sayFound();
  refresh();
});
relabel();
refresh();
