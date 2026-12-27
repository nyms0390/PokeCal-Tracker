// The window or screen this page shares, and the pictures of it that go to the reader. One module for both pages:
// Import starts the share and then turns into the Battle page without loading a new document (battle.js), because a
// share ends with the document that started it.
import { guessArea, onLines, pictureSize, validArea } from './game-area.js';

const PICTURE_MS = 250; // the rate the reader samples at (FEED_FPS in reader/source.mjs)
const JPEG_QUALITY = 0.92;

export const canShare = () => !!navigator.mediaDevices?.getDisplayMedia;

let stream = null, video = null, ratio = null, fitTo = null, area = null, canvas = null, screenAspect = null, sendingTo = null, ticker = null, sending = false, lostAt = 0;
let shareName = null, readerUp = false, menuOpen = false; // menuOpen: the last look saw your own team menu
let located = null, wanted = null, looking = false, lookedAt = 0, lookTimer = null, lastGuess = null, failed = false;
const listeners = new Set();
const changed = () => { for (const f of listeners) f(); };

// Names this share for the app, which keeps the teams it saw in it for the capture that follows.
export const shareId = () => shareName;
// Whether the capture's reader reads its pictures yet. Until then only a look sees a team the window shows.
export function readerReads(on) { readerUp = on; }
// Whether pictures are coming in. It turns false when the person ends the share from the browser's own bar.
export const sharing = () => !!stream;
export const onShareChange = (f) => { listeners.add(f); };
// The session this page feeds, also while its share is interrupted.
export const feeding = () => sendingTo;
// How long the share this page feeds a session with has been gone, in milliseconds.
export const lostFor = () => (sendingTo && !stream ? Date.now() - lostAt : 0);
export const source = () => (video ? { width: video.videoWidth, height: video.videoHeight, video } : null);
export const gameArea = () => area;
// The sides of the likeliest rectangles the last look found in the shared picture, { x, y } in fractions of it: the box a person
// drags is held to them (areaEditor in game-area.js).
export const lines = () => straight;
// `aspect`: the area is a guess for a game of this shape, made again when the window changes size. Without it the
// area was set by hand and stays where it is.
export function setGameArea(next, aspect = null) { area = next; fitTo = aspect; recalled = null; ratio = video.videoWidth / video.videoHeight; lookedAt = 0; changed(); }
// The game area of a window just picked, for a screen (`profile`) of shape `aspect`: the box last set by hand for that
// screen when the picture has the same shape, else a guess. True when it is the box set by hand.
// A window of the same shape can show its game elsewhere (another page, a video scrolled or made larger), so that box
// is on trial until the first look: it stays when its sides lie on this picture's lines, else it is a guess like any.
export function chooseGameArea(profile, aspect) {
  const was = remembered();
  const same = !!was.area && was.profile === profile && knownWindow();
  if (same) { setGameArea(was.area); recalled = aspect; } else setGameArea(guessArea(video, aspect), aspect);
  return !!same;
}

// What the next capture starts from: { profile, shape, area?, picked? }, the area only when it was set
// by hand, `picked` when the game screen was.
const REMEMBERED = 'pokecal-tracker.share';
export function remembered() {
  try {
    const { area, ...was } = JSON.parse(localStorage.getItem(REMEMBERED)) ?? {};
    return validArea(area) ? { ...was, area } : was;
  } catch { return {}; }
}
// Whether the box or the screen remembered was set by hand on a picture of the shape now shared.
export const knownWindow = () => { const was = remembered(); return !!(was.area || was.picked) && Math.abs(was.shape / (video.videoWidth / video.videoHeight) - 1) < 0.01; };
export function remember(profile, picked = false) {
  try { localStorage.setItem(REMEMBERED, JSON.stringify({ profile, shape: ratio, ...(picked ? { picked } : {}), ...(fitTo ? {} : { area }) })); } catch { /* storage is off: nothing is remembered */ }
}

// ---------- finding the game by reading ----------
// The app looks at the whole shared picture (/api/locate): where the game is, and which screen it is, told by what can
// be read at the places a screen draws its HP and names. Until a battle shows nothing can be read, and the answer is
// the likeliest rectangle by the picture's lines. What was read replaces a box or a screen that does not read, however
// it was set; a box that reads stays.
// How often: your team menu is open and no reader reads it (its two tabs can be up for a second or two each); until the
// game was read and a reader reads it; after; when the app could not look.
const LOOK_MS = { menu: 0, unsure: 1000, sure: 5000, failed: 15000 };
const LOOK_WIDTH = 2560; // the widest picture sent
const SAME = 0.004; // areas this close are one: a line a pixel off is no reason to move the box
let lookCanvas = null, straight = { x: [], y: [] }, recalled = null;

