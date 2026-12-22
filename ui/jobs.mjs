// Work in progress on a session: copying a dropped video, downloading part of a YouTube video, parsing an OCR
// file, reading a video.
// A job exists only while it runs. What it leaves in the session folder (turn-log.jsonl, or the error in
// session.json) says how it ended, so nothing here outlives the work.
import { spawn, spawnSync, execFile } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { createWriteStream, existsSync, statSync, openSync, readSync, closeSync, readdirSync, rmSync } from 'node:fs';
import { ytDlpArgs, ytDlpProgress } from './youtube.mjs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HttpError } from './errors.mjs';

const root = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const STDERR_TAIL = 2000; // characters of a child's stderr kept for its error message
const STOP_GRACE_MS = 3000; // how long a child gets to end by itself before it is killed
const OCR_TAIL_BYTES = 65536; // enough of ocr.jsonl's end to hold its last complete line
const gb = (bytes) => `${+(bytes / 1024 ** 3).toFixed(2)} GB`;

// The line of a script's stderr that says what went wrong: its own "track: …" message or the thrown Error,
// not the stack frames and the Node version that follow it.
export function readerError(stderr) {
  const lines = stderr.split('\n').map((l) => l.trim()).filter(Boolean);
  const hit = lines.findLast((l) => /^(track|live):/.test(l)) ?? lines.find((l) => /^(\w+)?Error:/.test(l));
  return hit ? hit.replace(/^(\w+)?Error:\s*/, '').replace(/^(track|live):\s*/, '') : null;
}

// Stops a child process together with everything it started, and resolves once it has ended. A process that
// has not ended `graceMs` after the polite signal is killed, so the caller can delete its files afterwards.
export function stopProcess(child, { graceMs = STOP_GRACE_MS } = {}) {
  if (child.exitCode != null || child.signalCode != null) return Promise.resolve();
  const ended = new Promise((res) => { child.once('close', res); });
  // A detached child leads its own process group (run-track.mjs -> track.mjs -> ffmpeg): signal the group.
  const signal = (name) => { try { process.kill(-child.pid, name); } catch { child.kill(name); } };
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
  else signal('SIGTERM');
  const kill = setTimeout(() => { if (process.platform === 'win32') child.kill(); else signal('SIGKILL'); }, graceMs);
  return ended.then(() => clearTimeout(kill));
}

// Seconds of video read so far: the `t` of the last complete line the reader has written.
function lastOcrTime(file) {
  if (!existsSync(file)) return 0;
  const size = statSync(file).size, len = Math.min(size, OCR_TAIL_BYTES), buf = Buffer.alloc(len);
  const fd = openSync(file, 'r');
  try { readSync(fd, buf, 0, len, size - len); } finally { closeSync(fd); }
  const lines = buf.toString('utf8').split('\n').filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) { try { const t = JSON.parse(lines[i]).t; if (typeof t === 'number') return t; } catch { /* a line still being written */ } }
  return 0;
}

// The files a YouTube download left in a session folder (clip.<ext>, and yt-dlp's partial and fragment files).
const clips = (dir) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.startsWith('clip.')).map((f) => join(dir, f)) : []);
// Never throws: on Windows a file another program still holds (ffprobe, a virus scanner) cannot be removed yet, and
// whatever is left is removed the next time the app starts.
const removeClips = (dir) => { for (const f of clips(dir)) { try { rmSync(f, { force: true, maxRetries: 3, retryDelay: 200 }); } catch { /* removed at the next start */ } } };

