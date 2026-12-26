// What the desktop app carries with it, and how the tracker's own server is told to use it. No Electron in here, so
// `npm test` can run it. A packaged app has a resources folder with:
//   bin/       ffmpeg, ffprobe, yt-dlp (desktop/binaries.mjs says which builds)
//   models/    the OCR model and its dictionary (reader/models.mjs reads POKECAL_MODELS)
//   icons/     the Pokémon icons (reader/icons.mjs reads POKECAL_ICONS)
// Run from the repository (`npm start` in desktop/) there is no such folder: the tracker then finds ffmpeg and yt-dlp
// on the PATH and downloads the model and icons into the user cache, as `npm start` in the repository does.
import { existsSync } from 'node:fs';
import { join } from 'node:path';

// The port the app's pages are served on. It stays the same from one start to the next because what the pages remember
// (language, the last battle, the box of a shared window) is kept by address. Taken already: any free port, for that run.
export const PORT = 41730;

const exe = (name, platform) => (platform === 'win32' ? `${name}.exe` : name);

// The folders of `resources` that are there: { bin?, models?, icons? }.
export function carried(resources) {
  const out = {};
  for (const name of ['bin', 'models', 'icons']) if (resources && existsSync(join(resources, name))) out[name] = join(resources, name);
  return out;
}

// The environment of the server process and of everything it starts (the readers, ffmpeg, yt-dlp).
// ELECTRON_RUN_AS_NODE makes the app's own program run a script as Node does: the server starts its readers with
// process.execPath, which is the app, and they inherit this. The app's windows never get it.
export function serverEnv(env, { resources, platform = process.platform } = {}) {
  const has = carried(resources), out = { ...env, ELECTRON_RUN_AS_NODE: '1' };
  if (has.bin) {
    // Windows names it Path; an environment given to a child must not hold both spellings.
    const key = Object.keys(out).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
    out[key] = [has.bin, out[key]].filter(Boolean).join(platform === 'win32' ? ';' : ':');
    out.POKECAL_BIN = has.bin;
  }
  if (has.models) out.POKECAL_MODELS = has.models;
  if (has.icons) out.POKECAL_ICONS = has.icons;
  return out;
}

// How the server runs yt-dlp, as createApp's `ytDlp`: [program, ...first arguments], or undefined for yt-dlp on the PATH.
// YouTube needs a JavaScript runtime beside yt-dlp. The app is one (`node`: the program that runs this, as Node), so
// people need not install Deno or Node; yt-dlp is told to use only that.
export function ytDlpCommand({ bin, node, platform = process.platform }) {
  if (!bin) return undefined;
  return [join(bin, exe('yt-dlp', platform)), '--ffmpeg-location', bin, '--no-js-runtimes', '--js-runtimes', `node:${node}`];
}
