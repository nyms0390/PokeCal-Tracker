#!/usr/bin/env node
// What the own team sheet reader (reader/team-screen.mjs + own-team.mjs) makes of still frames of the game's team
// menu: which tab each picture shows, then the paste from all of them together (a 能力 and a 狀態 picture give the
// full sets with stat points), with every field it was unsure of.
//   node tools/team-screen-check.mjs <frame.png> [more.png …] [--profile ipad-zh] [--raw]
// Frames are PNG screenshots or ffmpeg frame grabs of the game (any size; the boxes scale): the iPad's or the Switch's
// player view by their shape, or the profile named.
// --raw also prints the text as read. Needs the OCR model (downloaded on first use). The cards' pictures are matched
// too when the Pokémon icons are there (npm run icons).
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { allProfiles } from '../reader/gates.mjs';
import { decodePNG, iconsDir, loadLibrary } from '../reader/icons.mjs';
import { modelFiles } from '../reader/models.mjs';
import { loadRecognizer } from '../reader/rec.mjs';
import { readTeamTab, teamArea, teamTab } from '../reader/team-screen.mjs';
import { loadLexicon } from '../lexicon.mjs';
import { teamPaste, teamsFromReads } from '../own-team.mjs';

const args = process.argv.slice(2);
const files = args.filter((a) => a.endsWith('.png'));
const named = args.includes('--profile') ? args[args.indexOf('--profile') + 1] : null;
const screens = allProfiles(fileURLToPath(new URL('../profiles', import.meta.url))).filter((p) => p.teamScreen && (!named || p.name === named));
if (!screens.length) { console.error(`no screen named ${named} with a team menu`); process.exit(1); }
if (!files.length) { console.error('usage: node tools/team-screen-check.mjs <frame.png> … [--profile <name>] [--raw]'); process.exit(1); }
const lex = loadLexicon();
const rec = await loadRecognizer({ ...(await modelFiles()), threads: 2 });
let library = null;
try { library = loadLibrary({ names: lex.allPokemon.map((p) => p.name) }); } catch { console.log(`no Pokémon icons in ${iconsDir()}: the cards' pictures are not matched`); }

const reads = [];
for (const file of files) {
  const png = decodePNG(readFileSync(file));
  const data = new Uint8Array(png.width * png.height * 3);
  for (let i = 0; i < png.width * png.height; i++) data.set(png.data.subarray(i * 4, i * 4 + 3), i * 3);
  const frame = { width: png.width, height: png.height, data };
  const off = (p) => Math.abs(p.aspect - png.width / png.height);
  const P = screens.reduce((a, b) => (off(b) < off(a) ? b : a)), menu = teamArea(P, frame);
  const tab = teamTab(menu);
  if (!tab) { console.log(`${basename(file)}: no team sheet tab`); continue; }
  const t0 = Date.now();
  const read = await readTeamTab(rec, menu, tab, { library });
  console.log(`${basename(file)}: ${P.name}, ${tab} tab, read in ${Date.now() - t0} ms`);
  if (args.includes('--raw')) for (const m of read.mons) console.log(`  raw: ${JSON.stringify(m)}`);
  reads.push({ ...read, t: 0 });
}
// The pictures are taken as one sitting: the 能力 and 狀態 reads pair up.
const teams = teamsFromReads(lex, reads);
if (!teams.length) { console.log('\nno 能力 tab among the pictures: no team'); process.exit(0); }
for (const team of teams) {
  console.log(`\n${teamPaste(team)}\n`);
  for (const s of team.sets) if (s.unsure.length) console.log(`  unsure for ${s.species ?? '?'}: ${s.unsure.join(', ')}`);
}
