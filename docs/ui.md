# Tracker app

Status: **steps 1 and 2 and live capture are built** (Import for saved files, videos and a live capture; Replay with playback, corrections and live mode). The other steps below are approved in sketch form and not built. The owner approved the two-page design in the project thread on 2026-12-20; the sketch it is judged against is the "Tracker UI sketch" canvas shown there.

## What it is

One local app with two pages, started with one command and used in the browser:

```sh
npm start          # opens http://127.0.0.1:4173 (--port N, --sessions <dir>, --no-open)
```

- **Import**: any source in, a turn log out.
- **Replay**: the battle rebuilt from the turn log, played step by step. Corrections and live assist belong to this page too.

The server uses only Node's built-in modules: `ui/server.mjs` answers requests and says what each import does, `ui/sessions.mjs` owns the sessions folder, `ui/jobs.mjs` owns work in progress (copying a dropped video, parsing, reading, capturing, stopping), and `ui/captures.mjs` says what can be captured and how the live driver is asked for it. It listens on `127.0.0.1` only. It refuses requests that arrive under another host name and writes from another site's page. It holds no tracker logic: Import runs the same scripts the command line does (`parse.mjs` for a saved OCR file, `run-track.mjs` for a video, `live.mjs` for a live capture). The pages are plain HTML, CSS and JavaScript with no build step, styled after PokéCal's `DESIGN.md` and tokens (deep teal accent, white surfaces, system font, its nav pills, type badges and selected state).

Each import is kept as a folder in `sessions/` (out of git): `session.json` (title, source, date), `turn-log.jsonl`, and for an OCR file or a video also `ocr.jsonl` and the reader's other output. A video dropped on the page is copied there as `source.<ext>`, because a browser page cannot tell the server where a dropped file is; a pasted path is read in place. A dropped video larger than 8 GB is refused with a note to paste its path instead (`--max-upload-gb` changes the limit), so a wrong drop cannot fill the disk.

## Import (built)

| Source | How |
| --- | --- |
| Video file | Drop it, or paste its path. "Screen in the video" says how to read it: one of the reader's profiles (`ipad-zh`, `broadcast-en`), or automatic, where the reader picks the profile whose picture shape is nearest. Automatic cannot tell two screens of the same shape apart (a 16:9 Chinese player view is read as `broadcast-en`), so a video that was read to the end with no battle text says which profile it was read as and which other one to try. Progress is the time of the last line read against the video's length, so it stands still through stretches with no battle text. Cancel stops the reader and ffmpeg and removes the folder; a reader that has not ended 3 seconds after being asked is killed first. |
| YouTube link | In the Video card, instead of a file: a youtube.com or youtu.be video link and an optional From and To (90, 1:30 or 1:02:03). `yt-dlp` (installed separately, run with its own config ignored; the app says how when it is missing) downloads only that part, the picture only where the video has a picture-only format (sound too where it has none), at most 1080p, into the session folder, with the video's title shown. Progress shows for a whole video; a From–To part is cut by ffmpeg, which yt-dlp reports only at 100%, so its bar runs as unknown until then. It is then read as a video file. A download is stopped when it grows past the limit for a dropped video (8 GB by default) or when nothing new arrives for 5 minutes; a live stream is not downloaded. The download is deleted when the read ends, and when the download fails, is stopped or cancelled. One left by an app that was killed is deleted at the next start, in YouTube sessions only, and not while another app on the same sessions folder is still downloading it (`download.pid` names that app). |
| Turn log or OCR file | Drop it or browse. An OCR file goes through `parse.mjs`. Anything else is refused with the reason. |
| Live capture | Pick a device (OBS Virtual Camera first when it is there, then other devices, then whole screens; the list is asked for again when the page gets the focus back) and which screen it shows, as for a video. Start live opens Replay in live mode. See below. |

Below the sources: videos being read (with Cancel) and the list of turn logs, each with its games (turns, result), a Replay link and Delete (asks first).

## Live capture (built)

- **Start live** runs `live.mjs` on the chosen source until it is stopped, so one capture can hold a whole ladder session; its matches become games. One capture runs at a time.
- **On Import** the running capture has a card with how long it has run, its games and turns, Stop and Open replay.
- **Replay in live mode** shows LIVE, how far behind the game the log is (the median delay of the last five events, HP left out because it waits for the next choose screen; the page itself asks once a second, which adds up to a second), the source and Stop. The page stays on the newest step. Stepping back leaves it where you are while the battle goes on; Play or Step forward catches up, through later games too, and at the newest step it follows again.
- **Stop** keeps the turn log. The reader finishes what it has queued and the parser runs once more; from then on it is a turn log like any other, with Edit. Corrections are refused while the capture runs. The whole session is parsed again as it grows, about 0.3 s for each match in it on the machine it was measured on, so the log falls a few seconds further behind over a long evening. Delete stops the capture and removes the folder.
- **Endings nobody asked for**: a source that shows no picture for 30 seconds is listed with that reason. A device or screen that goes away, or sends nothing for 30 seconds, ends the capture, keeps the log and says "Ended early"; so does a reader that dies. Closing the app stops the capture and keeps its log. The app holds the live driver's standard input open and closes it to stop, and the driver does the same with the reader: Windows has no polite signal, and this way an app that crashed ends the capture by itself.
- The live view is the replay field. The game video with assist notes over it, and the Video / Field switch of the sketch, are the next step (below).