// What the last look found: null before the first answer, else { sure, profile?, times?, ratio?, failed? }: `sure` with
// the screen (`profile`) that was read, `times` looks in a row; or not sure with the shape of the likeliest rectangle
// (`ratio`, null when there is none); `failed` when the app could not look at the picture at all.
export const found = () => located;
// The screen in use, which a look prefers among equals.
export function wantScreen(profile) { wanted = profile || null; }
const sameArea = (a, b) => !!a && !!b && ['x', 'y', 'w', 'h'].every((k) => Math.abs(a[k] - b[k]) <= SAME);

async function look() {
  const mine = stream, v = video;
  if (!mine || looking || !v?.videoWidth) return;
  looking = true; lookedAt = Date.now();
  try {
    const w = Math.min(LOOK_WIDTH, v.videoWidth), h = Math.round((w * v.videoHeight) / v.videoWidth);
    lookCanvas ??= document.createElement('canvas');
    if (lookCanvas.width !== w || lookCanvas.height !== h) { lookCanvas.width = w; lookCanvas.height = h; }
    lookCanvas.getContext('2d').drawImage(v, 0, 0, w, h);
    const jpeg = await new Promise((res) => lookCanvas.toBlob(res, 'image/jpeg', JPEG_QUALITY));
    const was = area;
    const query = new URLSearchParams({ ...(was ? { also: [was.x, was.y, was.w, was.h].map((n) => n.toFixed(5)).join(',') } : {}), ...(wanted ? { first: wanted } : {}), ...(sendingTo ? { log: sendingTo } : {}), share: shareName });
    const res = await fetch(`/api/locate?${query}`, { method: 'POST', body: jpeg });
    if (stream !== mine) return;
    const answer = res.ok ? await res.json() : null;
    // The picture's lines are the window's own, whatever became of the box meanwhile.
    if (stream === mine && answer?.lines) straight = answer.lines;
    if (stream !== mine || area !== was) return; // the share or the box changed meanwhile: look again
    if (!answer) { cannotLook(); return; }
    if (answer.skipped) return;
    if (recalled && answer.lines) {
      if (!answer.found && !onLines(area, answer.lines, SAME)) fitTo = recalled;
      recalled = null;
    }
    failed = false; menuOpen = !!answer.found?.menu;
    if (answer.found) {
      const moved = !sameArea(area, answer.found.area), other = !located?.sure || located.profile !== answer.found.profile;
      located = { sure: true, profile: answer.found.profile, times: other ? 1 : located.times + 1 };
      if (moved) {
        area = answer.found.area; fitTo = null; ratio = v.videoWidth / v.videoHeight;
        // The box of a running capture is the one the next capture of this window starts from.
        if (sendingTo && wanted === answer.found.profile) remember(wanted);
      }
      // The second look in a row is what the page goes over to another screen on: it is told at once, before the menu closes.
      if (moved || other || (located.times === 2 && located.profile !== wanted)) changed();
    } else if (!located?.sure) {
      // A guess is taken when two looks in a row give it, and never over a box set by hand (fitTo is null then).
      const g = answer.guess, twice = !!g && sameArea(g.area, lastGuess?.area) && g.ratio === lastGuess?.ratio;
      lastGuess = g;
      const next = { sure: false, ratio: g?.ratio ?? null };
      const moved = twice && fitTo != null && !sameArea(area, g.area);
      if (moved) { area = g.area; fitTo = g.ratio; }
      if (moved || !located || located.failed || located.ratio !== next.ratio) { located = next; changed(); }
    } else located.times = 0; // read before, not now: "twice in a row" starts again
  } catch { if (stream === mine) cannotLook(); } finally { looking = false; }
}
// The app could not look (no ffmpeg, no model, or it is gone): the box stays the guess from the picture's shape, the
// page says so, and the next try comes later.
function cannotLook() {
  failed = true;
  if (!located?.sure && !located?.failed) { located = { sure: false, ratio: located?.ratio ?? null, failed: true }; changed(); }
}
// Called often, from the page's timer before the capture and from the worker's during it (a hidden page's own timers
// are slowed down): looks when it is time.
function lookIfDue() {
  if (!stream) return;
  const reads = readerUp && located?.sure && located.profile === wanted; // a reader of another screen does not see the menu
  const every = failed ? LOOK_MS.failed : reads ? LOOK_MS.sure : menuOpen ? LOOK_MS.menu : LOOK_MS.unsure;
  if (Date.now() - lookedAt >= every) look();
}

