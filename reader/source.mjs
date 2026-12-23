// Frame sources through ffmpeg: a video file, a capture device (OBS Virtual Camera, a capture card) or the screen.
// ffmpeg samples at `fps` on a k / fps grid, scales to the requested size and writes packed RGB on a pipe.
//
//   for await (const { data, width, height, t } of frames({ input, fps, width, height })) …
//   input: { file } | { device, format? } | { screen: true } | { url }; format defaults to the platform's (dshow / avfoundation / v4l2).
import { readdirSync } from 'node:fs';
import { execFile, spawn, spawnSync } from 'node:child_process';

export const FFMPEG = process.env.FFMPEG ?? 'ffmpeg';
export const FFPROBE = process.env.FFPROBE ?? 'ffprobe';

// Pictures per second in the stream of a window shared from the browser (ui/frames.mjs), which carries no times.
export const FEED_FPS = 4;

export function probe(file) {
  const r = spawnSync(FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,color_space,color_range:format=duration', '-of', 'json', file], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffprobe failed on ${file}: ${r.stderr || r.error?.message}`);
  const j = JSON.parse(r.stdout);
  const st = j.streams[0];
  return { width: st.width, height: st.height, duration: +j.format?.duration || null, colorSpace: st.color_space ?? null, colorRange: st.color_range ?? null };
}

const deviceFormat = () => ({ win32: 'dshow', darwin: 'avfoundation', linux: 'v4l2' }[process.platform]);

// ffmpeg input arguments for a source. `probe`: for ffprobe, which has no -r.
export function inputArgs(input, { probe = false } = {}) {
  if (input.url) return ['-f', 'mpjpeg', ...(probe ? [] : ['-r', String(FEED_FPS)]), '-i', input.url];
  if (input.file) return [...(input.re ? ['-re'] : []), ...(input.from ? ['-ss', String(input.from)] : []), '-i', input.file];
  const fmt = input.format ?? deviceFormat();
  if (input.screen) {
    if (process.platform === 'win32') return ['-f', 'gdigrab', '-framerate', '30', '-i', 'desktop'];
    if (process.platform === 'darwin') return ['-f', 'avfoundation', '-capture_cursor', '0', '-framerate', '30', '-i', `Capture screen ${input.screen === true ? 0 : input.screen}`];
    return ['-f', 'x11grab', '-framerate', '30', '-i', process.env.DISPLAY ?? ':0'];
  }
  const name = fmt === 'dshow' ? `video=${input.device}` : fmt === 'avfoundation' ? `${input.device}:none` : input.device;
  return ['-f', fmt, ...(input.options ?? []), '-i', name];
}

// Lists capture devices (ffmpeg prints them on stderr).
export function listDevices() {
  const fmt = deviceFormat();
  if (fmt === 'v4l2') {
    const r = spawnSync('sh', ['-c', 'for d in /dev/video*; do echo "$d"; done'], { encoding: 'utf8' });
    return r.stdout.trim();
  }
  const args = fmt === 'dshow' ? ['-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'] : ['-f', 'avfoundation', '-list_devices', 'true', '-i', ''];
  const r = spawnSync(FFMPEG, ['-hide_banner', ...args], { encoding: 'utf8' });
  return (r.stderr ?? '').split('\n').filter((l) => /\]\s/.test(l)).map((l) => l.replace(/^\[[^\]]*\]\s*/, '')).join('\n');
}

// The frame rate to ask an avfoundation device for, from the modes ffmpeg prints when it refuses the default
// ("1920x1080@[1.000000 30.000030]fps"). It takes only a mode's highest rate, give or take 0.01, so that is what this
// picks from: 30 where offered, else the highest. null: another error.
export function offeredRate(stderr) {
  if (!/framerate .* is not supported/i.test(stderr)) return null;
  const rates = [...stderr.matchAll(/@\[\s*[\d.]+\s+([\d.]+)\s*\]\s*fps/g)].map((m) => +m[1]);
  if (!rates.length) return null;
  return rates.find((r) => Math.abs(r - 30) < 0.01) ?? Math.max(...rates);
}

