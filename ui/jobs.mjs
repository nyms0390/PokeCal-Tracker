// Work in progress on a session: copying a dropped video, downloading part of a YouTube video, parsing an OCR
// file, reading a video, reading a live capture.
// A job exists only while it runs. What it leaves in the session folder (turn-log.jsonl, or the error in
// session.json) says how it ended, so nothing here outlives the work.
import { spawn, spawnSync, execFile } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { createWriteStream, existsSync, mkdirSync, renameSync, statSync, openSync, readSync, closeSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { ytDlpArgs, ytDlpProgress, ytDlpTitle } from './youtube.mjs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HttpError } from './errors.mjs';
import { createFeed } from './frames.mjs';

const root = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const STDERR_TAIL = 2000; // characters of a child's stderr kept for its error message
const STDOUT_LINE = 64 * 1024; // the longest stdout line from yt-dlp that is looked at
const DOWNLOAD_STALL_MS = 5 * 60_000; // a download with nothing new for this long is stopped
const STOP_GRACE_MS = 3000; // how long a child gets to end by itself before it is killed
// A live capture reads what is queued and parses the whole session once more before it ends. That took about 0.3 s a
// match when measured, so this is far more than an evening needs.
const LIVE_STOP_GRACE_MS = 60000;
const SHARE_PAUSED_MS = 5000; // a shared window with no new picture for this long counts as paused
const SHARE_GONE_MS = 10 * 60_000; // and for this long as gone: the page was closed or crashed
const OCR_TAIL_BYTES = 65536; // enough of ocr.jsonl's end to hold its last complete line
const gb = (bytes) => `${+(bytes / 1024 ** 3).toFixed(2)} GB`;

// The line of a script's stderr that says what went wrong: its last "track: …" message or thrown Error, not the
// stack frames and the Node version that follow it.
export function readerError(stderr) {
  const lines = stderr.split('\n').map((l) => l.trim()).filter(Boolean);
  const missing = lines.map((l) => l.match(/^Error \[ERR_MODULE_NOT_FOUND\]: Cannot find package '([^']+)'/)).find(Boolean);
  if (missing) return `The package ${missing[1]} is not installed. Run "npm install" in the tracker's folder, then start the app again.`;
  const prefix = /^(track|live|\w*Error( \[\w+\])?):\s*/; // Node puts an error's code in brackets
  return lines.findLast((l) => prefix.test(l))?.replace(prefix, '').replace(/^(track|live):\s*/, '') ?? null;
}

// A reader that ended without a reason the page can show: what it printed last goes to the app's terminal.
function unexplained(job, message) {
  console.error(`${message} Its last output:\n${job.tail.trim() || '(none)'}`);
  return job.tail.trim() ? `${message} The terminal running the app shows its last output.` : message;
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
const clips = (dir) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((f) => f.isFile() && f.name.startsWith('clip.')).map((f) => join(dir, f.name)) : []);
const size = (files) => files.reduce((n, f) => { try { return n + statSync(f).size; } catch { return n; } }, 0);
// The app downloading into a session folder writes its process id there (download.pid) until the clip is gone.
const PID_FILE = 'download.pid';
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const downloadingElsewhere = (dir) => {
  try { const pid = Number(readFileSync(join(dir, PID_FILE), 'utf8')); return pid > 0 && pid !== process.pid && alive(pid); } catch { return false; }
};
const NOT_INSTALLED = process.platform === 'darwin'
  ? 'yt-dlp is not installed. Install it (brew install yt-dlp) and try again.'
  : `yt-dlp is not installed. Install it (${process.platform === 'win32' ? 'winget install yt-dlp' : 'your distribution\'s package, or pipx install yt-dlp'}; see https://github.com/yt-dlp/yt-dlp) and try again.`;
// Never throws: on Windows a file another program still holds (ffprobe, a virus scanner) cannot be removed yet, and
// whatever is left is removed the next time the app starts.
const removeClips = (dir) => {
  for (const f of clips(dir)) { try { rmSync(f, { force: true, maxRetries: 3, retryDelay: 200 }); } catch { /* removed at the next start */ } }
  if (!clips(dir).length) rmSync(join(dir, PID_FILE), { force: true });
};

export function createJobs({ sessions, maxUploadBytes, ytDlp = ['yt-dlp'], downloadStallMs = DOWNLOAD_STALL_MS, sharePausedMs = SHARE_PAUSED_MS, shareGoneMs = SHARE_GONE_MS }) {
  // No job of this app runs yet, so a YouTube session's clip was left by an app stopped without cleaning up (a crash,
  // a kill), unless another app on the same folder is still downloading it. Other sessions' files are the owner's.
  for (const id of sessions.ids()) {
    const dir = sessions.dir(id);
    let kind; try { kind = sessions.meta(id).source?.kind; } catch { /* unreadable session.json */ }
    if (kind === 'youtube' && !downloadingElsewhere(dir)) removeClips(dir);
  }
  const jobs = new Map(); // session id -> { state: 'copying' | 'downloading' | 'parsing' | 'running' | 'live' | 'cancelled', child?, req?, duration?, percent?, ended? }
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
    if (was === 'live') return endLive(job);
    job.state = 'cancelled';
    if (was === 'copying') { job.req.destroy(); return Promise.resolve(); }
    return stopProcess(job.child);
  }

  // Ends a live capture and keeps its turn log. Closing its standard input asks it to stop, on every platform;
  // resolves once it has written its last log. One that does not end in time is killed.
  function endLive(job) {
    job.stopping = true;
    job.child.stdin.end();
    const kill = setTimeout(() => stopProcess(job.child), LIVE_STOP_GRACE_MS);
    return job.ended.finally(() => clearTimeout(kill));
  }

  // How a live capture is doing: when its picture started (null while it waits for one) and how far behind it is.
  function liveStats(id) {
    try {
      const { liveStart, recent } = JSON.parse(readFileSync(sessions.file(id, 'live-stats.json'), 'utf8'));
      return { since: liveStart ?? null, behind: recent ?? null };
    } catch { return { since: null, behind: null }; } // not written yet
  }

  return {
    // What the pages show of a job: its state, and for a video being read how far it is.
    view(id) {
      const job = jobs.get(id);
      if (!job || job.state === 'cancelled') return null;
      if (job.state === 'live') return { state: 'live', stopping: !!job.stopping, picture: sessions.readAs(id) != null, readAs: sessions.readAs(id), ...(job.feed ? { paused: job.feed.idle() > sharePausedMs } : {}), ...liveStats(id) };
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
      job.child.on('close', (code) => finish(code === 0 && sessions.hasLog(m.id) ? null : readerError(job.tail) ?? unexplained(job, `The reader stopped with code ${code}.`)));
    },

    // Reads a live capture into session `m` with the live driver the command line uses (live.mjs), until it is
    // stopped or its source ends. Returns at once; the turn log grows while it runs.
    // `key`: the page feeds it the pictures of a window (feed, below), and the reader opens their stream with this key.
    capture(m, args, profile, { key = null } = {}) {
      const run = (as) => {
        const child = spawn(process.execPath, [join(root, 'live.mjs'), ...args, '--matches', '0', '--quiet', '--stop-on-stdin-end', ...(as ? ['--profile', as] : [])], { stdio: ['pipe', 'ignore', 'pipe'], detached: process.platform !== 'win32' });
        child.stdin.on('error', () => {}); // it ended by itself just as it was asked to
        return child;
      };
      const job = start(m.id, 'live', run(profile));
      job.profile = profile;
      if (key) {
        job.feed = createFeed({ key });
        job.gone = setInterval(() => {
          if (job.feed.idle() <= shareGoneMs || job.stopping) return;
          job.reason = `no picture came from the shared window for ${Math.ceil(shareGoneMs / 60_000)} minutes`;
          endLive(job);
        }, Math.min(5000, shareGoneMs / 2));
      }
      job.ended = new Promise((res) => {
        const finish = (error) => {
          clearInterval(job.gone); job.feed?.close();
          job.switched?.(false);
          if (jobs.get(m.id) === job) { jobs.delete(m.id); if (error) sessions.setError(sessions.exists(m.id) ? sessions.meta(m.id) : m, error); }
          res();
        };
        const watch = (child) => {
          child.on('error', (e) => finish(e.message));
          child.on('close', (code) => {
            // Asked to read as another screen (readAs, below): the same capture goes on with a new reader. What
            // the old one wrote was read at the wrong places (ui/server.mjs says when that is asked for). It is set
            // aside in the capture's folder, not removed: `before-<screen>/`.
            if (job.next && !job.stopping && !job.reason && jobs.get(m.id) === job) {
              const was = job.profile ?? 'first';
              job.profile = job.next.profile; job.feed.only(job.next.aspect); job.next = null;
              let aside = sessions.file(m.id, `before-${was}`);
              for (let n = 2; existsSync(aside); n++) aside = sessions.file(m.id, `before-${was}-${n}`);
              mkdirSync(aside, { recursive: true });
              sessions.keepTeamsRead(m.id); // a team is a team, whatever screen it was read as
              for (const f of ['ocr.jsonl', 'turn-log.jsonl', 'turn-log.sentences.txt', 'live-stats.json', 'picture.mp4', 'picture.samples']) { try { renameSync(sessions.file(m.id, f), join(aside, f)); } catch { /* not written yet */ } }
              sessions.setProfile(m.id, job.profile);
              job.child = run(job.profile); job.tail = '';
              job.child.stderr.on('data', (d) => { job.tail = (job.tail + d).slice(-STDERR_TAIL); });
              watch(job.child);
              job.switched?.(true); job.switched = null;
              return;
            }
            if (job.reason) finish(job.reason);
            else if (job.stopping) finish(sessions.hasLog(m.id) ? null : sessions.readAs(m.id) ? 'Stopped before any battle text was read.' : 'Stopped before the capture showed a picture.');
            else finish(code === 0 && sessions.hasLog(m.id) ? null : readerError(job.tail) ?? unexplained(job, `The live reader stopped with code ${code}.`));
          });
        };
        watch(job.child);
      });
    },
    // Reads a running capture of a shared window as another screen (`profile`, of shape `aspect`) from here on: its
    // reader ends and a new one takes the pictures the page sends in that shape. False when no such capture runs, or
    // it ended meanwhile.
    readAs(id, profile, aspect) {
      const job = jobs.get(id);
      if (job?.state !== 'live' || !job.feed || job.stopping) return false;
      if (job.profile === profile && !job.next) return true;
      const again = job.next != null; // a change is under way: it ends as this one
      job.next = { profile, aspect };
      if (again) return new Promise((res) => { const was = job.switched; job.switched = (ok) => { was?.(ok); res(ok); }; });
      job.child.stdin.end();
      const kill = setTimeout(() => stopProcess(job.child), LIVE_STOP_GRACE_MS);
      return new Promise((res) => { job.switched = (ok) => { clearTimeout(kill); res(ok); }; });
    },
    // The feed of a running capture of a shared window, or null.
    feed: (id) => { const job = jobs.get(id); return job?.state === 'live' && !job.stopping ? job.feed ?? null : null; },
    capturing: () => [...jobs.values()].some((j) => j.state === 'live'),
    // Stops a live capture and keeps what it read. False when none is running on this session.
    async endCapture(id) {
      const job = jobs.get(id);
      if (job?.state !== 'live') return false;
      await endLive(job);
      return true;
    },

    // Downloads the part `from`..`to` (seconds, or null) of a YouTube video into session `m` with yt-dlp, then reads it
    // as `profile` and removes the download. Returns at once; `named(title)` is called with the video's title.
    download(m, { url, from, to }, profile, named) {
      const dir = sessions.dir(m.id);
      const [cmd, ...pre] = ytDlp;
      writeFileSync(join(dir, PID_FILE), String(process.pid));
      const child = spawn(cmd, [...pre, ...ytDlpArgs({ url, from, to, dir })], { stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
      const job = start(m.id, 'downloading', child);
      let out = '', active = Date.now(), had = 0;
      child.stdout.setEncoding('utf8'); // a character split between two chunks stays whole
      child.stdout.on('data', (d) => {
        active = Date.now();
        out = (out + d).slice(-STDOUT_LINE); // a line is short; endless output without a line break is dropped
        const lines = out.split('\n'); out = lines.pop();
        for (const line of lines) {
          const pct = ytDlpProgress(line), title = ytDlpTitle(line);
          if (pct != null) job.percent = pct;
          else if (title) named(title);
        }
      });
      child.stderr.on('data', () => { active = Date.now(); });
      // A download is held to the limit for a dropped video, and stopped when nothing has moved for a while (a hung
      // network): yt-dlp has neither limit for a part cut out by ffmpeg.
      const watch = setInterval(() => {
        const now = size(clips(dir));
        if (now !== had) { had = now; active = Date.now(); }
        if (now > maxUploadBytes) job.reason = `This part of the video is larger than the limit for a dropped video (${gb(maxUploadBytes)}). Choose a shorter From–To.`;
        else if (Date.now() - active > downloadStallMs) job.reason = `The download stopped making progress for ${Math.round(downloadStallMs / 1000)} s, so it was stopped. Try again.`;
        if (job.reason) { clearInterval(watch); stopProcess(child); }
      }, Math.min(1000, downloadStallMs / 2));
      child.on('close', () => clearInterval(watch));
      // Ends the download once: on success the reading takes over the session, else the reason is kept.
      let ended = false;
      const fail = (error) => {
        if (ended) return; ended = true;
        removeClips(dir);
        if (jobs.get(m.id) !== job) return;
        jobs.delete(m.id);
        if (job.state !== 'cancelled') sessions.setError(sessions.meta(m.id), error);
      };
      child.on('error', (e) => { clearInterval(watch); fail(e.code === 'ENOENT' ? NOT_INSTALLED : `yt-dlp could not start: ${e.message}`); });
      child.on('close', (code) => {
        if (ended) return;
        const clip = clips(dir).find((f) => /\.(mp4|webm|mkv|mov)$/i.test(f));
        if (job.reason) return fail(job.reason);
        if (code === 0 && !clip && job.state !== 'cancelled') return fail('yt-dlp downloaded nothing. A live stream can be read once it has ended.');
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
