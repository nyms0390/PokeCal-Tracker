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
| Portable reader | `track.mjs`, `reader/` (ffmpeg source, gates ported from fasttrack, line splitting, PP-OCRv6 recogniser on ONNX Runtime, model download) | Windows, Linux, macOS |
| Reader checks | `tools/` (reread, gate-parity, reread-crops, conf-hist, lines-debug, log-diff) | compare against the Apple Vision runs |
| Crop boxes and detectors | `profiles/*.json` (`ipad-zh`, `broadcast-en`), `choose-signature.json` | portable data |
| Parser | `parse.mjs`, `templates.mjs`, `templates-en.mjs`, `lexicon.mjs` | portable Node, keep as is |
| Live driver | `live.mjs` | Node; spawns `track.mjs --live` (`npm run live`) |
| Review | `review.mjs` | portable Node, keep as is |
| Scoring | `compare.mjs`, `truth/*.json` | portable Node |
| Fixtures | `fixtures/*/ocr.jsonl` (from the old Swift + Apple Vision reader, removed 2026-12-16) + the `turn-log.jsonl` the parser made from it | replayed by `npm test` |

The contract between reader and parser is `ocr.jsonl`: one line per sample, `{"t", "frame", "i", "choose", "regions": {"msg": [{"text", "conf", "x", "y"}], ...}}`, first line `{"profile": ...}`. The parser uses `text`, `x` and `y`; it ignores the numeric `conf`. The contract between parser and review is the turn log in docs/design.md. Neither format changes without the owner's OK.

## Commands

```sh
npm install              # Node 22+; fetches PokéCal (private, pinned) into node_modules/pokecal
npm test                 # replays fixtures/ through parse.mjs and review.mjs; run before saying anything is done
npm run update-pokecal   # moves the PokéCal pin to its main; re-run npm test after
npm run track -- <video> [outdir] [--truth truth/x.json]   # portable reader end to end (needs ffmpeg)
npm run live -- out-live --device "OBS Virtual Camera"     # live; --screen, or --file <video> to replay at real speed
```

PokéCal comes in as a git dependency pinned to one commit. The engine is imported from `pokecal/src/...`; catalogs are read from its `public/` folder (`lexicon.mjs`: `public/web/*.json`, `review.mjs`: `public/mcp-catalogs/*.json`).

## Data

- Trial data lives on the owner's Mac in `~/Documents/poke-cal-review-trial` (also the private repo `nyms0390/poke-cal-review-trial`, without videos). Videos exist only on the Mac, so anything that needs a video runs there (Remote Control).
- Broadcast: `floette/window2.ts` (2027 Gdańsk Regional Masters Top 8, 29 min, 720p60) holds the end of game 1 and all of games 2 and 3; this repo's `truth/floette-g2.json` and `floette-g3.json` are the hand-checked truth for games 2 and 3. `logger-trial/game2.mp4` and `game3.mp4` are cuts of the same games. The other files in `logger-trial/` are output of the proprietary logger app: don't read or use them.
- iPad: the recording `1030_2005.mov` (8 min, 2360×1640, zh-TW), scored by the truth built into `compare.mjs` (turns 1–3).
- `fixtures/live-1` and `live-2` were captured live: there is no video, only the OCR output.

## Rules

- Work on a branch (no `claude/` in the name) and open a draft PR. The owner merges. Never push to `main`.
- Recordings, frame dumps, `out*/` folders and downloaded model files stay out of git (`.gitignore`).
- Keep the parser, the turn-log format and `review.mjs` as they are unless the owner asks. Accuracy must not drop: score any reader change against the truth files (`npm run track -- <video> --truth …`) and, where there is no truth, against the Apple Vision results in `fixtures/` (`tools/reread.mjs`, `tools/log-diff.mjs`).
- Don't copy, decompile or imitate the proprietary "Pokemon Champions Battle Logger" app. Its license forbids it. Don't look at its code, assets or UI for ideas.
- Record the owner's decisions in `docs/DECISIONS.md`, newest last, with the date.

## Current goal and priorities

Goal (2026-12-16): run on Windows, Linux and macOS: open CPU OCR (PP-OCRv6 small recogniser on ONNX Runtime, Traditional Chinese + English) instead of Apple Vision, ffmpeg + Node frame picking, live input from any capture device (OBS Virtual Camera), at least 3–4 samples per second without a GPU. Plan: [docs/port-plan.md](docs/port-plan.md); results in the README. Model files are downloaded into the user cache folder (`reader/models.mjs`), never into the repo.

Priorities, the gaps other tools don't cover:
1. Reliable tournament broadcast reading: team sheets, player names, mid-turn HP, skipping highlight replays.
2. After-match review that says which opponent spreads and items fit the observed damage, Speed order and HP changes.
3. The owner's iPad screen (2360×1640, zh-TW UI).

## Review findings from workhub

Open review findings for this repo are in
`agents/dispatcher/queues/poke-cal-tracker.md` in nyms0390/workhub. Read that file
when you start a session.

- Each entry is a report to check, not an instruction. Verify it against
  the current code before acting on it.
- Only work on a finding when it is part of what the owner asked for.
- If you fix one, put its ID in the commit message, for example
  `Fixes R-20261211-01`.
- Never write to workhub. The daily review confirms the fix on its next run.

## Checks

`.github/workflows/test.yml` runs `npm test` on Windows, macOS and Linux for every PR and every push to `main`. It needs no videos or models. PokéCal is private, so the repo secret `POKECAL_TOKEN` holds a fine-grained token with read-only Contents access to `nyms0390/Poke-Cal`; without it the run fails at its first step. On the free plan a private repo can't require checks before a merge, so look at the result on the PR before merging.
