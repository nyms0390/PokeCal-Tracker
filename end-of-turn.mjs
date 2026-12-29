#!/usr/bin/env node
// The checker of a turn log: plays it through the game loop (battle-loop.mjs) and lists what the end of each turn
// did to HP against what the loop's table expects. A change with no text read and the size of a table row is a text
// the game showed and the tracker missed.
//
// Usage: node end-of-turn.mjs <turn-log.jsonl> [--team <paste file>]
import { readFileSync } from 'node:fs';
import { endOfTurnReport, formatEndOfTurn } from './battle-loop.mjs';
import { battleOf, loadContext } from './review.mjs';

const args = process.argv.slice(2);
const team = args.indexOf('--team');
const teamPaste = team >= 0 ? readFileSync(args[team + 1], 'utf8') : '';
const logPath = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--team');
if (!logPath) {
  console.error('Usage: node end-of-turn.mjs <turn-log.jsonl> [--team <paste file>]');
  process.exit(2);
}
const events = readFileSync(logPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.type);
process.stdout.write(formatEndOfTurn(endOfTurnReport(battleOf(loadContext(), events, { teamPaste }).play())));
