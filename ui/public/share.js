// The window or screen this page shares, and the pictures of it that go to the reader. One module for both pages:
// Import starts the share and then turns into the Battle page without loading a new document (battle.js), because a
// share ends with the document that started it.
import { guessArea, pictureSize, validArea } from './game-area.js';

const PICTURE_MS = 250; // the rate the reader samples at (FEED_FPS in reader/source.mjs)
const JPEG_QUALITY = 0.92;

export const canShare = () => !!navigator.mediaDevices?.getDisplayMedia;

let stream = null, video = null, ratio = null, fitTo = null, area = null, canvas = null, screenAspect = null, sendingTo = null, ticker = null, sending = false, lostAt = 0;
const listeners = new Set();
const changed = () => { for (const f of listeners) f(); };

// Whether pictures are coming in. It turns false when the person ends the share from the browser's own bar.
export const sharing = () => !!stream;
export const onShareChange = (f) => { listeners.add(f); };
// The session this page feeds, also while its share is interrupted.
export const feeding = () => sendingTo;
// How long the share this page feeds a session with has been gone, in milliseconds.
export const lostFor = () => (sendingTo && !stream ? Date.now() - lostAt : 0);
export const source = () => (video ? { width: video.videoWidth, height: video.videoHeight, video } : null);
export const gameArea = () => area;
// `aspect`: the area is a guess for a game of this shape, made again when the window changes size. Without it the
// area was set by hand and stays where it is.
export function setGameArea(next, aspect = null) { area = next; fitTo = aspect; ratio = video.videoWidth / video.videoHeight; changed(); }
// The game area of a window just picked, for a screen (`profile`) of shape `aspect`: the box last set by hand for that
// screen when the picture has the same shape, else a guess. True when it is the box set by hand.
export function chooseGameArea(profile, aspect) {
  const was = remembered();
  const same = !!was.area && was.profile === profile && knownWindow();
  if (same) setGameArea(was.area); else setGameArea(guessArea(video, aspect), aspect);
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

function drop() {
  for (const t of stream?.getTracks() ?? []) t.stop();
  stream = null;
}

// Asks the browser for a window, tab or screen. False when the person closed the picker. A share that is already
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
    if (fitTo) setGameArea(guessArea(v, fitTo), fitTo); else changed();
  });
  await v.play();
  drop();
  stream = next; video = v;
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
  sendingTo = id; screenAspect = aspect; canvas = null;
  if (!ticker) {
    const script = URL.createObjectURL(new Blob([`setInterval(() => postMessage(0), ${PICTURE_MS})`], { type: 'text/javascript' }));
    ticker = new Worker(script);
    ticker.addEventListener('message', () => URL.revokeObjectURL(script), { once: true });
    ticker.onmessage = send;
  }
  send();
}

export function endShare() {
  sendingTo = null; canvas = null; area = fitTo = null;
  ticker?.terminate(); ticker = null;
  drop(); video = null;
  changed();
}
