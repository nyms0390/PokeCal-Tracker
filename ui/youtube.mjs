// A YouTube video as an import source: the app downloads only the part asked for with yt-dlp, reads it like a
// video file, then removes the download (ui/jobs.mjs). These are the pure parts: which links and times are taken,
// what yt-dlp is asked for, and its progress lines.
import { join } from 'node:path';

const ID = /^[\w-]{11}$/;
const HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be']);

// A YouTube video link -> 'https://www.youtube.com/watch?v=<id>', or null for anything else (other sites,
// playlists, text that is not a link). Only the id is kept, so nothing else from the text reaches yt-dlp.
export function youtubeUrl(text) {
  const raw = String(text ?? '').trim();
  let u;
  try { u = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`); } catch { return null; }
  if (!/^https?:$/.test(u.protocol) || !HOSTS.has(u.hostname)) return null;
  const id = u.hostname === 'youtu.be' ? u.pathname.slice(1)
    : u.pathname === '/watch' ? u.searchParams.get('v')
    : /^\/(live|shorts|embed)\/([\w-]+)$/.exec(u.pathname)?.[2];
  return id && ID.test(id) ? `https://www.youtube.com/watch?v=${id}` : null;
}

// '90', '1:30' or '1:02:03' -> seconds; '' -> null (the start, or the end); anything else -> NaN.
export function clockSeconds(text) {
  const s = String(text ?? '').trim();
  if (!s) return null;
  if (!/^\d+(:[0-5]?\d){0,2}$/.test(s)) return NaN;
  return s.split(':').reduce((t, part) => t * 60 + Number(part), 0);
}

// What yt-dlp is asked for: the picture only (the reader needs no sound), at most 1080p, the part from..to, into
// `dir` as clip.<ext>. It prints the title first and its progress one line at a time (ytDlpProgress): --print makes
// yt-dlp quiet, which hides progress unless --progress is given too. The user's own yt-dlp config is ignored, so
// a download archive or a remux there cannot leave the app without a clip. A live stream is skipped (it has no end
// to download to). The title is printed as JSON, so one holding line breaks stays one line.
export function ytDlpArgs({ url, from, to, dir }) {
  return [
    '--ignore-config', '--encoding', 'utf-8', '--no-playlist', '--match-filters', '!is_live', '--newline', '--no-simulate', '--progress',
    '-f', 'bv*[height<=1080][ext=mp4]/bv*[height<=1080]/b[height<=1080]',
    ...(from != null || to != null ? ['--download-sections', `*${from ?? 0}-${to ?? 'inf'}`] : []),
    '--print', 'before_dl:title=%(title)j',
    '--progress-template', 'download:download: %(progress._percent_str)s',
    '-o', join(dir, 'clip.%(ext)s'),
    url,
  ];
}

// 'download: 42.3%' -> 42.3; any other line -> null.
export function ytDlpProgress(line) {
  const m = /^download:\s*([\d.]+)%/.exec(String(line).trim());
  return m ? +m[1] : null;
}

// The title from yt-dlp's 'title=<JSON string>' line, as one line of text.
export function ytDlpTitle(line) {
  if (!line.startsWith('title=')) return null;
  let t = line.slice(6);
  try { t = JSON.parse(t); } catch { /* an older yt-dlp printing it plain */ }
  return String(t).replace(/\s+/g, ' ').trim() || null;
}
