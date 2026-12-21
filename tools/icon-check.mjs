#!/usr/bin/env node
// What the icon matcher (reader/icons.mjs) reads from still frames: every icon place of a layout, per picture.
//   node tools/icon-check.mjs <frame.png> [more.png …] [--layout player-16x9] [--all]
// Frames are PNG screenshots or ffmpeg frame grabs. Without --all, the team select places are shown only for a
// picture where most of them match, and the plates only where the team select does not. Needs the sprites:
//   node reader/icons.mjs fetch
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { decodePNG, LAYOUTS, loadLibrary, matchIcon, slotBoxes } from '../reader/icons.mjs';
import { loadLexicon } from '../lexicon.mjs';

const args = process.argv.slice(2);
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const files = args.filter((a, i) => a.endsWith('.png') && args[i - 1] !== '--layout');
const layout = LAYOUTS[opt('--layout', 'player-16x9')];
if (!files.length || !layout) { console.error(`usage: node tools/icon-check.mjs <frame.png> … [--layout ${Object.keys(LAYOUTS).join('|')}] [--all]`); process.exit(1); }
const library = loadLibrary({ names: loadLexicon().allPokemon.map((p) => p.name) });

let sure = 0, total = 0;
for (const file of files) {
  const png = decodePNG(readFileSync(file));
  const data = new Uint8Array(png.width * png.height * 3);
  for (let i = 0; i < png.width * png.height; i++) data.set(png.data.subarray(i * 4, i * 4 + 3), i * 3);
  const frame = { width: png.width, height: png.height, data };
  const t0 = Date.now();
  const read = Object.entries(slotBoxes(layout, png.width, png.height)).map(([slot, box]) => ({ slot, ...matchIcon(library, frame, box) }));
  const preview = read.filter((r) => r.slot.startsWith('preview'));
  const isPreview = preview.filter((r) => r.confident).length >= 8;
  console.log(`${basename(file)} (${png.width}×${png.height}, ${isPreview ? 'team select' : 'battle'}, ${Date.now() - t0} ms)`);
  for (const r of read) {
    if (!args.includes('--all') && r.slot.startsWith('preview') !== isPreview) continue;
    total++; sure += r.confident;
    console.log(`  ${r.slot.padEnd(14)} ${r.confident ? `${[r.species, ...r.alike].join(' or ')}${r.shiny ? ' (shiny)' : r.shiny == null ? ' (shiny or not)' : ''}` : `? (closest ${r.species})`}  score ${r.score}, ahead by ${r.margin}`);
  }
}
console.log(`${sure} of ${total} places read with confidence`);
