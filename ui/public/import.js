// Import page: a video, a link, a saved file or a live capture in, a battle out. Talks to ui/server.mjs.
import { translatePage } from './language.js';
import { getLocale, listOf, nameOf, onLocaleChange, t, tn, told } from './i18n.mjs';
import { $, el, say, api, clock } from './shared.js';
import { battlePage } from './battle.js';
import * as share from './share.js';
import { areaEditor, guessArea } from './game-area.js';
import { screenPicker } from './screen-picker.js';
import { nearestRatio, screenText } from './screens.mjs';
import { fileKind, sidesOf, sourceOf } from './import-model.mjs';

// In the page's language, and in the browser's own form of it (en-GB: 24 Dec).
const dateLocale = () => navigator.languages.find((l) => l.startsWith(getLocale())) ?? getLocale();
const when = (iso) => new Date(iso).toLocaleString(dateLocale(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const span = (s) => (s.from != null || s.to != null ? ` ${clock(s.from ?? 0)}–${s.to != null ? clock(s.to) : t('end')}` : '');
// Where a battle came from, under its name. A YouTube video goes by its own title, which is the log's.
const sourceText = ({ source: s, title }) => (s?.kind === 'ocr' ? t('OCR file {name}', { name: s.name }) : s?.kind === 'live' ? t('Live capture, {name}', { name: told(s.name) }) : s?.kind === 'youtube' ? `YouTube · ${title}${span(s)}` : s?.name ?? '');

function gamePills(games) {
  return games.map((g, i) => {
    const result = g.draw ? 'draw' : g.winner === 'you' ? 'won' : g.winner === 'opp' ? 'lost' : g.forfeit ? 'forfeit' : g.ended ? 'ended' : 'no result';
    // One game needs no number.
    return el('span', { className: `pill${g.winner === 'you' ? ' good' : ''}`, textContent: [games.length > 1 ? t('G{n}', { n: i + 1 }) : null, tn(g.turns, '{n} turn', '{n} turns'), `${g.partial ? t('partial, ') : ''}${t(result)}`].filter(Boolean).join(' · ') });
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

// What a battle is called: the name a person gave it; else who played, each side by its player's name or the two
// Pokémon it led with; else the import's own title.
function battleName(s) {
  const sides = s.name ? null : sidesOf(s.games ?? []);
  if (!sides) return [el('span', { textContent: s.name ?? s.title })];
  const side = (x) => (x.player ?? (x.players ? tn(x.players, '{n} player', '{n} players') : x.leads.length ? x.leads.map((n) => nameOf('pokemon', n)).join(' + ') : t('Unknown player')));
  return [el('span', { textContent: side(sides.you) }), el('span', { className: 'vs', textContent: t('vs') }), el('span', { textContent: side(sides.opp) })];
}

// The battle whose name is being typed: { id, value }. Its row shows the form in place of the name, also when the
// list is drawn again (a job ended, another row was deleted, the language changed); what was typed stays.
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

function logRow(s) {
  const failed = s.state === 'failed';
  const remove = el('button', { type: 'button', className: 'quiet', textContent: t('Delete') });
  const called = s.name ?? battleName(s).map((x) => x.textContent).join(' ');
  remove.setAttribute('aria-label', t('Delete {title}', { title: called }));
  remove.addEventListener('click', () => removeLog(s, called));
  const rename = el('button', { type: 'button', className: 'link', textContent: t('Rename') });
  rename.setAttribute('aria-label', t('Rename {title}', { title: called }));
  rename.addEventListener('click', () => { renaming = { id: s.id, value: s.name ?? '' }; showLogs(); $('.name-form input')?.focus(); });
  const name = renaming?.id === s.id ? nameForm(s) : el('div', { className: 'name' }, ...battleName(s), rename);
  return el('div', { className: 'battle-row' },
    el('div', {}, name, el('div', { className: 'from', textContent: sourceText(s) })),
    failed ? el('span', { className: 'status-line', textContent: told(s.message ?? 'Reading failed.') }) : s.games?.length ? el('span', { className: 'games' }, ...gamePills(s.games), s.message ? el('span', { className: 'status-line', textContent: t('Ended early: {why}', { why: told(s.message) }) }) : null) : el('span', { className: 'muted', textContent: told(s.message ?? s.hint ?? 'No battle found') }),
    el('span', { className: 'when', textContent: s.created ? when(s.created) : '' }),
    el('span', { className: 'actions' }, failed || !s.games?.length ? null : replayLink(s, t('Open')), remove));
}

const SHOW_JOB_AFTER_MS = 300; // an import answers only when it is done; show its job card meanwhile
let timer, left = false; // left: this document has become the Battle page
let rest = []; // the logs in the list
// Draws the list. A name being typed keeps the focus and the caret it had.
function showLogs() {
  const was = $('.name-form input'), held = was && document.activeElement === was ? [was.selectionStart, was.selectionEnd] : null;
  if (renaming && !rest.some((s) => s.id === renaming.id)) renaming = null;
  $('[data-count]').textContent = rest.length ? String(rest.length) : '';
  $('[data-logs]').replaceChildren(...(rest.length ? rest.map(logRow) : [el('p', { className: 'empty-state', textContent: t('No battles yet.') })]));
  const now = $('.name-form input');
  if (held && now) { now.focus(); now.setSelectionRange(...held); }
}
async function refresh() {
  clearTimeout(timer);
  let logs;
  try { logs = await api('/api/logs'); } catch (e) { say(e); return; }
  if (left) return;
  const busy = (s) => ['running', 'copying', 'downloading', 'parsing', 'live'].includes(s.state);
  const running = logs.filter(busy);
  rest = logs.filter((s) => !busy(s));
  $('[data-jobs]').replaceChildren(...running.map(jobCard));
  showLogs();
  if (running.length) timer = setTimeout(refresh, 1000);
}

// `called`: the battle's name, to ask first; nothing to remove without asking.
async function removeLog(s, called) {
  if (called && !confirm(t('Delete "{title}" and its turn log?', { title: called }))) return;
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
const videoScreen = screenPicker($('[data-video-profile]'), { automatic: true, onPick: () => showReading() });
const liveScreen = screenPicker($('[data-live-profile]'), { automatic: true });
const setupScreen = screenPicker($('[data-setup-profile]'), { onPick: (list) => { if (list === 'aspect') chosen = true; else like = setupScreen.like(); screenPicked(); } });
const profile = videoScreen.value;
let profiles = [];
async function knowProfiles() {
  if (profiles.length) return;
  profiles = await api('/api/profiles');
  for (const picker of [videoScreen, liveScreen, setupScreen]) picker.fill(profiles);
}
// How the next video is read, in one line; the three lists open from it.
function showReading() {
  const open = !$('[data-video-profile]').hidden, byHand = !!videoScreen.value();
  $('[data-reading]').replaceChildren(t('Reading:'), ' ', el('strong', { textContent: t(byHand ? 'chosen by hand' : 'Automatic') }), byHand ? '' : ` ${t('(game screen, view and language)')}`);
  const change = $('[data-reading-change]');
  change.textContent = t(open ? 'Back to automatic' : 'Change');
  change.setAttribute('aria-expanded', String(open));
}
$('[data-reading-change]').addEventListener('click', () => {
  const lists = $('[data-video-profile]');
  lists.hidden = !lists.hidden;
  if (lists.hidden) videoScreen.fill(profiles); // closed means the reader chooses
  showReading();
  if (!lists.hidden) lists.querySelector('select').focus();
});
const asking = knowProfiles().catch(() => {}); // the video and device lists stay on Automatic; sharing asks again

// What can be captured now. Asked again when the page gets the focus back, so a device plugged in or an OBS
// camera started meanwhile shows up; the choice made stays while its device is still there.
const SHARED = { id: 'shared', label: 'A window or screen on this computer' }; // the browser's own picker chooses it
let listed = null, showCaptures = () => {}, onlyShared = false;
async function listCaptures() {
  if (left) return;
  let choices = [], problem = 'No capture device found';
  try { choices = [...(share.canShare() ? [SHARED] : []), ...await api('/api/captures')]; } catch (e) { problem = e.message; }
  if (left) return;
  const found = JSON.stringify([choices, choices.length ? '' : problem]);
  if (found === listed) return;
  listed = found;
  onlyShared = choices.length === 1 && choices[0].id === SHARED.id;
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
// Start live asks what to read as its next step. With nothing but this computer's own windows to choose from, that
// step is the browser's own question.
function showLiveStep(on) {
  $('[data-live-offer]').hidden = on;
  $('[data-live-form]').hidden = !on;
}
$('[data-live-open]').addEventListener('click', async () => {
  say('');
  // What can be captured is known from when the page opened or last got the focus. Not waited for again: a browser
  // lets a page ask what to share only right after a click.
  if (listed === null) await listCaptures();
  if (onlyShared) { chooseWindow(); return; }
  showLiveStep(true);
  $('[data-captures]').focus();
});
$('[data-live-cancel]').addEventListener('click', () => { showLiveStep(false); $('[data-live-open]').focus(); });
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

const showIntro = () => { $('[data-heading]').textContent = t($('[data-setup]').hidden ? 'Add a battle' : 'Live capture'); };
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

// Both say whether the server took it.
async function importVideoPath(path) {
  say('');
  let taken = true;
  try { await api('/api/import/video', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path, profile: profile() }) }); } catch (e) { say(e); taken = false; }
  refresh();
  return taken;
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

// One place takes every file: a saved log or OCR file by its ending, a video otherwise.
const takeFile = (file) => (fileKind(file.name) === 'log' ? importFile(file) : importVideoFile(file));
const zone = $('[data-drop]');
zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('over'); });
zone.addEventListener('dragleave', () => zone.classList.remove('over'));
zone.addEventListener('drop', (e) => {
  e.preventDefault();
  zone.classList.remove('over');
  const file = e.dataTransfer?.files?.[0];
  if (file) takeFile(file);
});
$('[data-file-input]').addEventListener('change', (e) => { const f = e.target.files?.[0]; if (f) takeFile(f); e.target.value = ''; });
async function importYouTube(url, from, to) {
  say('');
  let taken = true;
  try { await api('/api/import/youtube', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url, from, to, profile: profile() }) }); } catch (e) { say(e); taken = false; }
  refresh();
  return taken;
}

