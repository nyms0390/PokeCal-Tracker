#!/usr/bin/env node
// The tracker's local app: two pages (Import, Battle) served on this machine only. docs/ui.md has the design.
//   node ui/server.mjs [--port 4173] [--sessions <dir>] [--max-upload-gb 8] [--no-open]      (npm start)
// This file answers HTTP requests and says what each import does. The sessions folder is ui/sessions.mjs and
// running work is ui/jobs.mjs. None of them holds tracker logic: Import runs the same scripts the command
// line does (parse.mjs for a saved OCR file, run-track.mjs for a video, live.mjs for a live capture).
// No dependencies beyond Node's built-in modules.
import { createServer as httpServer } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { homedir } from 'node:os';
import { baseOf, splitGames } from './replay-model.mjs';
import { HttpError } from './errors.mjs';
import { createSessions, parseLines } from './sessions.mjs';
import { createJobs } from './jobs.mjs';
import { createLocator } from './locator.mjs';
import { aspectOf } from '../reader/gates.mjs';
import { captureChoices, defaultCaptures, SHARED } from './captures.mjs';
import { applyEdit, EditError } from './log-edit.mjs';
import { clockSeconds, youtubeUrl } from './youtube.mjs';
import { screenText } from './screens.mjs';
import { POKECAL_DIR } from '../pokecal.mjs';

export { stopProcess } from './jobs.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const root = resolve(here, '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8' };
const STATIC = { '/': 'public/index.html', '/index.html': 'public/index.html', '/replay.html': 'public/replay.html', '/app.css': 'public/app.css', '/import.js': 'public/import.js', '/replay.js': 'public/replay.js', '/shared.js': 'public/shared.js', '/share.js': 'public/share.js', '/battle.js': 'public/battle.js', '/game-area.js': 'public/game-area.js', '/screen-picker.js': 'public/screen-picker.js', '/battles.js': 'public/battles.js', '/broadcast.mjs': '../broadcast.mjs', '/replay-model.mjs': 'replay-model.mjs', '/replay-text.mjs': 'replay-text.mjs', '/log-edit.mjs': 'log-edit.mjs', '/team-view.mjs': 'team-view.mjs', '/screens.mjs': 'screens.mjs', '/import-model.mjs': 'import-model.mjs', '/i18n.mjs': 'i18n.mjs', '/locales/zh-tw.mjs': 'locales/zh-tw.mjs', '/language.js': 'public/language.js', '/edit.js': 'public/edit.js', '/their-sets.js': 'public/their-sets.js' };
const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '[::1]']; // this machine's own names
const MIN_PASSWORD = 12; // characters: nothing slows guessing down, so a short one is refused
const MAX_BODY = 256 * 1024 * 1024; // a turn log or an OCR file, held in memory
const MAX_TEAM = 64 * 1024; // a pasted team
const MAX_FRAME = 16 * 1024 * 1024; // one picture of a shared window
const MAX_UPLOAD = 8 * 1024 ** 3; // a dropped video, copied to disk; --max-upload-gb changes it

// The screens the reader knows (profiles/<name>.json): which game screen and language a video shows.
const profiles = () => readdirSync(join(root, 'profiles')).filter((f) => /^[\w-]+\.json$/.test(f)).map((f) => {
  const p = JSON.parse(readFileSync(join(root, 'profiles', f), 'utf8'));
  // Named by its file, which is what the reader's --profile looks up.
  return { name: f.replace(/\.json$/, ''), device: p.device ?? null, view: p.view ?? null, language: p.language ?? null, aspect: aspectOf(p), teamScreen: Boolean(p.teamScreen) };
});
// The profile an import asked for: a known name, or nothing (the reader then picks by the picture's shape).
function askedProfile(value) {
  if (value == null || value === '' || value === 'auto') return null;
  const names = profiles().map((p) => p.name);
  if (!names.includes(value)) throw new HttpError(400, `There is no screen called "${String(value).slice(0, 40)}". The reader knows: ${names.join(', ')}.`);
  return value;
}

const decodeId = (raw) => { try { return decodeURIComponent(raw); } catch { throw new HttpError(404, 'No such turn log.'); } };

// Species -> { types, spriteId } for the Replay page, from the pinned PokéCal catalog (same sprite ids PokéCal uses).
let catalog;
async function pokemonInfo(names) {
  // One load, shared by requests that arrive while it is still running.
  catalog ??= (async () => {
    const { pokemonSpriteId } = await import(pathToFileURL(join(POKECAL_DIR, 'src/data/pokemon.js')));
    const json = JSON.parse(readFileSync(join(POKECAL_DIR, 'public/mcp-catalogs/pokemon.json'), 'utf8'));
    const list = Array.isArray(json) ? json : Object.values(json)[0];
    return new Map(list.map((p) => [p.name, { types: p.types ?? [], spriteId: pokemonSpriteId(p) }]));
  })().catch((e) => { catalog = undefined; throw e; }); // a failed load is tried again by the next request
  const map = await catalog;
  if (!names) return [...map.keys()]; // every name, for the editor's suggestions
  const out = {};
  for (const n of names) { const hit = map.get(n) ?? map.get(baseOf(n)); if (hit) out[n] = hit; }
  return out;
}