function drop() {
  for (const t of stream?.getTracks() ?? []) t.stop();
  stream = null;
}

// What a page says while the browser asks, and when nothing came of it. A closed picker and a browser that refuses
// without ever showing one look the same from here, so the words cover both.
export const ASKING_TEXT = 'Your browser asks which window, tab or screen to share. The picture stays on this computer.';
export const NOTHING_PICKED_TEXT = 'Nothing was picked to share. If your browser showed no list to pick from, it or this computer does not allow sharing the screen.';

// Asks the browser for a window, tab or screen. False when the person closed the picker or the browser refused. A share that is already
// running stays until another one is picked.
export async function pick() {
  let next;
  try {
    next = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 30 } }, audio: false, selfBrowserSurface: 'exclude' });
  } catch (e) {
    // The same error name stands for a closed picker and for macOS refusing the browser; only the text differs.
    if (e.name === 'NotAllowedError' && !/system/i.test(e.message)) return false;
    throw new Error(/system/i.test(e.message)
      ? 'Your computer does not let the browser record the screen. On a Mac, allow it in System Settings, Privacy & Security, Screen Recording, then try again.'
      : `The window could not be shared: ${e.message}`);
  }
  const v = document.createElement('video');
  v.muted = true; v.srcObject = next;
  v.addEventListener('resize', () => {
    if (video !== v || !area) return;
    // Another size: what was found is found again.
    located = lastGuess = null; straight = { x: [], y: [] }; failed = false;
    if (fitTo) setGameArea(guessArea(v, fitTo), fitTo); else { lookedAt = 0; changed(); }
  });
  await v.play();
  drop();
  stream = next; video = v; shareName = crypto.randomUUID(); menuOpen = false;
  located = lastGuess = null; straight = { x: [], y: [] }; failed = false; lookedAt = 0;
  lookTimer ??= setInterval(lookIfDue, 250);
  const mine = next;
  next.getVideoTracks()[0].addEventListener('ended', () => { if (stream === mine) { stream = null; lostAt = Date.now(); changed(); } });
  changed();
  return true;
}

// Another <video> of the share, for a page to show.
export function view() {
  const v = document.createElement('video');
  v.muted = true; v.autoplay = true; v.playsInline = true; v.srcObject = stream;
  return v;
}

async function send() {
  if (sending || !stream || !sendingTo || !area || !video.videoWidth) return;
  sending = true;
  try {
    // The reader sizes everything on the first picture, so every later one is drawn to the same size: the game fills
    // the picture whatever size its window has now.
    const w = video.videoWidth, h = video.videoHeight;
    canvas ??= Object.assign(document.createElement('canvas'), pictureSize(area.w * w, screenAspect));
    canvas.getContext('2d').drawImage(video, area.x * w, area.y * h, area.w * w, area.h * h, 0, 0, canvas.width, canvas.height);
    const jpeg = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', JPEG_QUALITY));
    if (jpeg && sendingTo) await fetch(`/api/logs/${encodeURIComponent(sendingTo)}/frame`, { method: 'POST', body: jpeg });
  } catch { /* the app is restarting or gone: the page's own requests say so */ } finally { sending = false; }
}

// Sends the game area to a session's reader until endShare, in the shape of the screen it reads (`aspect`). A browser
// slows a hidden page's own timers to one a second or less, but not a worker's, and this page is hidden behind the
// game most of the time.
export function feed(id, aspect) {
  sendingTo = id; screenAspect = aspect; canvas = null; readerUp = false;
  if (!ticker) {
    const script = URL.createObjectURL(new Blob([`setInterval(() => postMessage(0), ${PICTURE_MS})`], { type: 'text/javascript' }));
    ticker = new Worker(script);
    ticker.addEventListener('message', () => URL.revokeObjectURL(script), { once: true });
    ticker.onmessage = () => { send(); lookIfDue(); };
  }
  send();
}

export function endShare() {
  sendingTo = null; canvas = null; area = fitTo = null; readerUp = false;
  ticker?.terminate(); ticker = null;
  clearInterval(lookTimer); lookTimer = null; located = lastGuess = null; straight = { x: [], y: [] };
  drop(); video = null;
  changed();
}
