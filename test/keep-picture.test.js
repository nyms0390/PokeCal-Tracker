// The picture of a live run is kept beside its readings (reader/keep.mjs), so what a run read wrong can be looked at.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { keepPicture, PICTURE, prunePictures } from '../reader/keep.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'pokecal-keep-'));
const W = 64, H = 48, frame = (v) => Buffer.alloc(W * H * 3, v);
// A stand-in encoder: what it is sent, written as it came to the file named last.
const standIn = (dir, before = '') => { const p = join(dir, 'ffmpeg'); writeFileSync(p, `#!/bin/sh\nfor a; do out=$a; done\n${before}\nexec cat > "$out"\n`); chmodSync(p, 0o755); return p; };
const shell = { skip: process.platform === 'win32' && 'the stand-in ffmpeg is a shell script' };
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;

test('every sample is kept, in order, and the reader can use its buffer again', shell, async () => {
  const dir = tmp();
  try {
    const keep = keepPicture(join(dir, PICTURE), { width: W, height: H, fps: 4, ffmpeg: standIn(dir) });
    const buf = frame(1);
    for (const v of [1, 2, 3]) { buf.fill(v); keep.write(buf); }
    await keep.end();
    const got = readFileSync(join(dir, PICTURE));
    assert.deepEqual([0, 1, 2].map((k) => got[k * buf.length]), [1, 2, 3]);
    assert.equal(got.length, 3 * buf.length);
    assert.equal(keep.repeats, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('an encoder that falls behind costs pictures, not their numbering', shell, async () => {
  const dir = tmp();
  try {
    const keep = keepPicture(join(dir, PICTURE), { width: W, height: H, fps: 4, ffmpeg: standIn(dir, 'sleep 1') });
    const size = W * H * 3 * 40; // more than a pipe holds, so the writes wait for the encoder
    for (let k = 0; k < 12; k++) keep.write(Buffer.alloc(size, k + 1));
    await keep.end();
    const got = readFileSync(join(dir, PICTURE)), at = Array.from({ length: 12 }, (_, k) => got[k * size]);
    assert.equal(got.length, 12 * size); // frame k is still sample k
    assert.ok(keep.repeats > 0);
    assert.equal(at[0], 1);
    assert.ok(at.every((v, k) => v === k + 1 || v === at[k - 1]), `each frame is its own sample or the one before: ${at}`);
    assert.equal(at.filter((v, k) => k && v === at[k - 1]).length, keep.repeats);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('an encoder that ends with an error is said, also when the pipe took every picture', shell, async () => {
  const dir = tmp(), said = [];
  try {
    const p = join(dir, 'ffmpeg'); writeFileSync(p, '#!/bin/sh\ncat > /dev/null\necho "no room left" >&2\nexit 3\n'); chmodSync(p, 0o755);
    const keep = keepPicture(join(dir, PICTURE), { width: W, height: H, fps: 4, ffmpeg: p, log: (m) => said.push(m) });
    keep.write(frame(1));
    await keep.end();
    assert.equal(said.length, 1);
    assert.match(said[0], /no longer kept.*code 3.*no room left/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('an encoder that cannot start is said once and stops nothing', async () => {
  const dir = tmp(), said = [];
  try {
    const keep = keepPicture(join(dir, PICTURE), { width: W, height: H, fps: 4, ffmpeg: join(dir, 'no-such-ffmpeg'), log: (m) => said.push(m) });
    await new Promise((r) => setTimeout(r, 200));
    for (let k = 0; k < 3; k++) keep.write(frame(k));
    await keep.end();
    assert.equal(said.length, 1);
    assert.match(said[0], /no longer kept/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('only the newest runs of a folder keep their picture', () => {
  const dir = tmp();
  try {
    const run = (name, age, picture = true) => {
      mkdirSync(join(dir, name));
      writeFileSync(join(dir, name, 'ocr.jsonl'), '{}\n');
      if (picture) { writeFileSync(join(dir, name, PICTURE), 'x'); const at = new Date(Date.now() - age * 1000); utimesSync(join(dir, name, PICTURE), at, at); }
      return join(dir, name);
    };
    run('a', 400); run('b', 300); run('c', 200); run('d', 100); const now = run('e', 0, false);
    mkdirSync(join(dir, 'holiday')); writeFileSync(join(dir, 'holiday', PICTURE), 'not a run'); utimesSync(join(dir, 'holiday', PICTURE), new Date(0), new Date(0));
    assert.deepEqual(prunePictures(now, 2).sort(), [join(dir, 'a', PICTURE), join(dir, 'b', PICTURE)]);
    assert.deepEqual(['a', 'b', 'c', 'd'].map((n) => existsSync(join(dir, n, PICTURE))), [false, false, true, true]);
    assert.ok(['a', 'b', 'c', 'd', 'e'].every((n) => existsSync(join(dir, n, 'ocr.jsonl')))); // the readings stay
    assert.ok(existsSync(join(dir, 'holiday', PICTURE))); // a folder without readings is not a run
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the kept file is a video with one frame per sample', { skip: !hasFfmpeg && 'ffmpeg is not installed' }, async () => {
  const dir = tmp();
  try {
    const keep = keepPicture(join(dir, PICTURE), { width: W, height: H, fps: 4 });
    for (let k = 0; k < 10; k++) keep.write(frame(k * 20));
    await keep.end();
    const probe = spawnSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames,width,height', '-of', 'csv=p=0', join(dir, PICTURE)], { encoding: 'utf8' });
    assert.equal(probe.stdout.trim(), `${W},${H},10`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
