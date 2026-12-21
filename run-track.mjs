#!/usr/bin/env node
// One command, any OS: video -> track.mjs (ffmpeg + gates + open OCR) -> parse.mjs -> compare.mjs.
//   node run-track.mjs <video> [outdir] [--truth truth/x.json ...] [--team team.txt] [track.mjs options, e.g. --profile broadcast-en --fps 4]
// --team is your team as a Showdown paste: a header "Nickname (Species) @ Item" tells the parser whose nickname it is.
// Default outdir ./out-track. Writes ocr.jsonl, turn-log.jsonl, turn-log.sentences.txt, track-stats.json, compare.md.
// Without --truth an ipad-zh run is scored against the built-in ladder-1 truth and other profiles aren't scored.
import { spawn, spawnSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const argv = process.argv.slice(2);
const video = argv[0];
if (!video || video.startsWith('--')) { console.error('usage: node run-track.mjs <video> [outdir] [--truth f.json ...] [--team team.txt] [track options]'); process.exit(1); }
const out = argv[1] && !argv[1].startsWith('--') ? argv[1] : `${here}out-track`;
const rest = argv.slice(out === argv[1] ? 2 : 1);
const truths = [], trackArgs = [], parseArgs = [];
for (let i = 0; i < rest.length; i++) { if (rest[i] === '--truth') truths.push(rest[++i]); else if (rest[i] === '--team') parseArgs.push('--team', rest[++i]); else trackArgs.push(rest[i]); }
const teamAt = parseArgs.indexOf('--team');
if (teamAt >= 0 && !existsSync(parseArgs[teamAt + 1] ?? '')) { console.error(`--team needs a team paste file: ${parseArgs[teamAt + 1] ?? 'none given'}`); process.exit(1); }
mkdirSync(out, { recursive: true });

const t0 = Date.now();
const ocr = createWriteStream(`${out}/ocr.jsonl`);
const child = spawn(process.execPath, [`${here}track.mjs`, video, '--stats', `${out}/track-stats.json`, ...trackArgs], { stdio: ['ignore', 'pipe', 'inherit'] });
child.stdout.pipe(ocr);
const code = await new Promise((res) => child.on('close', res));
await new Promise((res) => ocr.end(res));
if (code) process.exit(code);
console.log(`decode + ocr: ${((Date.now() - t0) / 1000).toFixed(0)} s`);
const node = (...a) => spawnSync(process.execPath, a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
const p = node(`${here}parse.mjs`, `${out}/ocr.jsonl`, `${out}/turn-log.jsonl`, '--video', basename(video), ...parseArgs);
process.stdout.write(p.stdout);
const used = JSON.parse(readFileSync(`${out}/ocr.jsonl`, 'utf8').split('\n')[0]).profile;
let md = '';
if (truths.length) for (const t of truths) md += node(`${here}compare.mjs`, `${out}/turn-log.jsonl`, '--truth', t).stdout + '\n';
else if (used === 'ipad-zh') md = node(`${here}compare.mjs`, `${out}/turn-log.jsonl`).stdout;
else console.log(`profile ${used}: no --truth given, not scored`);
if (md) { writeFileSync(`${out}/compare.md`, md); process.stdout.write(md); }
