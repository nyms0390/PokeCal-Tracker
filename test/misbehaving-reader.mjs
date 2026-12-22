// Stands in for a reader that goes wrong (test/live-capture.test.js):
//   --how no-picture   cannot open its source and says why
//   --how killed       writes part of a saved match, then dies without a word, as when the system runs out of memory
//   --how silent       has a picture but reads no text until it is stopped
import { readFileSync } from 'node:fs';

const how = process.argv[process.argv.indexOf('--how') + 1];
const rows = readFileSync(new URL('../fixtures/live-1/ocr.jsonl', import.meta.url), 'utf8').trim().split('\n');
if (how === 'no-picture') {
  console.error('live: no picture after 30 s (is the game showing in the capture?)');
  process.exit(1);
}
process.stdout.write(`${rows.slice(0, how === 'killed' ? 400 : 1).join('\n')}\n`, () => {
  if (how === 'killed') setTimeout(() => process.kill(process.pid, 'SIGKILL'), 200);
  else setInterval(() => {}, 1000);
});
