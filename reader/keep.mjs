// Keeps the picture of a live run: the samples the reader looked at, in order, as a video beside the readings. A live
// capture is gone once it is read, so without this nothing a live run read wrong can be looked at or read again.
// Frame k of the file is sample k of ocr.jsonl (`i`). It is the whole capture, as it came: `track.mjs --live --file <file>`
// reads it the way the run did (a live run finds the game's picture in it; a file run does not).
//
//   const keep = keepPicture('sessions/x/picture.mp4', { width, height, fps });   keep.write(frame.data); await keep.end();
//
// The encoder is ffmpeg's libx264 at a quality that keeps the text readable (about 100 to 200 MB for 20 minutes of an
// iPad screen). The file is written in fragments, so a run that is killed leaves a video that plays. A machine too
// slow to encode in step loses pictures here, never in the reader: a sample the encoder has no room for is written
// as a repeat of the one before, so the numbering holds.
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { FFMPEG } from './source.mjs';

export const PICTURE = 'picture.mp4';
const MAX_WAITING = 3; // frames the encoder may be behind

export function keepPicture(path, { width, height, fps, log = () => {}, ffmpeg = FFMPEG }) {
  const ff = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${width}x${height}`, '-r', String(fps), '-i', 'pipe:0',
    '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '30', '-pix_fmt', 'yuv420p', '-g', String(fps * 5), '-movflags', '+frag_keyframe+empty_moov', '-y', path], { stdio: ['pipe', 'ignore', 'pipe'] });
  let failed = null, waiting = 0, repeats = 0, written = 0, err = '';
  // 255 is ffmpeg stopped by Ctrl-C, which a terminal sends to it too: it closes the file first, so that is no failure.
  const closed = new Promise((res) => ff.on('close', (code) => { if (code && code !== 255) failed ??= `ffmpeg ended with code ${code}`; res(); }));
  ff.on('error', (e) => { failed ??= e.message; });
  ff.stderr.on('data', (d) => { err = (err + d).slice(-400); });
  ff.stdin.on('error', (e) => { failed ??= e.message; });
  const fail = () => { if (failed) { log(`keep: the picture is no longer kept (${failed}${err.trim() ? `: ${err.trim().split('\n').at(-1)}` : ''})`); failed = false; } };
  let last = null;
  return {
    get written() { return written; },
    get repeats() { return repeats; },
    // `data`: one sample, packed RGB. The reader reuses its buffers, so the bytes are copied.
    write(data) {
      if (failed !== null) { fail(); return; }
      const late = waiting >= MAX_WAITING && last;
      if (late) repeats++;
      const buf = late ? last : Buffer.from(data);
      last = buf;
      waiting++; written++;
      ff.stdin.write(buf, () => { waiting--; });
    },
    async end() {
      if (failed === null) ff.stdin.end();
      await closed;
      fail();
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
  for (const p of gone) rmSync(p, { force: true });
  return gone;
}