// The Traditional Chinese names of what a log and the review name, by kind and English name, as PokéCal shows them.
let chinese;
const chineseNames = () => (chinese ??= (async () => {
  const [{ localizedName, localizedTerm }, { NATURES }] = await Promise.all(['src/i18n.js', 'src/engine/natures.js'].map((f) => import(pathToFileURL(join(POKECAL_DIR, f)))));
  const list = (file, folder = 'web') => { const json = JSON.parse(readFileSync(join(POKECAL_DIR, 'public', folder, `${file}.json`), 'utf8')); return Array.isArray(json) ? json : Object.values(json)[0]; };
  const named = (entries) => Object.fromEntries(entries.map((e) => [e.name, localizedName(e, 'zh-TW')]));
  const terms = (kind, words) => Object.fromEntries(words.map((w) => [w, localizedTerm(kind, w, 'zh-TW')]));
  // Every Pokémon, not only the web catalog's: battle text says Floette for the Floette-Eternal the game has.
  const pokemon = list('pokemon', 'mcp-catalogs');
  return {
    pokemon: named(pokemon), move: named(list('moves')), item: named(list('items')), ability: named(list('abilities')),
    type: terms('type', [...new Set(pokemon.flatMap((p) => p.types))]), nature: terms('nature', Object.keys(NATURES)),
  };
})().catch((e) => { chinese = undefined; throw e; }));

// The review (review.mjs) and its catalogs, loaded when a page first asks for them.
let reviewer;
const loadReviewer = () => (reviewer ??= (async () => {
  const [review, { reviewView }] = await Promise.all([import('../review.mjs'), import('./review-view.mjs')]);
  const { itemSpritePosition } = await import(pathToFileURL(join(POKECAL_DIR, 'src/ui/components.js')));
  // Only the web catalog has the items' places in the sprite sheet.
  const json = JSON.parse(readFileSync(join(POKECAL_DIR, 'public/web/items.json'), 'utf8'));
  const icons = new Map((Array.isArray(json) ? json : Object.values(json)[0]).filter((i) => Number.isInteger(i.spritenum)).map((i) => [i.name, itemSpritePosition(i)]));
  return { ...review, reviewView, ctx: review.loadContext(), icons };
})().catch((e) => { reviewer = undefined; throw e; }));

// Every Pokémon name a turn log mentions, for the pictures and types the Replay page asks for.
function speciesIn(events) {
  const names = new Set();
  for (const e of events) {
    for (const k of ['species', 'in', 'out', 'form']) if (typeof e[k] === 'string') names.add(e[k]);
    if (e.type === 'turn') for (const side of Object.values(e.active ?? {})) for (const m of Object.values(side ?? {})) if (m?.species) names.add(m.species);
  }
  return names;
}

const bytes = (req, max) => new Promise((res, rej) => {
  const chunks = []; let size = 0;
  req.on('data', (c) => { size += c.length; if (size > max) { rej(new HttpError(413, 'The file is too large.')); req.destroy(); } else chunks.push(c); });
  req.on('end', () => res(Buffer.concat(chunks)));
  req.on('error', rej);
});
const body = async (req) => (await bytes(req, MAX_BODY)).toString('utf8');

