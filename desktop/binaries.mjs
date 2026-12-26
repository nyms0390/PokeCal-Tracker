// The programs the desktop app carries: which build of each, from where, and its SHA-256. Nothing is taken without
// its checksum matching. `node desktop/binaries.mjs <platform>-<arch> <dir>` fetches them into <dir>/bin and their
// licence texts into <dir>/licenses.
//
// ffmpeg and ffprobe: the static builds the ffmpeg-static project republishes (release b6.1.1). They are GPL builds:
// the licence texts go into the app, and docs/desktop.md says what that asks of whoever hands the app out.
// yt-dlp: the project's own one-file programs (release 2026.12.12, The Unlicense).
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FF = 'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1';
const YT = 'https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.12';

export const TARGETS = {
  'darwin-arm64': {
    bin: {
      ffmpeg: { url: `${FF}/ffmpeg-darwin-arm64`, sha256: 'a90e3db6a3fd35f6074b013f948b1aa45b31c6375489d39e572bea3f18336584' },
      ffprobe: { url: `${FF}/ffprobe-darwin-arm64`, sha256: 'bb2db6f5d8cef919da12fbf592119a987202a8c060a886f3cab091f9cab90b64' },
      'yt-dlp': { url: `${YT}/yt-dlp_macos`, sha256: '1f5896e8d8f6a29c97ce1b9831923284cbe852d086a52b9d7286065e5bbed619' },
    },
    licenses: {
      'ffmpeg-LICENSE.md': { url: `${FF}/darwin-arm64.LICENSE`, sha256: 'cb48bf09a11f5fb576cddb0431c8f5ed0a60157a9ec942adffc13907cbe083f2' },
      'ffmpeg-README.txt': { url: `${FF}/darwin-arm64.README`, sha256: '05ba4b92c96605434b1aaae3eedf5a2c280c9607bf78ffca9a5b536d9af2dc6a' },
    },
  },
  'win32-x64': {
    bin: {
      'ffmpeg.exe': { url: `${FF}/ffmpeg-win32-x64`, sha256: '04e1307997530f9cf2fe35cba2ca7e8875ca91da02f89d6c7243df819c94ad00' },
      'ffprobe.exe': { url: `${FF}/ffprobe-win32-x64`, sha256: '3a7e2dc003dc2cd1472827e4c7c4f056ae1ae0ae7c5bbc580c99b49827351ba4' },
      'yt-dlp.exe': { url: `${YT}/yt-dlp.exe`, sha256: '4ecf269cf8d492df9a1e5c8b52658a2b531bb18cb7739045229707fa3d8c76b6' },
    },
    licenses: {
      'ffmpeg-LICENSE.txt': { url: `${FF}/win32-x64.LICENSE`, sha256: '8ceb4b9ee5adedde47b31e975c1d90c73ad27b6b165a1dcd80c7c545eb65b903' },
      'ffmpeg-README.txt': { url: `${FF}/win32-x64.README`, sha256: 'a636a7183c58006351acbaf35303c0ed85c6e1320fd4e80de453ba6157de6311' },
    },
  },
  // Not handed out: what the app is tried with where it is developed.
  'linux-x64': {
    bin: {
      ffmpeg: { url: `${FF}/ffmpeg-linux-x64`, sha256: 'e7e7fb30477f717e6f55f9180a70386c62677ef8a4d4d1a5d948f4098aa3eb99' },
      ffprobe: { url: `${FF}/ffprobe-linux-x64`, sha256: '4f231a1960d83e403d08f7971e271707bec278a9ae18e21b8b5b03186668450d' },
      'yt-dlp': { url: `${YT}/yt-dlp_linux`, sha256: '57fb976d662123be366065e364f0f4a8924007c2988c7b1ca3b309201333cc7a' },
    },
    licenses: {
      'ffmpeg-LICENSE.txt': { url: `${FF}/linux-x64.LICENSE`, sha256: '8ceb4b9ee5adedde47b31e975c1d90c73ad27b6b165a1dcd80c7c545eb65b903' },
      'ffmpeg-README.txt': { url: `${FF}/linux-x64.README`, sha256: '72f4b1b06d419d22ace6e7cc75f06826f90737345aa0b1736158929f4aacc537' },
    },
  },
};

const sha = (buf) => createHash('sha256').update(buf).digest('hex');

async function get({ url, sha256 }, path, log) {
  if (existsSync(path) && sha(readFileSync(path)) === sha256) return;
  log(`downloading ${url}`);
  const r = await fetch(url, { redirect: 'follow' });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  const buf = Buffer.from(await r.arrayBuffer()), got = sha(buf);
  if (got !== sha256) throw new Error(`${url}: checksum ${got} is not ${sha256}`);
  writeFileSync(`${path}.part`, buf);
  renameSync(`${path}.part`, path);
}

// Fetches a target's programs into <dir>/bin (runnable) and their licence texts into <dir>/licenses.
export async function fetchBinaries(target, dir, { log = (s) => process.stderr.write(`${s}\n`) } = {}) {
  const t = TARGETS[target];
  if (!t) throw new Error(`no programs are listed for ${target} (have ${Object.keys(TARGETS).join(', ')})`);
  for (const [folder, files] of Object.entries(t)) {
    mkdirSync(join(dir, folder), { recursive: true });
    for (const [name, spec] of Object.entries(files)) {
      await get(spec, join(dir, folder, name), log);
      if (folder === 'bin') chmodSync(join(dir, folder, name), 0o755);
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [target, dir] = process.argv.slice(2);
  if (!target || !dir) { console.error('usage: node desktop/binaries.mjs <platform>-<arch> <dir>'); process.exit(1); }
  await fetchBinaries(target, dir);
}
