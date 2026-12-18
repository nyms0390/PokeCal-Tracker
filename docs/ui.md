# Tracker UI: proposal

Status: **design only, not built.** On 2026-12-18 the owner asked for a UI to see and fix game splits, then widened it the same day: "Not review UI only. I need a UI system for every functionality, not just cmd." Nothing here is implemented until the owner approves it; comments on the pull request change this file.

## Goal

Everything the tracker does today from a terminal is done from one app: read a video, follow a live capture, check and fix the turn log (including game splits), run the review, score against truth, and see that the setup is healthy. The commands stay, because tests and CI use them, and the app runs those same commands underneath, so the two can never disagree.

## What it is

One local app, started with one command, used in the browser:

```sh
npm start          # prints and opens http://127.0.0.1:<port>
```

- `ui/server.mjs` uses only Node's built-in modules (`node:http`, `node:child_process`, `node:fs`): no new dependencies, the same on Windows, Linux and macOS. It listens on `127.0.0.1` only.
- The page is plain HTML, CSS and JavaScript with no build step.
- The server holds no tracker logic. Each action starts the existing script (`track.mjs`, `live.mjs`, `parse.mjs`, `review.mjs`, `compare.mjs`) as a child process and streams its progress to the page (server-sent events). One reader job runs at a time.
- A browser page first, because it needs nothing installed. Wrapping the same page in a desktop window (so it starts from an icon) is a later step that changes no page code.

## Sessions

The unit the app works with is a **session**: one folder holding everything about one recording or one live capture. It is today's out folder plus two small files:

| File | From |
| --- | --- |
| `ocr.jsonl`, `turn-log.jsonl`, `turn-log.sentences.txt`, `track-stats.json` / `live-stats.json` | the reader and parser, unchanged |
| `session.json` | new: title, source (video path, device or screen), profile, date, team file |
| `fixes.json` | new: the owner's manual splits and joins |
| `team.txt`, `review-g<N>.md` | the owner's team paste and the saved reviews |
| `stills/` | frame stills cut on demand, a cache |

Sessions live in one folder the owner picks in Setup (default `sessions/` in the repo, ignored by git). Existing out folders can be opened as sessions as they are.

## Screens

Six screens behind a left-hand menu.

### 1. Sessions (home)

A list of sessions, newest first: title, source, date, profile, games found, result of each game, and a warning mark when something needs a look. Buttons: **Read a video**, **Start live**, **Open folder**. Rename and delete per session (delete asks first).

### 2. Read a video

Replaces `npm run track`.

- Pick the file from a simple folder browser served by the app (a browser page can't hand a file's path to the server), or paste a path.
- Profile: auto, `ipad-zh`, `broadcast-en`. Optional start and end time. An *Advanced* fold holds the reader options that exist today (samples per second, threads, minimum confidence).
- While it runs: a progress bar (time read of total, samples per second), the latest message line read, and a Cancel button.
- When it finishes it opens the session.

### 3. Live

Replaces `npm run list-devices` and `npm run live`.

- Source: a capture device from the list ffmpeg reports, the whole screen, or a video played at real speed (for trying it out).
- Profile, and how many matches to follow (1, N, or until stopped).
- **Preview** before starting: one captured frame with the profile's crop boxes drawn on it, so a wrong device or a shifted window shows before the match.
- While it runs: the current turn (active Pokémon and HP per side, field), the event feed as it is read, the delay per event, and Stop. The page reads the turn log `live.mjs` already rewrites every 2 s.
- When a match ends it becomes a session; the end sound stays.

