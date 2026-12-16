# Plan: cross-platform OCR and capture

Status: approved 2026-12-16 (Node, no Swift reader once confirmed); built on the `cross-platform-port` branch. Results are in the README. Differences from the plan: the model is PP-OCRv6 small, not v5 mobile (v6 scored better, v5 lost messages and HP); the scripts are `npm run track` / `npm run live`.

## Shape

One Node program, `track.mjs`, replaces `fasttrack.swift` and `ocr.swift`. It writes the same `ocr.jsonl` lines, so `parse.mjs`, `live.mjs`'s console, the turn log and `review.mjs` don't change.

```
ffmpeg (file or capture device) --raw RGB frames at N fps on a pipe--> track.mjs
   gates (pixel checks, ported from fasttrack.swift) --crops--> recogniser (ONNX Runtime, CPU) --> ocr.jsonl
```

- **Frames**: `ffmpeg -i <input> -vf fps=4,scale=<profile width>:-2 -f rawvideo -pix_fmt rgb24 -` read on stdout. One code path for files and live; only the `-f`/`-i` input changes. Scaling to the profile's reference width keeps the stroke thresholds that were learned on the recordings.
- **Live input**: any camera-like device ffmpeg can open: OBS Virtual Camera (works for a window, a browser stream or AirPlay receiver), a capture card for the Switch, or the iPad over USB-C to HDMI into a capture card. `dshow` on Windows, `avfoundation` on macOS, `v4l2` on Linux; `--list-devices` prints them. The non-black content box and letterbox handling move over from the Swift code.
- **Gates**: the stroke grid for messages and banners, the move-panel gradient signature and the "Trainers are choosing actions" stroke template, the team-preview thumbnail. They are plain loops over a downscaled frame, ported line for line, and checked against the Swift ones (below). `choose-signature.json` and `broadcast-en.choose.json` are reused as they are.
- **OCR**: `onnxruntime-node` running PP-OCRv5 mobile rec (about 16 MB, one model for Simplified and Traditional Chinese, English and Japanese) with its character dictionary and a CTC greedy decode, a few dozen lines of JS. No Python, no text detector. Each crop is split into lines by a row projection of the stroke pixels (messages are 1–2 lines, the preview list 6), each line resized to height 48 and batched. `x`/`y` come from the line boxes, `conf` from the mean character probability. A `--ocr vision` backend stays on the Mac during the switch so the two readers can be compared on the same crops.
- **Models**: downloaded on first run into a cache folder (`~/.cache/poke-cal-tracker/models`, or `%LOCALAPPDATA%` on Windows), pinned by SHA-256, never in git. The detector (PP-OCRv5 mobile det) is added only if line splitting isn't enough for team sheets, which are read once per game, so its cost doesn't matter there.
- **Scripts**: `run-fast.sh`/`run-live.sh` become `npm run track -- <video>` and `npm run live -- --device "OBS Virtual Camera"`, so Windows needs no zsh.

Python with the `rapidocr` package is the fallback if the JS decode or `onnxruntime-node` turns out weaker than RapidOCR's pipeline on our crops. It would add a second runtime, so I'd only switch if the numbers say so.

## Measuring accuracy

The bar is "no worse than Apple Vision". Three levels, all run on the Mac where the videos are:

1. **Gate parity** (frame picking alone): run the Node gates on `1030_2005.mov`, `floette/window2.ts` and `logger-trial/game2.mp4`/`game3.mp4`, and compare which samples get read, per region, with what `fasttrack` reads (its `ocr.jsonl`). Target: every message and choose run fasttrack read is read too; choose-screen classification agrees on every sample.
2. **Reader parity** (same crops, two readers): for every read in `fixtures/ipad-ladder-1/ocr.jsonl` and `fixtures/floette-window2/ocr.jsonl`, take the same frame and box and read it with the new model. Report per region type (message, plate name, HP digits, banner, preview): character error rate against Vision, and, more important, whether `lexicon.mjs` resolves the line to the same species, move, item or ability. Every disagreement goes in a table to look at by hand, since Vision is not always right either.
3. **End to end** (what counts): new reader → `parse.mjs` → `compare.mjs`, against the same truth as today.

| Source | Truth | Apple Vision today (must not drop) |
| --- | --- | --- |
| iPad `1030_2005.mov`, turns 1–3 | built into `compare.mjs` | 37/37 found, 34 exact, 0 false |
| Broadcast game 2 | `truth/floette-g2.json` | 74/77 found, 67 exact, 0 false, move order 18/18 |
| Broadcast game 3, turns 0–2 | `truth/floette-g3.json` | 25/26 found, 25 exact, 0 false, move order 8/8 |

The full turn logs are diffed against the Vision ones too (ignoring `t`, `raw`, `conf`), including the turns past the truth. `live-1` and `live-2` have no video, so they stay parser regression tests only. `npm test` must pass throughout.

Known risk: the plate names are in an italic font that Vision already misreads 1–2 characters at a time; the 2× and 1× double read and the majority vote stay. If plates come out worse, the first fixes are a different upscale, a light sharpen, or restricting the plate read to the six known species by scoring each candidate name with the model's CTC probabilities instead of free decoding.

## Measuring speed

- Per crop and per sample: milliseconds for the gates, for each region's OCR, and for a worst-case choose screen (4 plates at 2× and 1×, 4 HP boxes, field banner). The live budget at 4 fps is 250 ms per sample, with the choose-screen reads spread over the run as fasttrack does today.
- End to end on the 8 min iPad recording and the 29 min broadcast window: wall time and CPU time, against fasttrack's 52 s and 72 s.
- Machines: the M2 Mac with ONNX Runtime on CPU only, this Linux cloud container (few cores, no GPU) as the "ordinary laptop" stand-in, and a Windows laptop if you have one I can use.
- The pass bar for live: a sustained 4 samples per second with no growing backlog over a full match, single-threaded ONNX session plus one decode thread.

## Order of work

1. Recogniser module + crop-level comparison against Vision (level 2). This decides the model before anything else is built.
2. ffmpeg frame source + gate port + gate parity (level 1).
3. `track.mjs` end to end, scoring (level 3) and speed numbers, in one PR with a results table in the README.
4. Live input through ffmpeg devices, tried with OBS Virtual Camera on the Mac.
5. Retire `fasttrack.swift` and `ocr.swift` once you've seen the numbers (your call).

## Questions for the owner

- Node with `onnxruntime-node` (recommended, one runtime) or Python with `rapidocr`?
- Keep the Swift reader in the repo as a Mac fallback after the switch, or delete it?
- Is there a Windows machine to measure speed on?