// captures: where live captures come from, as { list, args } (ui/captures.mjs).
// ytDlp: the command that runs yt-dlp, as [program, ...first arguments] (default: yt-dlp on the PATH).
// locator: what finds the game in a shared picture, as { locate, close } (ui/locator.mjs).
// publicHosts, password: the app on a server. It then also answers under those host names, asks every request for the
// password (HTTP Basic, any user name), and leaves off what would act on the server's own disk and devices: reading a
// video by its path, and capturing a device or the screen. Without them it answers this machine only.
export function createApp({ sessionsDir, maxUploadBytes = MAX_UPLOAD, ytDlp, downloadStallMs, sharePausedMs, shareGoneMs, captures = defaultCaptures, locator = createLocator(), publicHosts = [], password = null } = {}) {
  const hosted = publicHosts.length > 0 || password != null;
  const names = new Set([...LOCAL_HOSTS, ...publicHosts.map((h) => h.toLowerCase())]);
  // Compared as hashes, so the time it takes says nothing of the password, its length included.
  const digest = (text) => createHash('sha256').update(text).digest();
  const wanted = password == null ? null : digest(password);
  function allowed(req) {
    if (!wanted) return true;
    const given = /^Basic ([A-Za-z0-9+/]+=*)$/.exec(req.headers.authorization ?? '');
    if (!given) return false;
    const pair = Buffer.from(given[1], 'base64').toString('utf8'), at = pair.indexOf(':');
    return at >= 0 && timingSafeEqual(digest(pair.slice(at + 1)), wanted);
  }
  const sessions = createSessions(sessionsDir);
  const jobs = createJobs({ sessions, maxUploadBytes, ytDlp, downloadStallMs, sharePausedMs, shareGoneMs });

  // A session as the pages see it: its job while one runs, else done (a turn log is there) or failed.
  function status(id) {
    const m = sessions.meta(id);
    const job = jobs.view(id);
    if (job?.state === 'live') return { ...m, message: null, ...job, games: sessions.hasLog(id) ? sessions.games(id) : [] };
    if (job) return { ...m, message: null, ...job };
    if (sessions.hasLog(id)) {
      const games = sessions.games(id);
      return { ...m, state: 'done', games, edited: sessions.edited(id), message: m.error ?? null, ...(['video', 'youtube', 'live'].includes(m.source?.kind) && !games.length ? { hint: emptyHint(id, m) } : {}) };
    }
    // No job and no turn log: the reader failed, or the app was stopped before this one finished.
    return { ...m, state: 'failed', message: m.error ?? 'Stopped before it finished.' };
  }

  // Why a video that was read to the end, or a live capture, shows no battle: most often it was read as the wrong screen.
  function emptyHint(id, m) {
    const readAs = sessions.readAs(id);
    if (!readAs) return 'No battle text was read.';
    const all = profiles(), others = all.filter((p) => p.name !== readAs).map((p) => screenText(all, p.name));
    const { text, choose } = sessions.found(id);
    const found = choose ? 'A move-choice screen was found, but no battle could be read from it.'
      : text ? `Text was read, but no move-choice screen was found.${m.source.shared ? ' If this was a battle, the box may not have matched the game\'s edges.' : ''}`
        : 'No battle text was read.';
    return `${found} It was read as ${screenText(all, readAs)}${m.source.profile ? ', as asked' : ', picked from the shape of the picture'}.${others.length ? ` If the ${m.source.kind === 'live' ? 'capture' : 'video'} shows another screen or language, ${m.source.kind === 'live' ? 'start it' : 'read it'} again as ${others.join(' or ')}.` : ''}`;
  }

  const MAX_NAME = 120;
  function rename(id, asked) {
    if (!sessions.exists(id)) throw new HttpError(404, 'No such turn log.');
    const name = typeof asked === 'string' ? asked.trim().replace(/\s+/g, ' ') : null;
    if (name === null || name.length > MAX_NAME) throw new HttpError(400, `A name is text of at most ${MAX_NAME} characters.`);
    sessions.setName(id, name);
    return status(id);
  }

  const list = () => sessions.ids()
    .map((id) => { try { return status(id); } catch (e) { return { id, title: id, state: 'failed', message: e.message }; } })
    .sort((a, b) => String(b.created).localeCompare(String(a.created)));

  async function importFile(name, text) {
    const rows = parseLines(text);
    if (!rows.length) throw new HttpError(400, 'The file is empty.');
    const isOcr = rows.some((r) => r.regions) || (rows[0].profile && !rows[0].type);
    const isLog = rows.every((r) => typeof r.type === 'string');
    if (!isOcr && !isLog) throw new HttpError(400, 'This is neither a turn log nor an OCR file: its lines have no "type" and no "regions".');
    if (isLog && !isOcr && !rows.some((r) => r.type === 'turn' || r.type === 'match')) throw new HttpError(400, 'This file has no "match" or "turn" lines, so there is nothing to replay.');
    // "turn-log.jsonl" and "ocr.jsonl" say nothing: prefer the video the log names.
    const stem = basename(name, extname(name));
    const video = rows.find((r) => r.type === 'match' && typeof r.video === 'string' && r.video && !r.video.startsWith('live:'))?.video;
    const title = /^(turn-log|ocr)$/i.test(stem) && video ? basename(video, extname(video)) : stem || 'Turn log';
    const m = sessions.create(title, { kind: isOcr ? 'ocr' : 'turn-log', name });
    try {
      if (isOcr) {
        writeFileSync(sessions.file(m.id, 'ocr.jsonl'), text);
        await jobs.parse(m.id);
      } else writeFileSync(sessions.file(m.id, 'turn-log.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    } catch (e) {
      sessions.remove(m.id); // a refused import leaves nothing behind
      throw e;
    }
    return status(m.id);
  }

  function importVideo(path, profileName) {
    if (hosted) throw new HttpError(403, 'This tracker runs on a server, so it cannot read a file by its path. Drop the video on the page instead.');
    const profile = askedProfile(profileName);
    const file = resolve(String(path ?? '').replace(/^~(?=$|[\\/])/, homedir()));
    if (!path || !existsSync(file) || !statSync(file).isFile()) throw new HttpError(400, `No file at ${file}.`);
    const m = sessions.create(basename(file, extname(file)), { kind: 'video', name: basename(file), path: file, ...(profile ? { profile } : {}) });
    jobs.read(m, file, profile);
    return status(m.id);
  }

  // A video dropped on the page: the browser can't tell the server where the file is, so it sends the bytes
  // and the copy is kept in the session folder (out of git, like every session).
  async function importVideoUpload(name, profileName, req) {
    const profile = askedProfile(profileName);
    const clean = basename(String(name)).replace(/[^\w.\- ()]/g, '_') || 'video';
    const m = sessions.create(basename(clean, extname(clean)), { kind: 'video', name: clean, uploaded: true, ...(profile ? { profile } : {}) });
    const file = sessions.file(m.id, `source${extname(clean).toLowerCase() || '.mp4'}`);
    try { await jobs.copy(m.id, req, file); } catch (e) {
      sessions.remove(m.id);
      throw e;
    }
    jobs.read(m, file, profile);
    return status(m.id);
  }

  // Part of a YouTube video: downloaded into the session folder, read, then removed (ui/jobs.mjs).
  function importYouTube(data, profileName) {
    const profile = askedProfile(profileName);
    const url = youtubeUrl(data.url);
    if (!url) throw new HttpError(400, 'That is not a YouTube video link.');
    const from = clockSeconds(data.from), to = clockSeconds(data.to);
    if (Number.isNaN(from) || Number.isNaN(to)) throw new HttpError(400, 'Give times as 90, 1:30 or 1:02:03.');
    if (to != null && to <= (from ?? 0)) throw new HttpError(400, 'The end time has to be after the start time.');
    const m = sessions.create(`YouTube ${url.slice(-11)}`, { kind: 'youtube', url, from, to, ...(profile ? { profile } : {}) });
    jobs.download(m, { url, from, to }, profile, (title) => { if (title) sessions.rename(m, title); });
    return status(m.id);
  }

  async function captureList() {
    if (hosted) return []; // the server's own cameras and screen are nobody's game
    try { return captureChoices(await captures.list()); } catch (e) {
      throw new HttpError(400, e.code === 'ENOENT' ? 'ffmpeg is not installed, or not on the PATH. The README says how to install it.' : `The capture devices could not be listed: ${e.message}`);
    }
  }

  // A live capture: read until it is stopped. One at a time, since each reads in real time.
  async function importLive(data) {
    const profile = askedProfile(data?.profile);
    // A window or screen the page shares is picked in the browser: the page sends its pictures once this has answered.
    const shared = data?.source === SHARED;
    const choice = shared ? { label: 'Shared window' } : (await captureList()).find((c) => c.id === data?.source);
    if (!choice) throw new HttpError(400, data?.source ? 'That source is not connected any more. Pick another one.' : 'Pick what to capture first.');
    if (jobs.capturing()) throw new HttpError(409, 'A live capture is already running. Stop it before starting another.');
    const now = new Date(), two = (n) => String(n).padStart(2, '0');
    const title = `Live ${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}:${two(now.getMinutes())}`;
    const m = sessions.create(title, { kind: 'live', name: choice.label, ...(shared ? { shared } : {}), ...(profile ? { profile } : {}) });
    // The pictures open only with this key, which goes to the reader on its command line and into no answer of the app.
    const key = shared ? randomBytes(16).toString('hex') : null;
    const source = shared ? { url: `http://127.0.0.1:${server.address().port}/api/logs/${encodeURIComponent(m.id)}/frames?key=${key}` } : choice.source;
    // The teams its window showed before the capture started belong to it, and so does one still being looked at.
    if (shared && data.share) {
      if (data.share === seen.share) sessions.addTeamsSeen(m.id, seen.teams);
      seen = { share: data.share, teams: data.share === seen.share ? seen.teams : [], log: m.id };
    }
    jobs.capture(m, captures.args(source, sessions.dir(m.id)), profile, { key });
    return status(m.id);
  }

  function feedOf(id) {
    const feed = jobs.feed(id);
    if (!feed) throw new HttpError(409, 'This live capture is not running any more.');
    return feed;
  }
  async function takeFrame(id, req) {
    feedOf(id);
    const jpeg = await bytes(req, MAX_FRAME);
    if (!feedOf(id).push(jpeg)) throw new HttpError(400, 'Expected a JPEG picture.');
    return { ok: true };
  }

  // Where the game is in a picture of the shared window, and which screen it is. `also`: the area in use, as
  // "x,y,w,h" in fractions of the picture, tried first; `first`: the screen in use; `share`: the page's name for this share.
  async function find(url, req) {
    const jpeg = await bytes(req, MAX_FRAME);
    if (!(jpeg.length > 3 && jpeg[0] === 0xff && jpeg[1] === 0xd8)) throw new HttpError(400, 'Expected a JPEG picture.');
    const [x, y, w, h] = (url.searchParams.get('also') ?? '').split(',').map(Number);
    const also = [x, y, w, h].every((v) => Number.isFinite(v) && v >= 0 && v <= 1) && w > 0 && h > 0 ? [{ x, y, w, h }] : [];
    const at = Date.now() / 1000;
    const { team, ...answer } = await locator.locate(jpeg, { also, first: askedProfile(url.searchParams.get('first')) });
    // Which screens the pictures of a running capture were read as (readAs, below).
    const log = url.searchParams.get('log');
    if (team) teamSeen({ at, ...team }, log, url.searchParams.get('share'));
    // A team menu or sheet is no reason to keep a log: it shows before a battle, and its turns are what is weighed.
    if (log && answer.found && !answer.found.menu && !answer.found.sheet && jobs.feed(log)) {
      for (const id of readIn.keys()) if (!jobs.feed(id)) readIn.delete(id); // captures that ended
      const times = readIn.get(log) ?? new Map();
      readIn.set(log, times.set(answer.found.profile, (times.get(answer.found.profile) ?? 0) + 1));
    }
    return answer;
  }
  // The teams a shared window showed (its team menu, a broadcast's sheets) before its capture runs, for the last share
  // that showed one; `log`: its capture, once started. A running capture's go to its folder at once.
  let seen = { share: null, teams: [], log: null };
  // A tab or sheet left open is looked at again and again: after the first few looks one in a while is kept, as the reader
  // reads it (reader/sheet.mjs).
  const LOOKS_KEPT = 5, KEEP_EVERY_S = 20;
  const showing = (r) => r.teamScreen?.tab ?? `${r.sheet.side} ${r.sheet.player}`;
  function teamSeen(row, log, share) {
    const id = log ?? (share && share === seen.share ? seen.log : null);
    if (id && !jobs.feed(id)) return;
    if (!share && !id) return;
    if (share !== seen.share || seen.log !== id) seen = { share, teams: [], log: id };
    const before = seen.teams.slice(-LOOKS_KEPT), many = before.length === LOOKS_KEPT && before.every((r) => showing(r) === showing(row));
    if (many && row.at - before.at(-1).at < KEEP_EVERY_S) return;
    seen.teams.push(row);
    if (id) sessions.addTeamsSeen(id, [row]);
  }
  // Capture -> how often its shared picture was read as each screen. Twice counts as read: a change of screen asks
  // for two looks too, and one false read must not outweigh them.
  const readIn = new Map();
  const READ_TWICE = 2;

  // Reads a running capture of a shared window as another screen from here on.
  async function readAs(id, data) {
    if (!sessions.exists(id)) throw new HttpError(404, 'No such turn log.');
    const profile = askedProfile(data?.profile);
    if (!profile) throw new HttpError(400, 'Expected JSON with a "profile".');
    const all = profiles(), to = all.find((p) => p.name === profile), now = sessions.meta(id).source.profile;
    // A new reader starts the log anew. With turns in it the capture goes on as the screen it has, unless that screen
    // was never read in its pictures: its turns are then noise, read at another screen's places.
    if (!jobs.feed(id)) { readIn.delete(id); throw new HttpError(409, 'This live capture is not running any more.'); }
    if (now !== profile && sessions.hasTurns(id) && (readIn.get(id)?.get(now) ?? 0) >= READ_TWICE) throw new HttpError(409, `This capture has turns read as ${now ? screenText(all, now) : 'its first screen'}, so it goes on as that. To read ${screenText(all, profile)}, stop the capture and start a new one.`);
    if (!await jobs.readAs(id, profile, to.aspect)) throw new HttpError(409, 'This live capture is not running any more.');
    return status(id);
  }

  async function stopLive(id) {
    if (!sessions.exists(id)) throw new HttpError(404, 'No such turn log.');
    if (!await jobs.endCapture(id)) throw new HttpError(409, 'This live capture is not running any more.');
    return status(id);
  }

  // A finished or live session with its events and what the Replay page needs to draw them.
  async function full(id, extra = {}) {
    const has = sessions.hasLog(id); // a live capture has none until its first text
    const events = has ? sessions.readLog(id) : [];
    const now = status(id), team = now.state === 'live' ? sessions.teamRead(id) : null, names = speciesIn(events);
    for (const s of team?.team?.sets ?? []) if (s.species) names.add(s.species);
    return { ...now, ...(team ? { team } : {}), ...extra, rev: has ? sessions.rev(id) : null, events, pokemon: await pokemonInfo(names) };
  }
  const finished = (id) => {
    if (!sessions.exists(id)) throw new HttpError(404, 'No such turn log.');
    if (status(id).state !== 'done') throw new HttpError(409, 'This turn log is not finished yet.');
  };

  // One correction from the Replay page (ui/log-edit.mjs says what a correction can be).
  function edit(id, data) {
    finished(id);
    if (!data || typeof data !== 'object') throw new HttpError(400, 'Expected JSON with a correction.');
    const events = sessions.readLog(id);
    // The page names the version of the log it was looking at, so a correction never lands on one it has not seen.
    if (data.rev !== sessions.rev(id)) throw new HttpError(409, 'This turn log has changed since the page loaded it. Reload the page and try again.');
    let result;
    try { result = applyEdit(events, data); } catch (e) { throw e instanceof EditError ? new HttpError(400, e.message) : e; }
    sessions.saveLog(id, result.events);
    return full(id, { at: result.at });
  }

  function revert(id) {
    finished(id);
    sessions.revertLog(id);
    return full(id);
  }

  let reviewed = null; // the last review worked out: { asked, view }
  // What one game says of the opposing sets (ui/review-view.mjs). game: its number on the Battle page, from 1.
  async function review(id, game) {
    finished(id);
    const games = splitGames(sessions.readLog(id)).filter((g) => g.events.length);
    const g = games[Number(game ?? 1) - 1];
    if (!g) throw new HttpError(404, 'There is no such game in this turn log.');
    const { ctx, reviewLog, reviewView, sameMatch, icons } = await loadReviewer();
    const eventsOf = (x) => [x.match, ...x.events].filter(Boolean);
    // A broadcast's best-of-three is read together.
    const together = sameMatch(ctx, games.map(eventsOf), games.indexOf(g));
    const events = together.flatMap((i) => eventsOf(games[i])), teamPaste = sessions.team(id);
    // Forms chosen by hand are kept by match: another match of the session can have the other form.
    const forms = Object.fromEntries(Object.entries(sessions.forms(id)).flatMap(([k, form]) => { const [first, side, species] = k.split('|'); return Number(first) === together[0] ? [[`${side}:${species}`, form]] : []; }));
    // Reading both sides of a broadcast takes seconds when no team sheet was shown, and its games share the answer.
    const asked = JSON.stringify([id, sessions.rev(id), together, teamPaste, forms]);
    if (reviewed?.asked !== asked) reviewed = { asked, view: reviewView(ctx, reviewLog(ctx, events, { teamPaste, forms }), events, { numbers: together.map((i) => i + 1), names: together.map((i) => games[i].match?.game ?? i + 1) }) };
    const { view } = reviewed;
    const cards = view.sides?.flatMap((s) => s.cards) ?? view.cards;
    for (const card of cards) for (const item of card.items) item.icon = icons.get(item.name) ?? null;
    return { ...view, team: Boolean(teamPaste), pokemon: await pokemonInfo(cards.flatMap((c) => [c.species, c.form])) };
  }

  // The form of a Pokémon whose name does not tell it, chosen on the Battle page; form null lets the readings decide
  // again. Kept beside the turn log, for the match the game belongs to.
  async function saveForm(id, { game, side, species, form }) {
    finished(id);
    const games = splitGames(sessions.readLog(id)).filter((g) => g.events.length);
    const g = games[Number(game ?? 1) - 1];
    if (!g) throw new HttpError(404, 'There is no such game in this turn log.');
    const { ctx, formsOf, sameMatch } = await loadReviewer();
    const eventsOf = (x) => [x.match, ...x.events].filter(Boolean);
    const together = sameMatch(ctx, games.map(eventsOf), games.indexOf(g)), [first] = together;
    const entry = ctx.pokemonLookup.get(String(species ?? '').toLowerCase().replace(/[^a-z0-9]/g, ''));
    const choices = formsOf(ctx, entry).map((f) => f.name);
    if (!['you', 'opp'].includes(side) || choices.length < 2 || (form != null && !choices.includes(form))) throw new HttpError(400, 'That is not a form this Pokémon can be.');
    // Only for a Pokémon that side has in this match.
    const baseOf = (name) => { const x = ctx.pokemonLookup.get(String(name ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')); return x?.baseSpecies ?? x?.name; };
    const there = together.flatMap((i) => games[i].events).some((e) => (e.type === 'turn' ? ['left', 'right'].map((slot) => e.active?.[side]?.[slot]?.species) : e.side === side ? [e.species, e.in, e.out, e.form] : []).some((name) => name && baseOf(name) === entry.name));
    if (!there) throw new HttpError(400, 'That is not a form this Pokémon can be.');
    const forms = sessions.forms(id), key = `${first}|${side}|${entry.name}`;
    if (form == null) delete forms[key]; else forms[key] = form;
    sessions.saveForms(id, forms);
    return { ok: true };
  }

  // Your team, pasted because the recording does not show its stat points. Kept with the turn log, for all its games.
  async function saveTeam(id, text) {
    finished(id);
    const { ctx, parseTeamPaste } = await loadReviewer();
    // A set without stat points would be taken as exact with a usual spread, so only those that have them are kept.
    const known = text.replace(/\r\n?/g, '\n').split(/\n\s*\n/).filter((set) => /^\s*(SPs|EVs):/mi.test(set)).join('\n\n');
    if (!parseTeamPaste(ctx, known).size) throw new HttpError(400, 'No set with stat points was found. Paste the team as PokéCal or Showdown exports it, with its "SPs:" lines.');
    // The page asks for the sets that are missing, so those pasted before stay unless pasted again.
    const given = parseTeamPaste(ctx, known);
    const before = sessions.team(id).split('\n\n').filter((set) => ![...parseTeamPaste(ctx, set).keys()].some((species) => given.has(species)));
    sessions.saveTeam(id, [...before, known].join('\n\n'));
    return { ok: true };
  }

  async function remove(id) {
    if (!sessions.exists(id)) throw new HttpError(404, 'No such turn log.');
    await jobs.stop(id);
    sessions.remove(id);
  }

  async function route(req, url) {
    const p = url.pathname;
    if (req.method === 'GET' && STATIC[p]) return { file: join(here, STATIC[p]) };
    if (req.method === 'GET' && p === '/api/logs') return { json: list() };
    if (req.method === 'GET' && p === '/api/limits') return { json: { maxUploadBytes } };
    if (req.method === 'GET' && p === '/api/profiles') return { json: profiles() };
    if (req.method === 'GET' && p === '/api/captures') return { json: (await captureList()).map(({ id, label }) => ({ id, label })) };
    if (req.method === 'GET' && p === '/api/pokemon-names') return { json: await pokemonInfo() };
    if (req.method === 'GET' && p === '/api/names') return { json: await chineseNames() };
    const one = p.match(/^\/api\/logs\/([^/]+)$/);
    if (one && req.method === 'GET') {
      const id = decodeId(one[1]);
      if (!sessions.exists(id)) throw new HttpError(404, 'No such turn log.');
      const s = status(id);
      return { json: s.state === 'done' || s.state === 'live' ? await full(id) : s };
    }
    const frames = p.match(/^\/api\/logs\/([^/]+)\/(frame|frames)$/);
    if (frames && frames[2] === 'frame' && req.method === 'POST') return { json: await takeFrame(decodeId(frames[1]), req) };
    if (frames && frames[2] === 'frames' && req.method === 'GET') {
      const feed = feedOf(decodeId(frames[1]));
      if (url.searchParams.get('key') !== feed.key) throw new HttpError(403, 'Only the reader can open this.');
      return { feed };
    }
    if (req.method === 'POST' && p === '/api/locate') return { json: await find(url, req) };
    const sets = p.match(/^\/api\/logs\/([^/]+)\/(review|team|form)$/);
    if (sets && sets[2] === 'review' && req.method === 'GET') return { json: await review(decodeId(sets[1]), url.searchParams.get('game')) };
    if (sets && sets[2] === 'form' && req.method === 'POST') { let asked; try { asked = JSON.parse((await bytes(req, 1024)).toString('utf8')); } catch { throw new HttpError(400, 'That is not a form this Pokémon can be.'); } return { json: await saveForm(decodeId(sets[1]), asked ?? {}) }; }
    if (sets && sets[2] === 'team' && req.method === 'POST') return { json: await saveTeam(decodeId(sets[1]), (await bytes(req, MAX_TEAM)).toString('utf8')) };
    const act = p.match(/^\/api\/logs\/([^/]+)\/(edit|revert|stop|screen|name)$/);
    if (act && req.method === 'POST') {
      const id = decodeId(act[1]);
      if (act[2] === 'name') { let data; try { data = JSON.parse((await bytes(req, 4096)).toString('utf8')); } catch { data = null; } return { json: rename(id, data?.name) }; }
      if (act[2] === 'stop') return { json: await stopLive(id) };
      if (act[2] === 'revert') return { json: await revert(id) };
      let data; try { data = JSON.parse(await body(req)); } catch { data = null; }
      if (act[2] === 'screen') return { json: await readAs(id, data) };
      return { json: await edit(id, data) };
    }
    if (one && req.method === 'DELETE') { await remove(decodeId(one[1])); return { json: { ok: true } }; }
    if (req.method === 'POST' && p === '/api/import/file') return { json: await importFile(url.searchParams.get('name') ?? 'turn-log.jsonl', await body(req)), status: 201 };
    if (req.method === 'POST' && p === '/api/import/live') {
      let data; try { data = JSON.parse(await body(req)); } catch { data = null; }
      return { json: await importLive(data), status: 201 };
    }
    if (req.method === 'POST' && p === '/api/import/video') {
      let data; try { data = JSON.parse(await body(req)); } catch { data = null; }
      if (typeof data?.path !== 'string') throw new HttpError(400, 'Expected JSON with a "path".');
      return { json: importVideo(data.path, data.profile), status: 201 };
    }
    if (req.method === 'POST' && p === '/api/import/youtube') {
      let data; try { data = JSON.parse(await body(req)); } catch { data = null; }
      if (typeof data?.url !== 'string') throw new HttpError(400, 'Expected JSON with a "url".');
      return { json: importYouTube(data, data.profile), status: 201 };
    }
    if (req.method === 'POST' && p === '/api/import/video-upload') return { json: await importVideoUpload(url.searchParams.get('name') ?? 'video.mp4', url.searchParams.get('profile'), req), status: 201 };
    throw new HttpError(404, 'Not found.');
  }

  // Whether `key` is the key of the running capture `raw` names.
  function keyOpens(raw, key) {
    let feed; try { feed = jobs.feed(decodeId(raw)); } catch { return false; }
    return typeof key === 'string' && typeof feed?.key === 'string' && key.length === feed.key.length && timingSafeEqual(Buffer.from(key), Buffer.from(feed.key));
  }

  const server = httpServer(async (req, res) => {
    const send = (status, type, data) => { res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); res.end(data); };
    try {
      // Local use only: refuse requests that reach this port under another host name (DNS rebinding) and
      // writes that another site's page tries to make.
      const host = String(req.headers.host ?? '').replace(/:\d+$/, '').toLowerCase();
      if (!names.has(host)) throw new HttpError(403, 'This app only answers on this machine.');
      const url = new URL(req.url, 'http://127.0.0.1');
      // The reader has no password: it opens a shared window's pictures from this machine with their key (takes the
      // place of the password for that stream alone; a wrong key is asked for the password like anything else).
      const stream = req.method === 'GET' && url.pathname.match(/^\/api\/logs\/([^/]+)\/frames$/);
      if (!allowed(req) && !(stream && LOCAL_HOSTS.includes(host) && keyOpens(stream[1], url.searchParams.get('key')))) {
        res.setHeader('www-authenticate', 'Basic realm="PokeCal Tracker", charset="UTF-8"');
        throw new HttpError(401, 'The password is needed.');
      }
      const origin = req.headers.origin;
      if (req.method !== 'GET' && origin && (!URL.canParse(origin) || new URL(origin).host !== req.headers.host)) throw new HttpError(403, 'Cross-site request refused.');
      const out = await route(req, url);
      if (out.feed) out.feed.attach(res);
      else if (out.file) send(200, MIME[extname(out.file)] ?? 'application/octet-stream', readFileSync(out.file));
      else send(out.status ?? 200, 'application/json; charset=utf-8', JSON.stringify(out.json));
    } catch (e) {
      const status = e.status ?? 500;
      if (status === 500) console.error(e);
      send(status, 'application/json; charset=utf-8', JSON.stringify({ error: e.status ? e.message : 'Something went wrong in the tracker app; the terminal has the details.' }));
    }
  });
  server.stopJobs = () => jobs.stopAll();
  server.on('close', () => { server.stopJobs(); locator.close(); });
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
  const sessionsDir = resolve(opt('--sessions', join(root, 'sessions')));
  const maxGb = Number(opt('--max-upload-gb', MAX_UPLOAD / 1024 ** 3));
  if (!(maxGb > 0)) { console.error('--max-upload-gb needs a number above 0.'); process.exit(1); }
  // On a server: --host (or HOST) is the address to listen on, --public-host (or POKECAL_HOSTS) the names it is
  // reached under, comma-separated, and POKECAL_PASSWORD the password (environment only: a command line can be read
  // by other users of the machine). HOST and PORT count only with a public name.
  const publicHosts = String(opt('--public-host', process.env.POKECAL_HOSTS ?? '')).split(',').map((h) => h.trim()).filter(Boolean);
  // HOST and PORT are a hosting platform's; on a person's own machine a shell may set them to something else.
  const fromHost = (name) => (publicHosts.length ? process.env[name] : '') || null;
  const listenOn = opt('--host', fromHost('HOST') ?? '127.0.0.1');
  const password = process.env.POKECAL_PASSWORD || null;
  const refuse = (why) => { console.error(why); process.exit(1); };
  // The reader opens a shared window's pictures at 127.0.0.1, so the app has to listen there too.
  if (!['127.0.0.1', '0.0.0.0'].includes(listenOn)) refuse('--host takes 127.0.0.1 (this machine only) or 0.0.0.0 (every address of this machine).');
  if (password != null && password.length < MIN_PASSWORD) refuse(`POKECAL_PASSWORD needs at least ${MIN_PASSWORD} characters.`);
  if (listenOn !== '127.0.0.1' || publicHosts.length) {
    if (password == null) refuse(`To answer other machines the app needs a password: set POKECAL_PASSWORD (at least ${MIN_PASSWORD} characters).`);
    if (!publicHosts.length) refuse('To answer other machines the app needs the name it is reached under: --public-host tracker.example (or POKECAL_HOSTS).');
  }
  const server = createApp({ sessionsDir, maxUploadBytes: maxGb * 1024 ** 3, publicHosts, password });
  server.listen(Number(opt('--port', fromHost('PORT') ?? 4173)), listenOn, () => {
    const url = publicHosts.length ? `https://${publicHosts[0]}/` : `http://127.0.0.1:${server.address().port}/`;
    // Reading jobs run in their own process group, so Ctrl-C has to stop them by hand.
    for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => { server.stopJobs().then(() => process.exit(0)); });
    console.log(`PokéCal Tracker: ${url}${publicHosts.length ? ` (listening on ${listenOn}, port ${server.address().port}; a password is asked for)` : ''}\nTurn logs are kept in ${sessionsDir}\nCtrl-C stops it.`);
    if (!args.includes('--no-open') && !publicHosts.length) {
      const [cmd, a] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
      spawn(cmd, a, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
    }
  });
}
