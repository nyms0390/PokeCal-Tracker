#!/usr/bin/env node
// What the own team sheet reader (reader/team-screen.mjs + own-team.mjs) makes of still frames of the game's team
// menu: which tab each picture shows, then the paste from all of them together (a 能力 and a 狀態 picture give the
// full sets with stat points), with every field it was unsure of.
//   node tools/team-screen-check.mjs <frame.png> [more.png …] [--raw]
// Frames are PNG screenshots or ffmpeg frame grabs of the Switch player view (any size; the boxes scale).
// --raw also prints the text as read. Needs the OCR model (downloaded on first use).
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { decodePNG } from '../reader/icons.mjs';
import { modelFiles } from '../reader/models.mjs';
import { loadRecognizer } from '../reader/rec.mjs';
import { readTeamTab, teamTab } from '../reader/team-screen.mjs';
import { loadLexicon } from '../lexicon.mjs';
import { teamPaste, teamsFromReads } from '../own-team.mjs';

const args = process.argv.slice(2);
const files = args.filter((a) => a.endsWith('.png'));
if (!files.length) { console.error('usage: node tools/team-screen-check.mjs <frame.png> … [--raw]'); process.exit(1); }
const lex = loadLexicon();
const rec = await loadRecognizer({ ...(await modelFiles()), threads: 2 });

const reads = [];
for (const file of files) {
  const png = decodePNG(readFileSync(file));
  const data = new Uint8Array(png.width * png.height * 3);
  for (let i = 0; i < png.width * png.height; i++) data.set(png.data.subarray(i * 4, i * 4 + 3), i * 3);
  const frame = { width: png.width, height: png.height, data };
  const tab = teamTab(frame);
  if (!tab) { console.log(`${basename(file)}: no team sheet tab`); continue; }
  const t0 = Date.now();
  const read = await readTeamTab(rec, frame, tab);
  console.log(`${basename(file)}: ${tab} tab, read in ${Date.now() - t0} ms`);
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