// The line takes a path or a link. From and To belong to a link, so they show with one.
function showLine() {
  const typed = sourceOf($('[data-source-line]').value), read = $('[data-read]');
  read.disabled = !typed;
  read.classList.toggle('primary', !!typed);
  $('[data-link-part]').hidden = typed?.kind !== 'link';
}
$('[data-source-line]').addEventListener('input', showLine);
$('[data-source-form]').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = new FormData(e.target), typed = sourceOf(form.get('source'));
  if (!typed) return;
  const taken = typed.kind === 'link' ? await importYouTube(typed.value, form.get('from').trim(), form.get('to').trim()) : await importVideoPath(typed.value);
  if (!taken) return; // the line stays, to be corrected
  for (const name of ['source', 'from', 'to']) e.target.elements[name].value = ''; // how to read it stays as chosen
  showLine();
});

// What this page's script drew, again in the other language. What is chosen, typed or running stays.
function relabel() {
  document.title = t('Add a battle · PokéCal Tracker');
  showIntro();
}
onLocaleChange(() => {
  if (left) return;
  relabel();
  for (const picker of [videoScreen, liveScreen, setupScreen]) picker.relabel();
  showReading();
  showCaptures();
  if (!$('[data-setup]').hidden) sayFound();
  refresh();
});
relabel();
showReading();
showLine();
refresh();