Speed order and KO checks during play (the tracker's original aim in `design.md`) fit here as a panel beside the current turn. They are not computed live today, so they are listed under "Later".

### 4. Session: check the turn log and fix splits

Replaces reading `.sentences.txt` by hand. This is the screen the owner asked for first, and the only place games are split or joined by hand: the owner had the `--split` and `--join` command-line options taken out of PR 8 on 2026-12-18.

```
◂ Sessions  ·  Gdańsk Top 8  ·  broadcast-en  ·  29:04  ·  3 games              [Re-parse]  [Review game ▾]
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ timeline  0:00 ─────────────────────────────────────────────────────────── 29:04     │
│ games     [ g1 partial ][······ desk ······][■■■■■ game 2 ■■■■■][··][■■■ game 3 ■■■] │
│ lines      ▲leads  ●end  ◆faint  ·quiet            ▲   ◆ ◆ ◆◆●           ▲  ◆ ◆◆◆● │
└──────────────────────────────────────────────────────────────────────────────────────┘
┌ Games ─────────────────────────────┐ ┌ Game 2 · 11:40–19:02 · turns 1–7 · win ─────────┐
│ 1  partial  0:00–4:12   no leads   │ │ Why it starts here: fresh leads (both sides     │
│ 2  11:40–19:02  ended   7 turns    │ │ within 15 s, no choose screen between)          │
│ 3  20:31–29:04  ended   4 turns ⚠  │ │                                                 │
│    ⚠ turn 1 full HP, no faints yet │ │ T1  Floette 100%  Incineroar 100% │ opp …       │
│                                    │ │  11:52 move   Floette used Moonblast   [still]  │
│ [ + Split at selected line ]       │ │  11:54 hp     Kingambit 100 → 41 (pct)          │
│ [ ⇥ Join with previous game ]      │ │  11:58 ?      "It's extremely effecti…"  ⚠      │
└────────────────────────────────────┘ │ T2  …                                           │
┌ Fixes (saved in the session folder) │ ─────────────────────────────────────────────── │
│ split 833   join 971   [undo]      │ │ Sentences ▸  Turn log ▸  Review ▸                │
└────────────────────────────────────┘ └─────────────────────────────────────────────────┘
```


Times and games in the sketch are illustrative.

#### Timeline

One bar for the whole recording. Games are coloured bands; the gaps between them (desk segments, menus, highlight replays) are grey. Markers show each leads line, end line (win, lose, forfeit), faint and quiet stretch over 60 s. Hover shows the line's text and time; click jumps the right pane there and shows the still.

#### Games list and why each one starts

Each game shows its time span, turn count, result and the rule that started it: `first`, `ended`, `ran out` (4 faints), `went quiet`, `fresh leads`, or `manual split`. Joined games say `joined by hand`. A warning mark flags games worth a look:

- no end line, or an end line with fewer than 4 faints on the losing side and no forfeit;
- a game with one turn and no faint (a likely false start);
- a leads line inside a game that didn't start one (the case PR 8's known gap describes);
- turn numbers that restart or skip.

#### Split and join

- **Split**: select any sentence (usually a leads line) or a point on the timeline and press *Split*. That adds its time to the fixes and re-parses. The game starts at the first leads line in the 30 s after that time, or at the time itself if there is none.
- **Join**: select a game and press *Join with previous*. That adds its start time as a join.
- Fixes are listed with an undo for each. They are saved to the session's `fixes.json`, so they survive a re-run.

#### Game detail

Turn by turn: the choose-screen state (active Pokémon, HP, field), then that turn's events in order with their time. Tabs show the same game as raw sentences (`.sentences.txt` with the template kind) and as the turn-log JSON. Marked for a look:

- sentences that matched no template (`?`);
- events with `conf: "unsure"` and plate names that needed a fuzzy match;
- HP that jumps with no event to explain it.

Each row has a *still* button when a video was given. Nothing here edits events in the first version (see "Later").

#### Review

*Review game* runs `review.mjs` on the selected game (with `--team` if `team.txt` is in the folder) and shows the Markdown. It is a button, not automatic, because it is the slow step.


### 5. Review

Replaces `node review.mjs`.

- Pick a game. Your team comes from the session's `team.txt`; paste or edit it here (a PokéCal Teams export). Without a team the review says which sets it assumed, as today.
- Run shows the review `review.mjs` writes, rendered: per opposing Pokémon, the spreads and items that fit the observed Speed order and damage, and the HP reading behind each claim. Each claim links back to its event in the Session screen.
- Reviews are saved in the session and can be exported as Markdown.

### 6. Checks and Setup

**Checks** replaces `compare.mjs` and `tools/log-diff.mjs`: score a session against a truth file (found, exact, emitted, move order, and the list of misses), or compare two sessions' turn logs event by event, for when the reader or parser changes.

