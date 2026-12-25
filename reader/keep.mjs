// Keeps the picture of a live run: the samples the reader looked at, in order, as a video beside the readings. A live
// capture is gone once it is read, so without this nothing a live run read wrong can be looked at or read again.
// `picture.samples` beside it names the sample (`i` in ocr.jsonl) of each frame, one number a line: line k is frame k.
// It is the whole capture, as it came: `track.mjs --live --file <file>` reads it the way the run did (a live run
// finds the game's picture in it; a file run does not).
//
//   const keep = keepPicture('sessions/x/picture.mp4', { width, height, fps });   keep.write(frame.data); await keep.end();
//
// The encoder is ffmpeg's libx264 at its cheapest setting and a quality that keeps the text readable: it shares the
// machine with the reader. The file is written in fragments, so a run that is killed leaves a video that plays. A
// machine too slow to encode in step loses pictures here, never in the reader: a sample the encoder has no room for
// is left out, so the pictures thin out while it is behind and none stands in for another. (Writing the last picture
// again instead froze the file for a minute and more on the first live run: a repeat is as much work to take in.)
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { FFMPEG } from './source.mjs';

export const PICTURE = 'picture.mp4';
export const samplesOf = (picture) => picture.replace(/\.[^./\\]+$/, '.samples');
const MAX_WAITING = 3; // frames the encoder may be behind

export function keepPicture(path, { width, height, fps, log = () => {}, ffmpeg = FFMPEG }) {
  const ff = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${width}x${height}`, '-r', String(fps), '-i', 'pipe:0',
    '-an', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '30', '-pix_fmt', 'yuv420p', '-g', String(fps * 5), '-movflags', '+frag_keyframe+empty_moov', '-y', path], { stdio: ['pipe', 'ignore', 'pipe'] });
  let failed = null, waiting = 0, missed = 0, written = 0, err = '';
  // The list of samples is opened with the first picture, and its own fault costs the list, not the picture.
  let samples = null, listFault = null;
  const list = () => (samples ??= createWriteStream(samplesOf(path)).on('error', (e) => { listFault ??= e.message; }));
  // 255 is ffmpeg stopped by Ctrl-C, which a terminal sends to it too: it closes the file first, so that is no failure.
  const closed = new Promise((res) => ff.on('close', (code) => { if (code && code !== 255) failed ??= `ffmpeg ended with code ${code}`; res(); }));
  ff.on('error', (e) => { failed ??= e.message; });
  ff.stderr.on('data', (d) => { err = (err + d).slice(-400); });
  ff.stdin.on('error', (e) => { failed ??= e.message; });
  const fail = () => { if (failed) { log(`keep: the picture is no longer kept (${failed}${err.trim() ? `: ${err.trim().split('\n').at(-1)}` : ''})`); failed = false; } };
  return {
    get written() { return written; },
    get missed() { return missed; },
    // `data`: sample `i`, packed RGB. The reader reuses its buffers, so the bytes are copied.
    write(data, i) {
      if (failed !== null) { fail(); return; }
      if (waiting >= MAX_WAITING) { missed++; return; }
      waiting++; written++;
      if (!listFault) list().write(`${i}\n`);
      ff.stdin.write(Buffer.from(data), () => { waiting--; });
    },
    async end() {
      if (failed === null) ff.stdin.end();
      await Promise.all([closed, samples && !listFault ? new Promise((res) => { samples.once('error', res); samples.end(res); }) : null]);
      fail();
      if (listFault) log(`keep: the list of the picture's samples was not written (${listFault})`);
      if (missed) log(`keep: ${missed} of ${written + missed} samples have no picture (the encoder was behind)`);
    },
  };
}

// Pictures take room: of the runs kept in one folder of sessions, only the newest `keep` hold theirs.
export function prunePictures(sessionDir, keep) {
  const root = dirname(sessionDir);
  let all = [];
  try {
    // A run's folder holds its readings: a picture.mp4 anywhere else is not ours to delete.
    all = readdirSync(root).filter((d) => existsSync(join(root, d, 'ocr.jsonl'))).map((d) => join(root, d, PICTURE)).flatMap((p) => { try { return [{ p, at: statSync(p).mtimeMs }]; } catch { return []; } });
  } catch { return []; }
  const gone = all.sort((a, b) => b.at - a.at).slice(keep).map((x) => x.p);
  for (const p of gone) { rmSync(p, { force: true }); rmSync(samplesOf(p), { force: true }); }
  return gone;
}
