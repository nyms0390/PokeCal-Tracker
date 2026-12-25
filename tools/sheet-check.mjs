#!/usr/bin/env node
// What the team sheet reader (reader/sheet.mjs + team-sheet.mjs) makes of still frames: for each picture, whether
// it shows a complete open team sheet and on which side, then the paste, with every field it was unsure of.
//   node tools/sheet-check.mjs <frame.png> [more.png …] [--raw]
// Frames are PNG screenshots or ffmpeg frame grabs of a broadcast (any size; the boxes scale to the frame).
// --raw also prints the text as read, before the catalog. Needs the OCR model (downloaded on first use).
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { decodePNG } from '../reader/icons.mjs';
import { modelFiles } from '../reader/models.mjs';
import { loadRecognizer } from '../reader/rec.mjs';
import { readSheet, sheetAt } from '../reader/sheet.mjs';
import { loadLexicon } from '../lexicon.mjs';
import { sheetPaste, sheetsFromReads } from '../team-sheet.mjs';

const args = process.argv.slice(2);
const files = args.filter((a) => a.endsWith('.png'));
if (!files.length) { console.error('usage: node tools/sheet-check.mjs <frame.png> … [--raw]'); process.exit(1); }
const lex = loadLexicon();
const rec = await loadRecognizer({ ...(await modelFiles()), threads: 2, widen: 1.5 });

let sheets = 0, fields = 0, unsure = 0;
for (const file of files) {
  const png = decodePNG(readFileSync(file));
  const data = new Uint8Array(png.width * png.height * 3);
  for (let i = 0; i < png.width * png.height; i++) data.set(png.data.subarray(i * 4, i * 4 + 3), i * 3);
  const frame = { width: png.width, height: png.height, data };
  const shown = sheetAt(frame), side = shown?.side;
  if (!side) { console.log(`${basename(file)}: no team sheet\n`); continue; }
  const t0 = Date.now();
  const read = await readSheet(rec, shown.area, side);
  const [sheet] = sheetsFromReads(lex, [read]);
  sheets++;
  console.log(`${basename(file)}: ${side} panel, player "${sheet.player}", read in ${Date.now() - t0} ms`);
  if (args.includes('--raw')) for (const m of read.mons) console.log(`  raw: ${[m.species, m.ability, m.nature, ...m.moves, m.item].join(' | ')}`);
  console.log(sheetPaste(sheet));
  for (const s of sheet.sets) {
    fields += 8; unsure += s.unsure.length;
    if (s.unsure.length) console.log(`  unsure for ${s.species}: ${s.unsure.join(', ')}`);
  }
  console.log('');
}
console.log(`${sheets} sheet(s) of ${files.length} picture(s); ${fields - unsure} of ${fields} fields sure`);
await rec.release();