export function createJobs({ sessions, maxUploadBytes, ytDlp = ['yt-dlp'] }) {
  // No job runs yet, so any clip in a session folder was left by an app stopped without cleaning up (a crash, a kill).
  for (const id of sessions.ids()) removeClips(sessions.dir(id));
  const jobs = new Map(); // session id -> { state: 'copying' | 'downloading' | 'parsing' | 'running' | 'cancelled', child?, req?, duration?, percent? }
  const script = (name, args) => spawn(process.execPath, [join(root, name), ...args], { stdio: ['ignore', 'ignore', 'pipe'], detached: process.platform !== 'win32' });
  // Starts a job on a child process and keeps the end of its stderr for the error message.
  const start = (id, state, child) => {
    const job = { state, child, tail: '' };
    child.stderr.on('data', (d) => { job.tail = (job.tail + d).slice(-STDERR_TAIL); });
    jobs.set(id, job);
    return job;
  };
  const end = (id, job) => { if (jobs.get(id) === job) jobs.delete(id); };

  function stop(id) {
    const job = jobs.get(id);
    if (!job || job.state === 'cancelled') return Promise.resolve();
    const was = job.state;
    job.state = 'cancelled';
    if (was === 'copying') { job.req.destroy(); return Promise.resolve(); }
    return stopProcess(job.child);
  }

  return {
    // What the pages show of a job: its state, and for a video being read how far it is.
    view(id) {
      const job = jobs.get(id);
      if (!job || job.state === 'cancelled') return null;
      if (job.state === 'downloading') return { state: job.state, percent: job.percent ?? null };
      return job.state === 'running' ? { state: job.state, read: lastOcrTime(sessions.file(id, 'ocr.jsonl')), duration: job.duration ?? null } : { state: job.state };
    },

    // Runs parse.mjs on a session's ocr.jsonl without holding up the server; rejects with the parser's own reason.
    parse(id) {
      const job = start(id, 'parsing', script('parse.mjs', [sessions.file(id, 'ocr.jsonl'), sessions.file(id, 'turn-log.jsonl')]));
      return new Promise((res, rej) => {
        job.child.on('error', (e) => rej(new HttpError(400, `The parser could not read this OCR file: ${e.message}`)));
        job.child.on('close', (code) => {
          if (job.state === 'cancelled') rej(new HttpError(400, 'Cancelled.'));
          else if (code === 0) res();
          else rej(new HttpError(400, `The parser could not read this OCR file: ${readerError(job.tail) ?? `it stopped with code ${code}.`}`));
        });
      }).finally(() => end(id, job));
    },

    // Reads a video into session `m` with the same script the command line uses (run-track.mjs). Returns at once.
    // `profile` names the screen to read it as; without one the reader picks by the shape of the picture.
    // `removeAfter`: the video is a download of this session's own (a YouTube clip): removed once read, however
    // the reading ends.
    read(m, videoFile, profile, { removeAfter = false } = {}) {
      const job = start(m.id, 'running', script('run-track.mjs', [videoFile, sessions.dir(m.id), ...(profile ? ['--profile', profile] : [])]));
      execFile('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', videoFile], (err, out) => { if (!err && +out > 0) job.duration = +out; });
      // Ends the job once: a cancelled one is being removed, a failed one keeps its reason in session.json.
      const finish = (error) => {
        if (removeAfter) removeClips(sessions.dir(m.id));
        if (jobs.get(m.id) !== job) return;
        jobs.delete(m.id);
        if (error && job.state !== 'cancelled') sessions.setError(m, error);
      };
      job.child.on('error', (e) => finish(e.message));
      job.child.on('close', (code) => finish(code === 0 && sessions.hasLog(m.id) ? null : readerError(job.tail) ?? `The reader stopped with code ${code}.`));
    },

    // Downloads the part `from`..`to` (seconds, or null) of a YouTube video into session `m` with yt-dlp, then reads it
    // as `profile` and removes the download. Returns at once; `named(title)` is called with the video's title.
    download(m, { url, from, to }, profile, named) {
      const dir = sessions.dir(m.id);
      const [cmd, ...pre] = ytDlp;
      const child = spawn(cmd, [...pre, ...ytDlpArgs({ url, from, to, dir })], { stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
      const job = start(m.id, 'downloading', child);
      let out = '';
      child.stdout.setEncoding('utf8'); // a character split between two chunks stays whole
      child.stdout.on('data', (d) => {
        out += d;
        const lines = out.split('\n'); out = lines.pop();
        for (const line of lines) {
          const pct = ytDlpProgress(line);
          if (pct != null) job.percent = pct;
          else if (line.startsWith('title=')) named(line.slice(6).trim());
        }
      });
      // Ends the download once: on success the reading takes over the session, else the reason is kept.
      let ended = false;
      const fail = (error) => {
        if (ended) return; ended = true;
        removeClips(dir);
        if (jobs.get(m.id) !== job) return;
        jobs.delete(m.id);
        if (job.state !== 'cancelled') sessions.setError(sessions.meta(m.id), error);
      };
      child.on('error', (e) => fail(e.code === 'ENOENT' ? 'yt-dlp is not installed. Install it (on a Mac: brew install yt-dlp) and try again.' : `yt-dlp could not start: ${e.message}`));
      child.on('close', (code) => {
        if (ended) return;
        const clip = clips(dir).find((f) => /\.(mp4|webm|mkv|mov)$/i.test(f));
        if (code !== 0 || !clip || job.state === 'cancelled') return fail(job.tail.split('\n').map((l) => l.trim()).findLast((l) => /^ERROR:/.test(l))?.replace(/^ERROR:\s*/, 'yt-dlp: ') ?? `yt-dlp stopped with code ${code}.`);
        ended = true;
        if (jobs.get(m.id) !== job) { removeClips(dir); return; }
        jobs.delete(m.id);
        this.read(sessions.meta(m.id), clip, profile, { removeAfter: true });
      });
    },

    // Copies a dropped video from the request into `file`, up to the size limit. Rejects if it is stopped,
    // too large or empty; the caller removes the session then.
    async copy(id, req, file) {
      const tooLarge = () => new HttpError(413, `This video is larger than the limit for a dropped file (${gb(maxUploadBytes)}). Paste its path instead: a video read by path is not copied.`);
      if (Number(req.headers['content-length']) > maxUploadBytes) throw tooLarge();
      const job = { state: 'copying', req };
      jobs.set(id, job);
      let copied = 0;
      const limit = new Transform({ transform(chunk, _enc, next) { copied += chunk.length; next(copied > maxUploadBytes ? tooLarge() : null, chunk); } });
      try {
        await pipeline(req, limit, createWriteStream(file));
        if (job.state !== 'copying') throw new HttpError(400, 'Cancelled.');
        if (!statSync(file).size) throw new HttpError(400, 'The file is empty.');
      } catch (e) {
        throw e instanceof HttpError ? e : new HttpError(400, job.state === 'copying' ? `The upload stopped: ${e.message}` : 'Cancelled.');
      } finally { end(id, job); }
    },

    // Stops a session's job and waits until it has ended, so nothing keeps reading or writing in its folder.
    stop,
    stopAll: () => Promise.all([...jobs.keys()].map(stop)),
  };
}
