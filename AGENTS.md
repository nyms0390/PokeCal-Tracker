# AGENTS.md

Notes for coding agents (and people) working in this repo. Owner: nyms (GitHub `nyms0390`).

## What this is

A battle tracker for Pokémon Champions doubles. It reads a recording or a live capture of the game, writes a JSON Lines turn log, and reviews the match with PokéCal's damage and Speed engine. Champions has no replays, so this is how the owner reviews ladder matches and follows tournament broadcasts.

- Pipeline, turn-log format and trial results: [docs/design.md](docs/design.md). Commands and measured results: [README.md](README.md).
- Decisions: [docs/DECISIONS.md](docs/DECISIONS.md). Add an entry there whenever the owner decides something.
- Split out of `nyms0390/Poke-Cal` (`tracker/`) on 2026-12-15 with its history. Earlier decisions are in PokéCal's `docs/DECISIONS.md`.

## Layout

| Part | Files | Status |
| --- | --- | --- |
| Capture + frame picking | `fasttrack.swift` (files and live, AVFoundation/ScreenCaptureKit), `frames.sh` | macOS only, being ported |
| OCR | Apple Vision inside `fasttrack.swift` / `ocr.swift` | macOS only, being replaced by an open CPU model |
| Crop boxes and detectors | `profiles/*.json` (`ipad-zh`, `broadcast-en`), `choose-signature.json` | portable data |
| Parser | `parse.mjs`, `templates.mjs`, `templates-en.mjs`, `lexicon.mjs` | portable Node, keep as is |
| Live driver | `live.mjs`, `run-live.sh` | Node; spawns the capture binary |
| Review | `review.mjs` | portable Node, keep as is |
| Scoring | `compare.mjs`, `truth/*.json` | portable Node |
| Fixtures | `fixtures/*/ocr.jsonl` + the `turn-log.jsonl` the parser made from it | replayed by `npm test` |

The contract between reader and parser is `ocr.jsonl`: one line per sample, `{"t", "frame", "i", "choose", "regions": {"msg": [{"text", "conf", "x", "y"}], ...}}`, first line `{"profile": ...}`. The parser uses `text`, `x` and `y`; it ignores the numeric `conf`. The contract between parser and review is the turn log in docs/design.md. Neither format changes without the owner's OK.

## Commands

```sh
npm install              # Node 22+; fetches PokéCal (private, pinned) into node_modules/pokecal
npm test                 # replays fixtures/ through parse.mjs and review.mjs; run before saying anything is done
npm run update-pokecal   # moves the PokéCal pin to its main; re-run npm test after
```

PokéCal comes in as a git dependency pinned to one commit. The engine is imported from `pokecal/src/...`; catalogs are read from its `public/` folder (`lexicon.mjs`: `public/web/*.json`, `review.mjs`: `public/mcp-catalogs/*.json`).

## Data

- Trial data lives on the owner's Mac in `~/Documents/poke-cal-review-trial` (also the private repo `nyms0390/poke-cal-review-trial`, without videos). Videos exist only on the Mac, so anything that needs a video runs there (Remote Control).
- Broadcast clips: `logger-trial/game2.mp4` and `game3.mp4` (2027 Gdańsk Regional Masters), with hand-checked truth in the trial folder's `truth/`. This repo's `truth/floette-g2.json` and `floette-g3.json` score games 2 and 3 of the same match as read from `floette/window2.ts` and the iPad recording `1030_2005.mov` (truth built into `compare.mjs`).
- `fixtures/live-1` and `live-2` were captured live: there is no video, only the OCR output.

## Rules

- Work on a branch (no `claude/` in the name) and open a draft PR. The owner merges. Never push to `main`.
- Recordings, frame dumps, `out*/` folders and downloaded model files stay out of git (`.gitignore`).
- Keep the parser, the turn-log format and `review.mjs` as they are unless the owner asks. Accuracy must not drop: score any reader change against the Apple Vision results on the fixtures and against the truth files before switching over.
- Don't copy, decompile or imitate the proprietary "Pokemon Champions Battle Logger" app. Its license forbids it. Don't look at its code, assets or UI for ideas.
- Record the owner's decisions in `docs/DECISIONS.md`, newest last, with the date.

## Current goal and priorities

Goal (2026-12-16): run on Windows, Linux and macOS. Open CPU OCR (PP-OCRv5 mobile recogniser via ONNX Runtime, Traditional Chinese + English) instead of Apple Vision; portable frame picking (ffmpeg plus Node or Python) and live input (OBS Virtual Camera or another capture device); at least 3–4 samples per second on an ordinary laptop with no GPU. Plan: [docs/port-plan.md](docs/port-plan.md).

Priorities, the gaps other tools don't cover:
1. Reliable tournament broadcast reading: team sheets, player names, mid-turn HP, skipping highlight replays.
2. After-match review that says which opponent spreads and items fit the observed damage, Speed order and HP changes.
3. The owner's iPad screen (2360×1640, zh-TW UI).