**Setup** shows whether the app can work and fixes what it can:

- ffmpeg and ffprobe found, with their version, or how to install them on this system;
- the OCR model: downloaded or not, with a Download button (`npm run models`);
- the pinned PokéCal version the catalogs and engine come from;
- the sessions folder;
- the profiles, each drawn as crop boxes over a still from any session.

## Where each command goes

| Today | In the app |
| --- | --- |
| `npm run track -- <video>` | Read a video |
| `npm run list-devices`, `npm run live -- …`, `live.mjs --replay` | Live |
| `parse.mjs`, `.sentences.txt` | Session (manual split and join exist only here) |
| `review.mjs --team` | Review |
| `compare.mjs --truth`, `tools/log-diff.mjs` | Checks |
| `npm run models` | Setup |
| `npm run update-pokecal`, `npm test` | stay on the command line: they change or check the code, not a match |
| `track.mjs --learn-choose-video`, `tools/reread*.mjs`, `gate-parity`, `conf-hist`, `lines-debug` | stay on the command line for now: tuning tools for building a new profile (see question 4) |

## Changes outside the UI

Small, and none of them changes `ocr.jsonl` or the turn-log format:

1. **`parse.mjs` applies `fixes.json`** when the file sits next to the `ocr.jsonl` it reads: no command-line option. `{"split": [833], "join": [971]}` means: start a game at the first leads line in the 30 s after 833 s (or at 833 s if there is none), and merge the game starting nearest 971 s into the one before. Only the app writes the file. Because the reader and `live.mjs` call the same parser on the same folder, a re-run keeps the owner's fixes. A folder without the file parses exactly as today.
2. **`parse.mjs` writes `turn-log.games.json`**: for each game its number, time span, leads time, end time, the rule that started it and whether it was joined. The splitter already knows all this; today it is thrown away.
3. **`track.mjs --progress`** prints one JSON line per second to stderr (time read, samples, speed) for the progress bar.
4. **`package.json`** gets `"start": "node ui/server.mjs"`.

## Build order

Each step is its own draft pull request and is usable when merged:

1. App shell, Sessions, and the Session screen with splits and joins (the first ask).
2. Read a video with progress.
3. Live with preview.
4. Review with the team paste.
5. Checks and Setup.

## Tests

- `test/ui.test.js` starts the server on the saved fixtures and calls its JSON endpoints (list sessions, state of `live-2`, post a split at 833 s and a join, run a review) and checks the games that come back: `live-2` with its result lines blanked is one match, and a split at 833 s gives the two matches. No browser in CI, so Linux and Windows both run it.
- A folder with no `fixes.json` gives byte-for-byte the turn log it gives today; the saved fixtures' turn logs stay unchanged.
- Each screen is checked by hand, and by a Playwright screenshot run locally, on the Gdańsk broadcast and on `live-2`. Reading a video and live capture are tried on the Mac, where the videos are.

## Later, not in the first version

- **Speed order and KO checks during play** on the Live screen.
- **Mark a span as a highlight replay** so the parser skips it (priority 1 in AGENTS.md; needs a `skip` fix in `parse.mjs`).
- **Correct an event by hand** (wrong species, missed HP change), written back with `src: "manual"`, which the turn-log format already allows.
- **A desktop window** around the same page.
- **Profile builder**: draw crop boxes on a still and learn the choose-screen template from the app.

## Clean room

Designed from the tracker's own commands and data and the owner's requests only. It does not follow, and was not compared with, the proprietary "Pokemon Champions Battle Logger" app (AGENTS.md).

## Questions for the owner

1. A local page in the browser first (this proposal), or a desktop window from the start? A desktop window adds a large dependency (Electron) or a second toolchain (Tauri needs Rust).
2. Interface language: English, 繁體中文, or both with a switch? Pokémon and move names can show in either, since the catalog has both.
3. Is the build order right, with splits first and live third?
4. Should the profile tuning tools come into the app too, or stay on the command line until a third profile is needed?
5. Manual splits are kept in a `fixes.json` file in the session folder that the parser reads on its own. Is that fine, given the command-line options were removed, or should the fix be applied by the app only?
