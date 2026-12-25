// Stands in for a reader that goes wrong (test/live-capture.test.js):
//   --how no-picture   cannot open its source and says why
//   --how killed       writes part of a saved match, then dies without a word, as when the system runs out of memory
//   --how idle         reads a few samples of a picture that shows no battle, then nothing new until it is stopped
//   --how silent       has a picture but reads no text until it is stopped; it notes the screen it was started as
//                      (--profile) in started-as.txt beside its --content-png, one line a start
import { readFileSync, appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const how = process.argv[process.argv.indexOf('--how') + 1];
const rows = readFileSync(new URL('../fixtures/live-1/ocr.jsonl', import.meta.url), 'utf8').trim().split('\n');
const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null);
if (how === 'silent' && arg('--profile') && arg('--content-png')) appendFileSync(join(dirname(arg('--content-png')), 'started-as.txt'), `${arg('--profile')}\n`);
if (how === 'no-picture') {
  console.error('live: no picture after 30 s (is the game showing in the capture?)');
  process.exit(1);
}
process.stdout.write(`${rows.slice(0, how === 'killed' ? 400 : 1).join('\n')}\n`, () => {
  if (how === 'idle') { for (let i = 1; i <= 5; i++) console.log(JSON.stringify({ choose: false, frame: `s${i}`, i, t: i / 10, regions: {} })); setInterval(() => {}, 1000); } else if (how === 'killed') setTimeout(() => process.kill(process.pid, 'SIGKILL'), 200);
  else setInterval(() => {}, 1000);
});