// What ffmpeg's device listing names, as sources to capture: [{ device } | { screen }], video only.
export function parseDevices(stderr, format) {
  const out = [];
  let video = format !== 'avfoundation'; // avfoundation lists video and audio under headings
  for (const raw of stderr.split(/\r?\n/)) {
    const line = raw.replace(/^\[[^\]]*@[^\]]*\]\s*/, '');
    if (format === 'avfoundation') {
      if (/devices:\s*$/.test(line)) { video = /video devices:/i.test(line); continue; }
      const name = line.match(/^\[\d+\]\s+(.+?)\s*$/)?.[1];
      if (!video || !name) continue;
      const screen = name.match(/^Capture screen (\d+)$/)?.[1];
      out.push(screen ? { screen } : { device: name });
    } else {
      // dshow: "OBS Virtual Camera" (video), or (none) for some virtual cameras; older ffmpeg lists under headings.
      if (/^DirectShow (video|audio) devices/i.test(line)) { video = /video/i.test(line); continue; }
      const m = line.match(/^\s*"(.+)"\s*(?:\(([^)]*)\))?\s*$/);
      if (m && (m[2] ? !/^audio$/i.test(m[2]) : video)) out.push({ device: m[1] });
    }
  }
  return out;
}

// The sources a live run can capture on this machine: capture devices, then screens. Rejects when ffmpeg can't run.
export async function captureSources() {
  if (deviceFormat() === 'v4l2') {
    const devices = readdirSync('/dev').filter((f) => /^video\d+$/.test(f)).sort((a, b) => a.slice(5) - b.slice(5)).map((f) => ({ device: `/dev/${f}` }));
    return [...devices, ...(process.env.DISPLAY ? [{ screen: '0' }] : [])];
  }
  const fmt = deviceFormat();
  const args = fmt === 'dshow' ? ['-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'] : ['-f', 'avfoundation', '-list_devices', 'true', '-i', ''];
  // ffmpeg always ends this command with an error; only one that never started or hung is a failure.
  const stderr = await new Promise((res, rej) => execFile(FFMPEG, ['-hide_banner', ...args], { encoding: 'utf8', timeout: 15000 }, (e, _out, err) => (e && (typeof e.code === 'string' || e.killed) ? rej(e) : res(err ?? ''))));
  return [...parseDevices(stderr, fmt), ...(fmt === 'dshow' ? [{ screen: '0' }] : [])];
}

// Yields frames { data, width, height, t } where t is the sample-grid time (k / fps, plus input.from).
// crop: [x, y, w, h] in source pixels, applied before scaling (the game picture inside a capture).
// matrix: the YUV->RGB matrix. ffmpeg assumes BT.601 when a file doesn't say; AVFoundation (which the stroke
// thresholds were tuned on) uses BT.709 for HD, so untagged HD video is converted as BT.709.
export async function* frames({ input, fps = 4, width, height, crop, realtime = false, onProcess, matrix }) {
  const vf = fps ? [`fps=${fps}`] : [];
  if (crop) vf.push(`crop=${crop[2]}:${crop[3]}:${crop[0]}:${crop[1]}`);
  if (!matrix && input.file) {
    const p = probe(input.file);
    matrix = p.colorSpace && p.colorSpace !== 'unknown' ? (/^bt2020/.test(p.colorSpace) ? 'bt2020' : p.colorSpace === 'bt709' ? 'bt709' : /470bg|smpte170m|bt601/.test(p.colorSpace) ? 'bt601' : 'auto') : p.height >= 720 ? 'bt709' : 'bt601';
  }
  vf.push(`scale=${width}:${height}:flags=bicubic:in_color_matrix=${matrix ?? 'auto'}:in_range=auto`);
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', ...(realtime ? ['-fflags', 'nobuffer'] : []),
    ...inputArgs(input), '-an', '-vf', vf.join(','), '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'];
  if (!width || !height) throw new Error('frames(): width and height are required');
  const ff = spawn(FFMPEG, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  onProcess?.(ff);
  let err = '';
  ff.stderr.on('data', (d) => { err += d; });
  const exited = new Promise((res) => ff.on('close', (code) => res(code)));
  const size = width * height * 3;
  let buf = Buffer.alloc(0), k = 0;
  const t0 = input.from ?? 0;
  try {
    for await (const chunk of ff.stdout) {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      while (buf.length >= size) {
        const data = buf.subarray(0, size);
        buf = buf.subarray(size);
        yield { data, width, height, t: +(t0 + k / (fps || 1)).toFixed(2), i: k };
        k++;
      }
    }
  } finally {
    if (ff.exitCode === null) ff.kill('SIGTERM');
  }
  const code = await exited;
  if (code && !ff.killed) throw new Error(`ffmpeg exited with ${code}: ${err.trim().split('\n').slice(-3).join(' | ')}`);
}

// One frame at native size (for finding the game picture inside a capture before sampling).
export async function grab(input, { width, height, skip = 0 } = {}) {
  let n = 0;
  for await (const f of frames({ input, fps: 2, width, height })) if (n++ >= skip) return f;
  return null;
}
