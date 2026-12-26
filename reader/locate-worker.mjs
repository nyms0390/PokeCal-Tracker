// Finds the game in pictures the app sends (reader/locate.mjs), in a process of its own so that the app keeps
// answering while the recogniser works. Started by ui/locator.mjs; one picture at a time.
//   in:  { id, jpeg, also: [area], first }      out: { id, found: { area, profile } | null, guess: { area, ratio } | null }
//        or { id, error }. With `team` when the picture shows one (teamIn in locate.mjs). An area is { x, y, w, h } in fractions of the picture, as the page has it.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { allProfiles } from './gates.mjs';
import { locate, teamIn, jpegSize, areaToBox, boxToArea } from './locate.mjs';
import { FFMPEG } from './source.mjs';
import { loadRecognizer } from './rec.mjs';
import { modelFiles } from './models.mjs';
import { iconsComplete, loadLibrary } from './icons.mjs';
import { loadLexicon } from '../lexicon.mjs';

const profiles = allProfiles(fileURLToPath(new URL('../profiles', import.meta.url)));
let rec = null;
// The Pokémon icons, loaded the first time a team menu is read after the reader has downloaded them (track.mjs does on
// its first run with such a profile). Until they are there the menu is read as before, by its text, and each read
// looks again: the download can end while this process lives.
let icons = null, broken = false;
function library() {
  if (icons || broken) return icons;
  try {
    const names = loadLexicon().allPokemon.map((p) => p.name);
    if (iconsComplete(names)) icons = loadLibrary({ names });
  } catch (e) { broken = true; console.error(`locate: reading without Pokémon icons (${e.message})`); }
  return icons;
}

function decode(jpeg) {
  const size = jpegSize(jpeg);
  if (!size || !size.width || !size.height) return Promise.reject(new Error('not a JPEG picture'));
  return new Promise((res, rej) => {
    const ff = spawn(FFMPEG, ['-v', 'error', '-f', 'image2pipe', '-c:v', 'mjpeg', '-i', 'pipe:0', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { stdio: ['pipe', 'pipe', 'ignore'] });
    const chunks = [];
    ff.stdout.on('data', (c) => chunks.push(c));
    ff.on('error', (e) => rej(new Error(e.code === 'ENOENT' ? 'ffmpeg is not installed, or not on the PATH' : e.message)));
    ff.on('close', () => {
      const data = Buffer.concat(chunks);
      if (data.length !== size.width * size.height * 3) rej(new Error('the picture could not be decoded')); else res({ data, ...size });
    });
    ff.stdin.on('error', () => {});
    ff.stdin.end(jpeg);
  });
}

process.on('message', async ({ id, jpeg, also = [], first = null }) => {
  try {
    const frame = await decode(Buffer.from(jpeg));
    rec ??= await loadRecognizer({ ...(await modelFiles('ppocrv6-small', {})), threads: 2 });
    const { found, guess, lines } = await locate({ rec, profiles, frame, also: also.map((a) => areaToBox(a, frame)), first });
    // Where the game is does not hang on the team.
    const team = await teamIn(rec, profiles, frame, found, { library }).catch((e) => { console.error(`locate: the team was not read: ${e.message}`); return null; });
    process.send({ id, ...(team ? { team } : {}), found: found && { area: boxToArea(found.box, frame), profile: found.profile, ...(found.menu ? { menu: true } : {}), ...(found.sheet ? { sheet: true } : {}) }, guess: guess && { area: boxToArea(guess.box, frame), ratio: guess.ratio }, lines });
  } catch (e) { process.send({ id, error: e.message }); }
});
process.on('disconnect', () => process.exit(0));