## Replay (built: playback)

`ui/replay-model.mjs` turns one game's events into steps, each holding the field after that event. It holds no wording: `ui/replay-text.mjs` turns a step or an HP value into words. The page and the tests import the same two files. It keeps one record per Pokémon per side for the whole game; the field is two slots pointing at records and the bench is every record that has been on the field and is not in a slot, so a Pokémon cannot appear twice and what is known about it (HP, the not-read mark, status, item, ability, Mega form) stays with it while it is off the field.

- The field shows both sides' active Pokémon with sprite, types, HP, status, stat stages and revealed item and ability, the field conditions, and the bench (Pokémon seen that are not on the field, each with the HP it left with, or "fainted").
- Each step highlights who acted and who was hit, draws the move between them with its effectiveness, and shows the message the game printed.
- The turn's steps are listed beside the field; any step can be clicked.
- Controls: back to start, step back, play or pause, step forward, speed (0.5× to 4×), and a bar of turns. Left and Right step, Space plays or pauses. A switch at the top picks the game.
- Under the controls, **Your team**: the game's `yourTeam` paste, one card per set (item, ability, nature, stat points, moves), read by `ui/team-view.mjs`. The heading says where it came from by what it holds (stat points: the in-game team sheet; abilities without them: a broadcast's open sheet; names and items only: team preview; a game read with a profile that reads your own team sheet, such as `player-zh`, counts abilities without stat points as yours). For the in-game sheet each set says "Exact" or "Stat points not read" and why. "Copy paste" copies it. Hidden when the game has no paste.
- Sprites load from the same source PokéCal uses (Showdown's sprite server), so they need a network connection; without one each Pokémon shows its initial.

What the log does not hold is shown as unknown, not guessed:

- An HP change the reader could not see mid-turn keeps the last known value, striped, with "not read", until the next reading.
- A Pokémon's HP on entering is 100% only on its first appearance in a game seen from the start; in a game that starts mid-recording it stays unknown until read.
- Events before the first choose screen (leads, Intimidate) are shown on the turn 1 line-up. A game that starts mid-recording shows only the Pokémon its events name until its first choose screen.
- The log wins over the model: an event that names a slot holding another Pokémon (a switch the reader missed) puts the named Pokémon there; an event with no slot for a Pokémon not on the field changes nothing. A Pokémon the model had as fainted that the log sends out again comes back with unknown HP (seen in highlight replays the reader does not skip yet).
- Turns are counted by their choose screens, so if two matches were merged into one game and a turn number repeats, they stay separate turns.
- Own HP read in points before its maximum is known shows the number with a striped bar.

## Corrections on Replay (built)

The Edit button above the step list switches corrections on. The editor then stands in place of the current step and follows it as you step. From it you can:

- **Change the step**: the fields that type of step has in the turn log (for an HP change: side, slot, Pokémon, unit, from, to, cause, effect, critical hit; for a choose screen: the turn number and each slot's Pokémon, Mega flag, HP and status). A choose screen added by hand starts as the next turn with the field as it stands. An empty "To" means not read. Save writes only the fields that were changed, so a value the form has no choice for (a cause the reader named itself, a step with no slot) stays as it was.
- **Delete** it, or **Add a step after** it (any type of step; it takes the time of the step before it).
- **Start a new game here**: everything from this step on becomes a new game. **Join with previous game** removes the cut before the current game. These are the only way to fix a wrong game split by hand; the command-line `--split`/`--join` were removed at the owner's request.
- **Undo all corrections** brings back the turn log as it was first read.

How it is kept: a correction rewrites the session's `turn-log.jsonl`, so the list, the replay and anything else that reads the log see it. The turn-log format does not change: a changed or added step carries `src: "manual"` and `conf: "sure"`, which the format already has, and the step list marks it "edited". A step's `raw` text (what the reader saw) is kept. The log from before the first correction is kept beside it as `turn-log.original.jsonl`; the log counts as corrected while it differs from that copy, and undoing the corrections removes the copy. A new game's `match` line copies the source, language, profile, video name, players and teams of the game it was cut from, and games are numbered again (`game`: 1, 2, 3; a log with one game has no number).

`ui/log-edit.mjs` holds the rules (which fields each type has and what they may hold) as pure functions: the server applies a correction with it and the page builds its forms from the same list, so the two cannot disagree. The server refuses a correction with the reason ("To: needs a number from 0 to 100."), and refuses one sent from a page that has not seen the current log (the page names the version it loaded). Pokémon names are suggested from the PokéCal catalog but not forced, since the reader's names are not always catalog names.

Not in this step: changing a game's own line (players, teams), field conditions on a choose screen (weather, terrain, Tailwind, screens), undoing one correction at a time, and re-running the review on a corrected log from the page.

## Not built yet

1. **Live assist over the video**: Speed order, the sets that still fit each opposing Pokémon and damage ranges, drawn on the game video next to the plates and the move list (white notes with a teal edge), each layer switchable. Two ways to show it: the video inside the page, or a clear overlay added in OBS. Spread guessing only runs after a match today (`review.mjs`), so running it during play is new work. Live help is never for official tournaments (`design.md`).
2. **Video frame** on Replay: the frame behind a step, when the video is still there.

## Tests

- `test/ui-model.test.js`: the model on the saved fixtures (games split, HP step by step including an unread value, switch and bench, reveal kept across turns, faint, Mega Evolution and its form on later turns, HP in points, every fixture replays without losing an event) and on built cases (a missed switch, a game starting mid-recording, a repeated turn number, slots swapped between choose screens, a switch naming a Pokémon already on the field, status, max HP and an unread HP after switching out and back; and for every step of every fixture, that no Pokémon is on the field twice or on the field and the bench at once).
- `test/youtube.test.js`: links taken and refused, times, the `yt-dlp` arguments and progress, and through the app with a stand-in `yt-dlp` script: bad input refused with nothing left behind, a downloaded clip read and then deleted with the link and title kept, a failed download's message and no clip left, a missing `yt-dlp` saying how to install it, an end time of 0 refused, a clip left behind removed at start (YouTube sessions only, not one another live app is downloading), a download past the size limit or one that stalls stopped and removed, a title with line breaks kept to one line, live streams filtered out. The stand-in prints progress only when asked with `--progress`, as yt-dlp does under `--print`; the real `yt-dlp` was run by the 2026-12-22 review on a public video's 0–30 s (1080p, picture only, title, clip removed).
- `test/team-view.test.js`: a team paste as the Replay panel shows it (exact sets, what a set without stat points lacks, where the paste came from, nicknames).
- `test/ui-server.test.js`: the server over HTTP on a free port (import a turn log, import an OCR file and compare with the saved turn log, refusals that leave nothing behind and carry the parser's reason, foreign host and cross-site requests refused, an id that points outside the sessions folder, malformed requests, a video listed as copying while it uploads and cleaned up when the upload stops, a dropped video over the size limit refused with nothing left behind, the app still answering while the parser reads an OCR file, a process that ignores the polite stop being killed, the reader's profiles listed and an unknown one refused, a video read without finding a battle saying which profile it was read as, a correction saved with the first version kept, a kept copy equal to the log not counting as a correction, refused corrections changing nothing, corrections undone byte for byte, pages served). Cancelling a video job is not in the automatic tests because it needs ffmpeg and the OCR model; it was checked by hand on Linux (reader and ffmpeg gone within a second of Cancel, and of Ctrl-C). The Windows path (`taskkill`) has not been run.
- `test/live-capture.test.js`: live capture over HTTP, with the real live driver and parser fed by a saved live match instead of a device (sources listed, the log growing while it runs, a second capture and a correction refused meanwhile, Stop giving the same turn log as the command line, delete while running, a reader that cannot start, one that dies mid-match, a stop before any text, an unknown source, closing the app, the driver ending when the app is gone), a device that opens and sends nothing (stand-in ffmpeg: given up, nothing left running), ffmpeg's device listings for macOS and Windows, and the frame rate asked of a device that refuses the default. The whole path was also run by hand on Linux with the real reader on a captured screen showing a made-up video with battle lines (five of five lines read, Stop, the screen going away, ffmpeg frozen mid-run, the app killed), and the pages were driven in a browser on a saved live session. **Not run**: a real capture device, OBS, macOS or Windows; the two listings are written from ffmpeg's known output, not captured on those systems.
- `test/ui-edit.test.js`: corrections on the saved fixtures (a changed step keeps its other fields and is marked manual, a corrected HP shows in the replay where "not read" was, values the log cannot hold are refused with the field named, a choose screen's number, name and HP, delete, add, "Start a new game here" and "Join with previous game" with the games numbered again, and a split undone exactly by a join).
- The pages were driven in a browser (Playwright, by hand): import through the file input, stepping, keyboard, play and pause, game and turn switches, a phone-width layout, bad files; and for corrections: a refused value, a saved HP, add, delete, split, join, the choose-screen form, stepping while editing, Cancel and undoing all corrections. Reading a real match video through the app needs the Mac, where the videos are; here it was run on a synthetic test video only (the reader ran and found no battle).

## Clean room

Designed from the tracker's own data and the owner's requests only. It does not follow, and was not compared with, the proprietary "Pokemon Champions Battle Logger" app (AGENTS.md).
