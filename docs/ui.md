# Tracker app

Status: **step 1 is built** (Import for saved files and videos, Replay with playback). The other steps below are approved in sketch form and not built. The owner approved the two-page design in the project thread on 2026-12-20; the sketch it is judged against is the "Tracker UI sketch" canvas shown there.

## What it is

One local app with two pages, started with one command and used in the browser:

```sh
npm start          # opens http://127.0.0.1:4173 (--port N, --sessions <dir>, --no-open)
```

- **Import**: any source in, a turn log out.
- **Replay**: the battle rebuilt from the turn log, played step by step. Corrections and live assist belong to this page too.

The server is three files that use only Node's built-in modules: `ui/server.mjs` answers requests and says what each import does, `ui/sessions.mjs` owns the sessions folder, and `ui/jobs.mjs` owns work in progress (copying a dropped video, parsing, reading, stopping). It listens on `127.0.0.1` only. It refuses requests that arrive under another host name and writes from another site's page. It holds no tracker logic: Import runs the same scripts the command line does (`parse.mjs` for a saved OCR file, `run-track.mjs` for a video). The pages are plain HTML, CSS and JavaScript with no build step, styled after PokéCal's `DESIGN.md` and tokens (deep teal accent, white surfaces, system font, its nav pills, type badges and selected state).

Each import is kept as a folder in `sessions/` (out of git): `session.json` (title, source, date), `turn-log.jsonl`, and for an OCR file or a video also `ocr.jsonl` and the reader's other output. A video dropped on the page is copied there as `source.<ext>`, because a browser page cannot tell the server where a dropped file is; a pasted path is read in place. A dropped video larger than 8 GB is refused with a note to paste its path instead (`--max-upload-gb` changes the limit), so a wrong drop cannot fill the disk.

## Import (built)

| Source | How |
| --- | --- |
| Video file | Drop it, or paste its path. Progress is the time of the last line read against the video's length, so it stands still through stretches with no battle text. Cancel stops the reader and ffmpeg and removes the folder; a reader that has not ended 3 seconds after being asked is killed first. |
| Turn log or OCR file | Drop it or browse. An OCR file goes through `parse.mjs`. Anything else is refused with the reason. |
| Live capture | Not built. The card says so and points to `npm run live`. |

Below the sources: videos being read (with Cancel) and the list of turn logs, each with its games (turns, result), a Replay link and Delete (asks first).

## Replay (built: playback)

`ui/replay-model.mjs` turns one game's events into steps, each holding the field after that event. It holds no wording: `ui/replay-text.mjs` turns a step or an HP value into words. The page and the tests import the same two files. It keeps one record per Pokémon per side for the whole game; the field is two slots pointing at records and the bench is every record that has been on the field and is not in a slot, so a Pokémon cannot appear twice and what is known about it (HP, the not-read mark, status, item, ability, Mega form) stays with it while it is off the field.

- The field shows both sides' active Pokémon with sprite, types, HP, status, stat stages and revealed item and ability, the field conditions, and the bench (Pokémon seen that are not on the field, each with the HP it left with, or "fainted").
- Each step highlights who acted and who was hit, draws the move between them with its effectiveness, and shows the message the game printed.
- The turn's steps are listed beside the field; any step can be clicked.
- Controls: back to start, step back, play or pause, step forward, speed (0.5× to 4×), and a bar of turns. Left and Right step, Space plays or pauses. A switch at the top picks the game.
- Sprites load from the same source PokéCal uses (Showdown's sprite server), so they need a network connection; without one each Pokémon shows its initial.

What the log does not hold is shown as unknown, not guessed:

- An HP change the reader could not see mid-turn keeps the last known value, striped, with "not read", until the next reading.
- A Pokémon's HP on entering is 100% only on its first appearance in a game seen from the start; in a game that starts mid-recording it stays unknown until read.
- Events before the first choose screen (leads, Intimidate) are shown on the turn 1 line-up. A game that starts mid-recording shows only the Pokémon its events name until its first choose screen.
- The log wins over the model: an event that names a slot holding another Pokémon (a switch the reader missed) puts the named Pokémon there; an event with no slot for a Pokémon not on the field changes nothing. A Pokémon the model had as fainted that the log sends out again comes back with unknown HP (seen in highlight replays the reader does not skip yet).
- Turns are counted by their choose screens, so if two matches were merged into one game and a turn number repeats, they stay separate turns.
- Own HP read in points before its maximum is known shows the number with a striped bar.

## Not built yet

1. **Editing on Replay** (an Edit switch): correct, add or delete a step, saved in the turn log with `src: "manual"` and the original reading kept; "Start a new game here" and "Join with previous game" for wrong game splits. The command-line `--split`/`--join` were removed at the owner's request, so this is the only place for it.
2. **Live capture** as an Import source, opening Replay in live mode.
3. **Live assist over the video**: Speed order, the sets that still fit each opposing Pokémon and damage ranges, drawn on the game video next to the plates and the move list (white notes with a teal edge), each layer switchable. Two ways to show it: the video inside the page, or a clear overlay added in OBS. Spread guessing only runs after a match today (`review.mjs`), so running it during play is new work. Live help is never for official tournaments (`design.md`).
4. **Video frame** on Replay: the frame behind a step, when the video is still there.

## Tests

- `test/ui-model.test.js`: the model on the saved fixtures (games split, HP step by step including an unread value, switch and bench, reveal kept across turns, faint, Mega Evolution and its form on later turns, HP in points, every fixture replays without losing an event) and on built cases (a missed switch, a game starting mid-recording, a repeated turn number, slots swapped between choose screens, a switch naming a Pokémon already on the field, status, max HP and an unread HP after switching out and back; and for every step of every fixture, that no Pokémon is on the field twice or on the field and the bench at once).
- `test/ui-server.test.js`: the server over HTTP on a free port (import a turn log, import an OCR file and compare with the saved turn log, refusals that leave nothing behind and carry the parser's reason, foreign host and cross-site requests refused, an id that points outside the sessions folder, malformed requests, a video listed as copying while it uploads and cleaned up when the upload stops, a dropped video over the size limit refused with nothing left behind, the app still answering while the parser reads an OCR file, a process that ignores the polite stop being killed, pages served). Cancelling a video job is not in the automatic tests because it needs ffmpeg and the OCR model; it was checked by hand on Linux (reader and ffmpeg gone within a second of Cancel, and of Ctrl-C). The Windows path (`taskkill`) has not been run.
- The pages were driven in a browser (Playwright, by hand): import through the file input, stepping, keyboard, play and pause, game and turn switches, a phone-width layout, bad files. Reading a real match video through the app needs the Mac, where the videos are; here it was run on a synthetic test video only (the reader ran and found no battle).

## Clean room

Designed from the tracker's own data and the owner's requests only. It does not follow, and was not compared with, the proprietary "Pokemon Champions Battle Logger" app (AGENTS.md).
