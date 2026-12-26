// What stands in for ffmpeg and ffprobe in a worker of the site: a JPEG to packed RGB, and the pictures of a shared
// window, which the app hands over one by one, as the stream of frames the reader asks ffmpeg for.
import { Buffer } from 'buffer';
import { T } from './node/shared.mjs';

// -> { data: packed RGB, width, height }, drawn to width × height when given.
export async function jpegToRgb(jpeg, width, height) {
  const bitmap = await createImageBitmap(new Blob([jpeg], { type: 'image/jpeg' }));
  const w = width ?? bitmap.width, h = height ?? bitmap.height;
  const ctx = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  const rgba = ctx.getImageData(0, 0, w, h).data, data = Buffer.allocUnsafe(w * h * 3);
  for (let i = 0, o = 0; i < rgba.length; i += 4, o += 3) { data[o] = rgba[i]; data[o + 1] = rgba[i + 1]; data[o + 2] = rgba[i + 2]; }
  return { data, width: w, height: h };
}

let latest = null, asked = false;
const waiting = new Set();
// The newest picture of the shared window (web/script-worker.mjs hands them in).
export function takePicture(jpeg) { latest = jpeg; for (const f of waiting) f(); waiting.clear(); }
function picture(url, stopped) {
  if (!asked) { asked = true; postMessage({ open: url }); }
  if (latest) return Promise.resolve(latest);
  return new Promise((res) => { const f = () => res(latest); waiting.add(f); stopped?.addEventListener('abort', f); });
}
const after = (args, flag) => args[args.indexOf(flag) + 1];
const sleep = (ms) => new Promise((res) => { setTimeout(res, ms); });

T.programs.ffprobe = async (args, { out }) => {
  const bitmap = await createImageBitmap(new Blob([await picture(after(args, '-i'))], { type: 'image/jpeg' }));
  out(`${bitmap.width},${bitmap.height}\n`);
  bitmap.close();
};
T.programs.ffmpeg = async (args, { input, out, stopped }) => {
  // One picture in, its pixels out (reader/locate-worker.mjs).
  if (args.includes('image2pipe')) { out((await jpegToRgb(await input)).data); return 0; }
  // The shared window at `fps` pictures a second, each scaled as asked (reader/source.mjs frames()). A reader that is
  // behind gets the newest picture next and none of those it missed.
  const filter = after(args, '-vf'), fps = +filter.match(/fps=([\d.]+)/)[1], [, w, h] = filter.match(/scale=(\d+):(\d+)/).map(Number);
  let drawn = null;
  for (let next = performance.now(); !stopped.aborted; next = Math.max(next + 1000 / fps, performance.now())) {
    const jpeg = await picture(after(args, '-i'), stopped);
    if (stopped.aborted) break;
    if (drawn?.jpeg !== jpeg) drawn = { jpeg, ...(await jpegToRgb(jpeg, w, h)) };
    await out(drawn.data);
    await sleep(next + 1000 / fps - performance.now());
  }
  return 0;
};
