// Frame sources through ffmpeg: a video file, a capture device (OBS Virtual Camera, a capture card) or the screen.
// ffmpeg samples at `fps` on a k / fps grid, scales to the requested size and writes packed RGB on a pipe.
//
//   for await (const { data, width, height, t } of frames({ input, fps, width, height })) …
//   input: { file } | { device, format? } | { screen: true }; format defaults to the platform's (dshow / avfoundation / v4l2).
import { spawn, spawnSync } from 'node:child_process';

export const FFMPEG = process.env.FFMPEG ?? 'ffmpeg';
export const FFPROBE = process.env.FFPROBE ?? 'ffprobe';

export function probe(file) {
  const r = spawnSync(FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', file], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffprobe failed on ${file}: ${r.stderr || r.error?.message}`);
  const j = JSON.parse(r.stdout);
  return { width: j.streams[0].width, height: j.streams[0].height, duration: +j.format?.duration || null };
}

const deviceFormat = () => ({ win32: 'dshow', darwin: 'avfoundation', linux: 'v4l2' }[process.platform]);

// ffmpeg input arguments for a source.
export function inputArgs(input) {
  if (input.file) return [...(input.from ? ['-ss', String(input.from)] : []), '-i', input.file];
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

// Yields frames { data, width, height, t } where t is the sample-grid time (k / fps, plus input.from).
// crop: [x, y, w, h] in source pixels, applied before scaling (the game picture inside a capture).
export async function* frames({ input, fps = 4, width, height, crop, realtime = false, onProcess }) {
  const vf = [`fps=${fps}`];
  if (crop) vf.push(`crop=${crop[2]}:${crop[3]}:${crop[0]}:${crop[1]}`);
  if (width && height) vf.push(`scale=${width}:${height}:flags=bicubic`);
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', ...(realtime ? ['-fflags', 'nobuffer'] : []),
    ...inputArgs(input), '-an', '-vf', vf.join(','), '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'];
  const ff = spawn(FFMPEG, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  onProcess?.(ff);
  let err = '';
  ff.stderr.on('data', (d) => { err += d; });
  const exited = new Promise((res) => ff.on('close', (code) => res(code)));
  if (!width || !height) throw new Error('frames(): width and height are required');
  const size = width * height * 3;
  let buf = Buffer.alloc(0), k = 0;
  const t0 = input.from ?? 0;
  try {
    for await (const chunk of ff.stdout) {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      while (buf.length >= size) {
        const data = buf.subarray(0, size);
        buf = buf.subarray(size);
        yield { data, width, height, t: +(t0 + k / fps).toFixed(2), i: k };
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
