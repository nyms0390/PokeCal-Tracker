# PokéCal battle tracker

Reads a recorded or live Pokémon Champions match, writes a JSON Lines turn log, and reviews it with PokéCal's damage and Speed engine. The reader (`track.mjs`: ffmpeg + an open OCR model on the CPU) runs on Windows, Linux and macOS. It replaced the Mac-only Swift + Apple Vision reader on 2026-12-16. Design and turn-log format: [docs/design.md](docs/design.md).

It was split out of the PokéCal repo (`tracker/`) on 2026-12-15 with its history; the decision is in PokéCal's `docs/DECISIONS.md`.

## Setup

```sh
npm install   # fetches PokéCal (public, pinned in package.json) into node_modules/pokecal
npm test      # replays the saved fixtures through the parser and the review
npm run update-pokecal   # move the pin to PokéCal's latest main, then re-run npm test
```

PokéCal is pinned to one commit, so its weekly data updates don't change review results until the pin moves. Node 22 or newer. PokéCal is public, so the install needs no login: npm downloads the pinned commit as a tarball.

Checks on GitHub: `.github/workflows/ci.yml` runs `npm install` and `npm test` on Linux and Windows for every pull request and every push to `main` (no videos, ffmpeg or model needed, and no secrets). It shows a ✓ or ✗ on each PR.

## App (Import, Battle and Totals)

```sh
npm install   # once, and again after an update that adds a package
npm start   # opens http://127.0.0.1:4173 in the browser; Ctrl-C stops it
```

Three pages, on this machine only: **Totals** adds up the saved games by team, by Pokémon and by move, with each battle's numbers and its luck against what the moves' chances give; **Import** takes a video, a live capture (share a window or screen from the browser, or pick OBS Virtual Camera, a capture card or the whole screen; it runs until you press Stop capture), a saved turn log or a saved OCR file and gives a turn log; **Battle** follows a live capture while you play, and plays a saved battle back step by step (field, HP, moves, switches) with play, pause, stepping and a turn bar. Its Edit button corrects the log: change, add or delete a step, start a new game at a step, or join a game with the one before. Imports are kept in `sessions/` (not in git). Design, what is built and what is not: [docs/ui.md](docs/ui.md).

## Desktop app

`desktop/` wraps the same two pages into an app for macOS (Apple Silicon) and Windows that needs no Node, ffmpeg or yt-dlp installed: they, the OCR model and the Pokémon icons are inside. `cd desktop && npm ci && npm run dist` builds it for the system it runs on, `node check.mjs` starts the built app and tries it, and `.github/workflows/desktop.yml` does both on macOS and Windows when it is started by hand (it uses many build minutes, so it does not run for pull requests). Nothing is published or signed yet. [docs/desktop.md](docs/desktop.md) has the layout, the sizes and what is still open.

## Website (no server)

```sh
npm run build:site   # writes site/
npm run site         # http://127.0.0.1:4174
```

The same pages as a static site, where the visitor's browser does the reading: saved turn logs and OCR files, the Battle page with Their sets, and live reading of a shared window. Battles stay in that browser. Video files, YouTube links and OBS need the app. How it is built and published: [docs/website.md](docs/website.md).

## Portable reader (Windows, Linux, macOS)

Needs Node 22+ and `ffmpeg`/`ffprobe` on the PATH (Windows: `winget install ffmpeg`; macOS: `brew install ffmpeg`; Linux: the distribution's package). The OCR model (PP-OCRv6 small recogniser, 21 MB, Apache-2.0) is downloaded on first use into the user cache folder (`~/Library/Caches/poke-cal-tracker/models`, `%LOCALAPPDATA%\poke-cal-tracker\models`, `~/.cache/poke-cal-tracker/models`; `POKECAL_MODELS` overrides) and checked by SHA-256. `npm run models` fetches it ahead of time.

```sh
npm run track -- <video> [outdir] [--truth truth/x.json ...]   # video -> out-track/{ocr.jsonl, turn-log.jsonl, compare.md, track-stats.json}
npm run list-devices                                          # capture devices ffmpeg can open
npm run live -- out-live --device "OBS Virtual Camera"        # live from a capture device (OBS, a capture card); --screen for the whole screen
npm run live -- out-live --file <video>                       # the live path on a video played at real speed
```

How it reads (all in `reader/`):

- `source.mjs`: ffmpeg samples the input at 4 fps on a k/4 s grid, scales it to the profile's reference size (BT.709 for HD, as AVFoundation does) and pipes raw RGB.
- `gates.mjs`: the frame picking from `fasttrack.swift`, ported line for line (stroke grids, choose-screen template, team-preview thumbnail). One change: a choose screen counts from its 2nd sample in a row, because single samples just before a Mega Evolution matched the template and made false turns. No saved run has ever had a one-sample choose screen.
- `lines.mjs`: there is no text detector; each fixed box is cut into lines by the rows and columns that hold glyph strokes. Profiles can name tighter boxes read whole as one line (`readBoxes`, `singleLine`: the iPad plate names and HP).
- `rec.mjs`: PP-OCRv6 small on ONNX Runtime (`onnxruntime-node`, CPU), greedy CTC decode. Lines under 0.7 confidence are dropped (noise on the scene); the broadcast profile stretches lines 1.5× sideways (`"reader": {"widen": 1.5}`), which keeps the thin letters of its small, soft text.
- HP during a turn (`"hpDuringTurn"` in the profile): a plate that comes up between choose screens is read while its number moves and twice more once it stands still (`PlateGate` in `gates.mjs`); the name is read only where the HP box holds HP (a percentage; on your own side of the iPad and Switch views, points of a maximum). `parse.mjs` keeps settled values and gives each to its event, so two losses in one turn are told apart and the last turn has its HP. The "GAME WIN!" / "MATCH WIN!" screen (`"result"` in the profile: a red ground with white letters, then read) ends a game that had no result line.
- `track.mjs` writes the same `ocr.jsonl` as fasttrack, so `parse.mjs`, `live.mjs` and `review.mjs` are unchanged.
- `keep.mjs`: a live run keeps the samples the reader looked at as `picture.mp4` beside its readings (ffmpeg, libx264 at its cheapest preset; `picture.samples` names the sample `i` of each frame, since a sample the encoder had no room for is left out), so what a run read wrong can be looked at and read again: `node track.mjs --live --file <session>/picture.mp4 --profile <its profile>` (a second read numbers and times the pictures by their place in the file, so where samples were left out it is shorter than the run). Only the newest three runs of a sessions folder keep theirs (a few hundred MB for 20 minutes of an iPad screen, not measured on a whole run); `live.mjs --no-picture` or `POKECAL_NO_PICTURE=1` keeps none.

Open team sheets (`reader/sheet.mjs`, `team-sheet.mjs`): on a broadcast, the reader reads the official team sheet panel whenever it is up and the parser turns it into a Showdown paste per player (species, item, ability, nature, moves; the sheet shows no stat points). The pastes go into each game's `match` line (`oppSheet`, and `yourTeam` for broadcasts), placed by the species each side used, and the review takes item, ability and nature from them. `node tools/sheet-check.mjs <frame.png> …` prints what it reads from still frames: on eight 1280×720 sheets from four events, 384 of 384 fields right, about 0.8 s per sheet.

Your own team sheet (`reader/team-screen.mjs`, `own-team.mjs`; the Switch player view `player-zh` and the iPad `ipad-zh`): open the game's team menu and show its 能力 and 狀態 tabs for a few seconds each at the start of a recording or live run (for a window shared from the browser, any time after picking it: before Start live counts too). The reader reads both tabs; the parser turns them into a full Showdown paste with exact stat points (each checked against the stat the game shows; an unread stat point is taken from its stat when only one amount gives it, and a stat and stat point that disagree leave the stat points out) and puts it into `yourTeam` of every game whose own species it holds. The review then takes your sets as exact, as with `--team` (which still wins). `node tools/team-screen-check.mjs <frame.png> …` prints the paste from still frames. On one commentary video's two tabs (Fiske's team): all six sets right, stat points included, from the stills and from a video made of them at 1280×720 and 1920×1080. At 960×540 it depends on the encoding: ours gave the same paste, the reviewer's misread one ability, and that set then came without stat points.

Pokémon icons (`reader/icons.mjs`): the game draws each Pokémon's icon on its HP plate and on the team select screen, whatever its nickname. `npm run icons` downloads the game's sprites (normal and shiny, about 14 MB, into the user cache folder; `POKECAL_ICONS=<dir>` overrides) and `node tools/icon-check.mjs <frame.png> …` prints what the matcher reads from still frames of the 16:9 player view. On ten 1280×720 screenshots it read 52 of 56 icon places, none wrong. A profile with an icon layout (`"icons"`: `player-zh` and `ipad-zh`) has `track.mjs` write the icons it sees on the plates and the team select screen into `ocr.jsonl` (`icons` on a line; `--no-icons` turns it off; the sprites are downloaded on first use), and `parse.mjs` uses them to log a nicknamed Pokémon under its species and to fill `oppPreview` (first game of a recording only). `player-zh` (the Switch player view, zh-TW, 16:9; ask for it by name, a 16:9 picture is otherwise read as `broadcast-en`) was measured on ten screenshots; its message boxes are the iPad boxes scaled. The reviewer read two real player-view videos with it (M-20261221-03): 41 events from a 340 s span of one, with its four nicknames named by their icons, and 38 events from the other. The team menu's cards show the same icon: there it settles a form that the name, the stats and the moves leave open (each Tatsugiri is 米立龍), so your team's paste names the exact form. A Pokémon the catalog names once but the game draws in several looks (Florges's colours, Vivillon's patterns, a female Pyroar) is matched by any of them.

Checks against the Apple Vision runs (`tools/`): `reread.mjs` re-reads exactly the samples Vision read (reader alone), `gate-parity.mjs` compares the frame picking, `reread-crops.mjs` reads the saved iPad frames, `conf-hist.mjs` and `lines-debug.mjs` help tune, `log-diff.mjs` compares two turn logs where there is no truth.

### Results (2026-12-16, MacBook Pro M2, CPU only)

Gdańsk broadcast `floette/window2.ts`, end to end (found / exact / emitted):

| | game 2 (77 events) | game 3 (26 events) |
| --- | --- | --- |
| Apple Vision (Swift reader) | 76 / 67 / 76 | 26 / 25 / 26 |
| `track.mjs` | 76 / 67 / 76 | 26 / 25 / 26 |

Move order 18/18 and 8/8, no false events. The miss and the inexact events are the same ones for both readers (mid-turn HP). Frame picking agrees with fasttrack on 1481 of ~1489 choose samples and on all 48 plate reads.

How it got there (same frames as Vision, then end to end): PP-OCRv5 mobile 65/51 and 22/19; PP-OCRv6 small 74/64 and 23/22; + confidence ≥ 0.7: 75/65 and 25/24; + widen 1.5: 76/67 and 26/25. End to end it was 49/39 and 10/10 until the 2-sample choose rule. PP-OCRv6 tiny can't be used: its dictionary lacks 186 of the Traditional Chinese characters in the catalog names.

iPad, the 14 saved full frames of the 2026-10-30 trial (`ladder-1/key-frames`), checked by eye: plate names fully right 9/12 (Vision 5/12), plate HP 12/12 (Vision 8/12), battle messages 7/9 exact. The remaining name errors are one simplified character each (爱 for 愛, 扭 for 狃). Not yet scored end to end: that needs a new iPad recording.

Second broadcast, `match.mp4` (2027 Baltimore Regional Masters final, AV1, no truth file), compared with the Swift reader event by event: game 1 identical; the Swift run took one frame of the game 2 "VS" intro for a choose screen, so it never started game 2. Without that row the two logs share 135 events; the new reader misses one short message just before a camera cut ("It's extremely effective on the opposing Golisopod!") and its move's target; every other difference checked against the frames favours the new reader. Both log the highlight replay after game 1 as moves (replay skipping is not done). The Swift reader couldn't decode the AV1 file at all; ffmpeg can.

Live at real speed (`--live --file logger-trial/game3.mp4`): game 3 26/26 found, 25 exact, move order 8/8, same with 1 or 2 threads; delay from the message settling to the console line: median 1.4 s, 90 % within 2.3 s (HP that waits for the next choose screen excepted); OCR used 11 % of the playing time with 2 threads.

Speed, 29-minute broadcast at 4 fps (7,060 samples): 113 s with 2 ONNX threads (62 samples/s; 29 ms per line), CPU 227 s. Live needs 4 samples/s. On a 4-core Linux machine without a GPU a line takes about 49 ms with 2 threads, about half a line per sample on average.

## Paths

The parser started as the prototype in `~/Documents/poke-cal-review-trial/prototype/` (a folder on the owner's Mac, not public). Recordings, frame dumps and `out*/` folders are not in git (see `.gitignore`); the videos stay in the trial folder on the Mac.

- Catalogs: `lexicon.mjs` reads `public/web/*.json` and `review.mjs` reads `public/mcp-catalogs/*.json` from the pinned PokéCal (`parse.mjs --repo <dir>` overrides).
- Trial data: `~/Documents/poke-cal-review-trial` on the owner's Mac. Paths below like `../ladder-1/` and `../floette/` mean that trial folder.
- `fixtures/`: saved `ocr.jsonl` from the Swift reader (Apple Vision) with the `turn-log.jsonl` the parser produced from it, for offline checks:
  - `live-1/`: the real live match (AirPlay display capture), plus `turn-log.before-fixes.jsonl`.
  - `ipad-ladder-1/`: `run-fast.sh` on the iPad recording 1030_2005.mov (scored against the built-in ladder-1 truth; `compare.md`).
  - `floette-window2/`: `run-fast.sh` on the broadcast window2.ts (scored against `truth/floette-g2.json` and `-g3.json`; `compare.md`).
  - `live-2/`: a live ladder session over the iPad cable (QuickTime movie-recording preview, `run-live.sh --window QuickTime`), two matches, both ended by a forfeit; `turn-log.before-fixes.jsonl` is what the reader wrote on the day, `notes.md` what the owner confirmed, `team.txt` the owner's team for `review.mjs --team`.

A live session can hold several matches: `parse.mjs` starts a new match after each win/lose line (a forfeit line alone only marks it), numbering them with `game`. A live run stops after the first match ends; `--matches N` stops after N, `--matches 0` runs until Ctrl-C.

```sh
node live.mjs --replay fixtures/live-1/ocr.jsonl /tmp/replay --speed 50 --quiet
diff <(jq -c 'del(.video)' /tmp/replay/turn-log.jsonl) <(jq -c 'del(.video)' fixtures/live-1/turn-log.jsonl)
node parse.mjs fixtures/ipad-ladder-1/ocr.jsonl /tmp/ipad.jsonl && node compare.mjs /tmp/ipad.jsonl
```

## Review a match

```sh
node review.mjs fixtures/live-1/turn-log.jsonl review.md --team fixtures/live-1/team.txt   # --json review.json for the raw checks; a multi-match log gets one review per match
```

The battle is followed by one game loop (`battle-loop.mjs`): a single battle state that the turn log drives, from choose screen through the turn's lines to the end of the turn and the next choose screen. It never picks a move and never rolls. The review is a set of rules the loop calls where something can be judged; they read the loop's state and keep none of their own.

`review.mjs` replays the turn log with PokéCal's engine and, for each opposing Pokémon, tests every listed Smogon spread and NCP set × every item with at least 2% use (or the revealed item) against:

- **Move order**: two moves of the same priority, one per side, mean the first mover is faster (slower under Trick Room). A move whose priority goes by the ability (Prankster, Gale Wings) is read with each set's own ability; Grassy Glide is skipped, and so is the order after After You or Quash.
- **Damage it dealt**: your HP before and after, with your exact set, stat stages from the log (kept through Mega Evolution), weather, terrain and spread targets; a logged crit uses crit damage, otherwise a crit is allowed and noted.
- **Damage it took**: the % drop, ±1.5% for rounding.
- **Its item, from how it played**: two different moves without leaving the field rule out the Choice items, a status move the Assault Vest, and a KO from full HP in one hit the Focus Sash (which in turn explains a hit that leaves 1%). Not used once Trick, Knock Off and the like may have changed the item, or where the ability could be Sturdy instead.
- **Its item, from HP that was read**: the HP on the next choose screen is a reading too, so "its HP did not change" counts where a line that did not come never does. It dealt damage and has the HP it had before its move: no Life Orb (not with Sheer Force, Magic Guard, Klutz or an ability that heals from a move possible, a draining move, a healing move from its side that turn, a Wish, Grassy Terrain, a Leech Seed or a Magic Room in the game, or anything else read for its HP after the move). A hit took it from above half to 49% or less, for the first time in a game logged from turn 1, and the next choose screen shows the same HP: no Sitrus Berry (not when an attack or a move that costs it HP came after the hit, it has a status, in a sandstorm, with your Unnerve, after Knock Off, Bug Bite or Psychic Noise, after a Curse or Salt Cure in the game, or once its HP was read at three quarters or less before or rose with nothing read for it: the berry may be eaten already). The Life Orb and Rocky Helmet rules do not count in a turn where a Pokémon came in on the side whose HP is read (Hospitality). Your contact move hit it and your Pokémon kept its HP with nothing else read for it: no Rocky Helmet (not with Long Reach, Magic Guard, Protective Pads, its Klutz, your Wish; only with your team known, your Pokémon's item still its own and no Shell Bell). None of the three counts in a game where an Embargo or a Magic Room was used, or while a Pokémon whose ability was changed or switched off is on the field (Skill Swap, Entrainment, Gastro Acid); a Heal Block or a Psychic Noise from either side keeps the berry rule silent. Leftovers is left out: on the opponent's side a sixteenth is too close to the rounding of the percent.
- **Its item, from turns counted**: a weather, a terrain or a screen that a move set, or the ability of a lead when no other lead could have set it, lasts 5 turns counting the turn of the move, or 8 with a Damp, Heat, Smooth or Icy Rock, a Terrain Extender or Light Clay. Ended after 5: not that item; after 8: that item. The turns left that the choose screen shows for a weather say the same without waiting for its end. Not counted when a choose screen is missing from the log, when it was already on when first seen, when an ability set it after the leads (at a turn's start or its end, a turn apart), when another one replaced it, when a move ended it (Brick Break, Ice Spinner, Court Change), or when a move comes after its end in the same turn (it runs out at the end of a turn), when an Embargo or a Magic Room was used, or when its side may have a Zoroark on the field under another name. The turns left count once two choose screens agree on the total and none before them counted another. This one also counts on a broadcast.
- **A disguised Zoroark**: the turn log credits a stay to Zoroark once the game proves it (`disguise.mjs`): at the "illusion wore off" line the place where Zoroark then stands is the one (or, knocked out at once, the Pokémon found gone; else the only one of that side a move hit), and nothing is credited when that is not one place, and with a Zoroark on that side's team a move the shown Pokémon cannot learn and Zoroark can says the same (not a move called by Copycat or Metronome or repeated by Instruct, not an unsure line, not while their Zoroark stands elsewhere or has fainted). Every line of the stay then names Zoroark, with `shownAs` for what the game showed, and the switch and knock-out the parser used to make up at the break are gone. So the review credits those moves, hits and Speeds to Zoroark and none to the Pokémon it was shown as. On the Battle page the steps, the board and (not yet on a broadcast, where both sides are read together) the readings of such a stay name Zoroark with a small tag for what the game showed ("as Kingambit"), until the step where it "lost its illusion". Tried on made-up battles only: no recording with a Zoroark exists.
- **Speed from more than move order**: two Pokémon that Mega Evolve in one turn do so in Speed order (the Speed each had when the turn began), and at a turn's end each effect comes to the Active Pokémon in Speed order: Grassy Terrain's heal, Leftovers, sandstorm damage, burn, poison. Each is a Speed reading like "moved before", with no move priority and no Quick Claw in it; Trick Room turns it round. One effect is compared with itself only. Left out: a Mega Evolution line read after a move of the turn, or after weather or terrain changed in it; lines not read for sure; a heal that a Wish, Aqua Ring, Ingrain or a healing move could have printed; and a turn's end whose Trick Room or Tailwind is not on the next choose screen. The Speeds are those at the first such line, so a Speed Boost after it does not count. The order follows Pokémon Showdown's Champions rules; in 27 saved readings it gave 34 readings (9 Mega Evolution, 24 Grassy Terrain, 1 Leftovers) and no Pokémon was left without a fitting set.
- **Its ability**: one that was not shown is part of what is worked out. Each ability the Pokémon can have is tested with every spread and item (by ladder use; one nobody is listed with gets 0.5%), so a hit or a Speed order only one ability explains leaves the others no chance among the listed sets (Multiscale, Flash Fire, Gale Wings); the written review then says "No listed set with X fits", since a spread or an item nobody lists could still explain it. "Ruled out" is said on proof only: what was read happening in front of an ability that forbids it rules that ability out, as an item rule does: a status move after a move of plain priority (not Prankster), Attack lowered by Intimidate (not Inner Focus, Clear Body and the like), a stat lowered by your move (not Clear Body), a status that came in the turn before the choose screen, on a Pokémon that stayed on the field through it (not Water Veil, Limber, Insomnia; not after a turn in which an ability was changed or switched off, or one of yours that can have Mold Breaker was on the field), a critical hit (not Shell Armor), a hit by your priority move (not Armor Tail, for its partner too). Only what was read counts, never a line that did not come. Silent once the ability may have changed (Skill Swap, Gastro Acid, contact with Mummy), for Trace, for a Pokémon that Mega Evolves, against your Mold Breaker, on a broadcast, and for a side with a Zoroark on its team. The written review names the ability; the Battle page does not show it yet.
- **What happened before a hit** (`review-history.mjs`): PokéCal works out one hit and assumes nothing came before, so the review follows what earlier moves left and tells it: Charge (also Bellibolt's, from being hit), Glaive Rush, Flash Fire, Protean and Libero, Soak and the other type changes, Roost, Stakeout, Supreme Overlord and Last Respects, Rage Fist, and the moves whose power goes by the turn so far (Assurance, Avalanche, Revenge, Lash Out, Round, Payback). An effect PokéCal knows and the review does not follow is listed there with the reason, and `npm test` fails when PokéCal gains one that is in neither list.
- **Its form**: the game's text names the forms of a species alike (Indeedee and Indeedee-F, Arcanine and Hisuian Arcanine), so a log with the plain name is tested as every form played in Pokémon Champions, each weighed by how much it is played, and the readings say which it is. A form the log names (from its icon or a move), the team sheet names, or the ability shown allows is the only one tested. A Pokémon that Mega Evolves is judged in the form it had at each reading, by where the Mega Evolution stands in the log. On the Battle page such a card is titled by the form the readings point to, marked unsure, and the arrow beside the name lets you choose the form yourself (kept in the session's `forms.json`).
- **A reading that goes with nothing**: when no listed set explains every sure reading, the search over every legal spread decides. If a legal spread explains them all, the set is one nobody lists and the review says so. If none does, a reading is wrong or something happened that the log does not have: the one reading whose absence mends it is set aside by name, and the rest still narrow the sets. When leaving out either of two would mend it, both are marked as disagreeing. An unsure reading that goes against the best explanations is set aside the same way.
- **How likely each set is**: among the sets that fit, by ladder use times how often each reading comes out as it did under that set (the share of the 16 damage rolls that give it, 1 in 24 for a critical hit nobody read, 1 in 2 for a Speed tie).
- **Any legal spread**: besides the listed sets, every split of the 66 stat points is searched, and the review says which range of each stat is left ("Any spread: Adamant with 25–32 Spe"). The app shows all of this on the Battle page under Their sets

- **The end of a turn** (`node end-of-turn.mjs <turn-log.jsonl>`): the loop closes each turn against the choose screen after it and sets the HP changes read at its end beside a table of what the end of a turn does (sandstorm, Grassy Terrain, Leftovers, burn, poison, Leech Seed and others; the amounts and who is exempt were compared with Pokémon Showdown's Champions rules on 2026-12-29, which have Salt Cure at half the main games' amount and no Black Sludge or Safety Goggles). The checker lists the changes no text was read for with the row whose size they have, the rows the state makes sure with no change read, and how often a change read with its text had its row's size. No row is confirmed for Champions yet, so the review concludes nothing from the table. A change the log names as something else (recoil, a Life Orb, a Rocky Helmet) belongs to the turn's last move and is left out; a weather, a terrain or a status is sure only where the choose screens before and after both show it. On the 27 saved readings (they are not in the repository): Grassy Terrain 81 of its row's size and 5 of another, Leftovers 24 and 2, sandstorm 5 and 2, burn 3 and 0; of 50 changes after a turn's last move with no text read, 17 have the size of Leftovers; 7 rows that were sure had no line read.

The review lists the sets that fit everything, the most used sets that were ruled out, and a turn-by-turn list of the readings. `--team` is your team as a Showdown paste; without it each of your Pokémon gets a listed spread that matches the HP the game showed, and readings that depend on it are shown but not counted. HP that changes in the middle of a turn without a message (`to: null` in the log) can't be checked yet. A header `Nickname (Species) @ Item` in the paste says which of your Pokémon a nickname is: pass the same paste when reading (`node run-track.mjs <video> <outdir> --team team.txt`, or `parse.mjs … --team team.txt`) so the log has its lineups and HP, and to the review; names it cannot find in the catalog are listed under "Not identified" with the number of readings left unchecked.

Takes a recorded Pokémon Champions match (zh-TW UI) and writes a JSON Lines turn log in the format from `docs/design.md` "Turn log format". It uses system `swift` (Apple Vision), Homebrew `ffmpeg` and `node`, and reads names from PokéCal's catalogs (`public/web/{pokemon,moves,items,abilities}.json`).

## Frame picking (gates)

Until 2026-12-16 the reader was `fasttrack.swift` (AVFoundation decode, Apple Vision OCR, ScreenCaptureKit for live), macOS only; it is in the git history. Its gates moved to `reader/gates.mjs`; two have changed since: a choose screen counts from its 2nd sample, and text boxes are read until the reads agree (2026-12-25). They decide which regions of which 4 fps samples get read, so most samples need no OCR at all:

- **Messages**: the text is drawn straight on the moving 3D scene, white or yellow (crits), so brightness doesn't work. The gate counts stroke pixels: bright pixels with a much darker one 4 px above or below, on a 64×8 grid. With too few strokes the box counts as empty and isn't read. Otherwise it is read until what was read stands still (`TextGate`): on every sample while the last read held words, until three reads in a row say the same; then only every 2 s until the grid differs by more than a tenth from the one it settled on (a second line, the next message). Strokes that read as no words are scenery behind an empty box and are looked at twice a second. One read was not enough: the game types a message in and a shared window's picture is soft, so a single read could hold half a message. `parse.mjs` takes the reads of one message together and keeps the most complete.
- **Ability/item pop-ups**: the same gate per pop-up box (iPad pop-ups have 400–700 stroke pixels; the gate skips anything under the profile's `bannerEmpty`, 300 there and 100 on the Switch player view, whose pop-ups are smaller). On the Switch player view a side's two Pokémon show their pop-ups at two heights, so each side has two boxes there (`ability` and `ability_low`, `ability_opp` and `ability_low_opp`); a box whose name ends in `_opp` is the opponent's. `parse.mjs` takes the reads of one showing together (`showings`) and uses the first that names a Pokémon and its ability or item, trying what most reads say first.
- **Choose screen**: iPad and Switch player view: the word COMMAND is read in its box (`choose.label`; `reader/read.mjs`), allowing two wrong letters. With `--no-ocr` they fall back to a template. iPad template: a vertical-gradient profile of the move panel (the button outlines sit at fixed rows whatever their colour), Pearson-correlated with `choose-signature.json` (all 65 choose frames of the iPad trial scored r ≥ 0.348 and all 918 others r ≤ 0.242; threshold 0.295). Broadcast: the stroke grid of the "Trainers are choosing actions" line (below). On choose screens the 4 plates, the 4 HP boxes and the field banner are read from the 2nd sample of each run, at most 3 times per run.
- **Team preview**: grayscale thumbnail gate, only before the first choose screen.
- Sampling rate: on the Swift reader, 4 fps and 3 fps kept every event of the iPad trial and 2 fps lost one choose screen and one faint message, so **3 fps is the minimum**; the default stays at 4.
- A new profile's choose template is learned from a video: `node track.mjs --learn-choose-video <video> --profile <name> [--from s] [--to s] > profiles/<name>.choose.json` labels each 1 fps sample by reading the profile's choose box and matching its `choose.labelRegex`.

## How it works

- **OCR**: the gated regions are cut into lines and read by the recogniser (see Portable reader above). `isChoose` in `parse.mjs` uses the reader's `choose` flag; without one (full-frame OCR) it counts lines in the move list.
- **Messages**: lines are joined per frame and split into sentences at ！/。. A sentence is new unless it is within edit distance 20% of (or a prefix of) one seen in the last 2.5 s. A sentence still typing out has no ！ yet, so it is skipped until complete; the most frequent full read wins, one that is a message of the game before one that is none. A read that a stray mark cut in pieces ("The opposing. Froslass fainted!") is left out when most reads of that box have it in one piece.
- **Turns**: a turn starts at the first choose screen after any resolution message. The turn's plates are majority-voted across all its choose frames. Own HP is `cur/max`, with the max learned from the first full-HP read, where the slash reads as a digit (`1977197` → 197/197). Opponent % maps a leading 7 back to 1 (`700%` → 100).
- **Names**: Levenshtein matching against zh-TW aliases + English names (NFKC-normalised, so `雷丘進化石Ｙ` = `雷丘進化石Y`). Species already seen get a looser threshold (≤ 50% of the length vs 34%).
- **Board**: slots come from the choose-screen plates, then `回來` / `換下了` / `要回到…身邊` + `上吧` / `派出了` / faint replacements. Move targets come from the effect, Protect, crit and faint lines that follow the move.
- **HP**: plates are read on choose screens and as they come up during a turn (`hpDuringTurn` above). Where none was read during the turn, each mon's HP is known at turn start (or on switch-in: its last known value, or 100% for a fresh opponent) and at the next choose screen (or 0 on a faint). Grassy Terrain (1/16) and Sitrus Berry (1/4) heals are inverted. A turn with one unknown hit is therefore solved exactly, e.g. Rillaboom 207 → crit → 89 → +12 → 101. With two unknown hits, only the ends get filled.

## Results (turns 1–3, the extent of the ground truth)

See `out/compare.md`. The ground truth is `ladder-1/turn-log.md` written out as 37 events inside `compare.mjs`.

| type | truth | found | exact | emitted |
|---|---|---|---|---|
| reveal | 6 | 6 | 6 | 6 |
| turn | 3 | 3 | 3 | 3 |
| switch | 6 | 6 | 6 | 6 |
| mega | 2 | 2 | 2 | 2 |
| move | 9 | 9 | 9 | 9 |
| hp | 7 | 7 | 4 | 7 |
| faint | 3 | 3 | 3 | 3 |
| stat | 1 | 1 | 1 | 1 |
| **all** | **37** | **37 (100%)** | **34** | **37 (0 false)** |

All 9 moves are in the right order, with the right slots and targets. The 3 inexact events are all Politoed's turn 2 chain, 197 → 22 (Water Spout) → 71 (Sitrus) → 0 (Expanding Force). That chain has two unknown hits, so the log has `from 197` on the first and `to 0` on the last, and nulls for 22 and 71.

The match line is right: you = nyms, opponent = RivalOne, all 6 own species + items from team preview (51 frames, unanimous). `oppPreview` is empty: **sprite matching for the opponent preview is not done**, as agreed.

Turns 4–5 and the end (`成功戰勝了RivalOne！` → `winner: you`) are also logged, but there is no ground truth for them. I checked a few by eye and they look plausible: Muddy Water hit both with crits, Life Orb recoil, and both KOs.

**Caveat:** I tuned the templates and rules on this same video, so these numbers measure fit, not generalisation. The next match is the real test.

## Failure causes and fixes

1. **Mid-turn HP is not read** (the 3 inexact events). The plates that pop up during animations move with the camera. Fix: detect the HP bar by colour (green/yellow/red bar on a dark plate) anywhere in the top/bottom bands of every frame, OCR the number next to it, and emit an `hp` event per change. Cheaper partial fix: apply known item rules (Sitrus fires at ≤ 50% and heals max/4), which narrows but doesn't solve two-hit chains.
2. **Lead send-outs were dropped.** `上吧！` sometimes OCRs as a separate faded line, and `派出了A和B` lists the leads in a different order than the slots. This is harmless here because the turn-1 plates set the board, but a log that starts mid-match would miss it. (Since 2026-12-25 each lead is a `lead` event, with its slot from the line's order until the plates are read.) Fix: glue a lone `上吧！` across adjacent lines and frames, and assign lead slots from the first plates.
3. **Plate names are noisy** (italic font: 轟擂→壽擂/鑫擂, 水箭龜→水箭羅/盔, 愛管侍→愛管待). Majority voting plus preference for known species fixes all of them here. A brand-new opponent species seen only on a plate (never in a message) could mismatch. Fix: prefer names from messages, and accept a plate-only match only at distance ≤ 1.
4. **Own HP digits**: the slash reads as a digit, so `cur` can be ambiguous when it is a digit shorter than `max` (e.g. 20/207 reads like `201207`). It never happened here. Fix: check continuity with the previous value and the expected damage, or read the HP-bar length as a cross-check.
5. **Turn boundary depends on the move list being on screen.** It works here, but a timeout or a forced-switch-only turn has no move list. Fix: also key on the field banner's turn counter (`N/5`), which changes once per turn while weather is up, and on the command timer box.
6. **Opponent ability and item banners** weren't seen in this match (Psychic Surge was inferred from the terrain message right after Indeedee switched in). The opponent's place, on the right, was measured on the recording of 2026-12-22 and is read since (`ability_opp`).
7. **Speed**: OCR is 0.3 s per frame. For live use, skip frames whose message crop is pixel-identical to the previous one (cheap image diff), and only read plates on the first and last choose frame of a turn.

## Not done

- Opponent team preview: `oppPreview` is `[]` for this iPad run; it is filled from the team select icons, which this run was read without.
- `oppSheet`, status conditions, Trick Room, Tailwind and screens: no messages for them in this video, so there are no templates.
- `yourTeam` lists species + items only. Moves and abilities could be filled from the choose-screen move lists and the status screen (f0336), but that isn't done.

## Source profiles (iPad zh-TW, broadcast English)

Every crop box and detector lives in `profiles/*.json`, not in the code. `track.mjs` and `parse.mjs` take `--profile auto|ipad-zh|broadcast-en`. The default is `auto`, which picks the profile with the closest aspect ratio (iPad 1.439, 16:9 1.778). Where two profiles have that ratio (the broadcast and the player's view), `track.mjs` reads a picture every 3 s of the first ten minutes as each and takes the one whose HP stand in their places on two of them; with no battle there it is the first by name. The reader writes the profile it used as the first `ocr.jsonl` line, and parse.mjs reads it from there. Reader-only keys (`readBoxes`, `singleLine`, `reader`) are described under Portable reader.

- `profiles/ipad-zh.json`: boxes measured on a recording of 2026-12-22, after an update of the game moved the plates and buttons; in recordings from October and November 2026 the plates sit up to 44 px away. The choose screen is told by reading the word COMMAND (`choose.label`), which stands in the same box in both layouts. `choose-signature.json` is the older layout's template, used only with `--no-ocr`. For a recording from then, pass `--profile tools/ipad-zh-2026-10.json`.
- `profiles/broadcast-en.json`: the Play! Pokémon YouTube broadcast at 720p, in English. The game feed fills the 1280×720 frame under the overlays (`feed` = the whole frame; for an inset feed, set its rectangle as fractions). It is a spectator view from one player's side: `you` = that player, and "The opposing X" = the other one.
  - **There is no move list.** Turns come from the fixed "Trainers are choosing actions" line. Its detector is `"kind": "strokes"`: a 32×4 text-stroke grid, Pearson-correlated with `profiles/broadcast-en.choose.json`. That template was learned from this video (then with the Swift reader; now `node track.mjs --learn-choose-video <video> --profile broadcast-en`), which labels each 1 fps sample by OCRing the box and matching `labelRegex`. Result: 374 choose frames at r ≥ 0.637 and 1391 others at r ≤ 0.392, so the threshold is 0.514.
  - All 4 plates sit at fixed spots along the bottom on choose screens, and both sides show HP as %. There is no field banner. Ability and item banners appear on both sides: own at the left, opponent at the right.
  - `templates-en.mjs` holds the English templates, collected from this video's OCR. Battle text names the base species ("Floette"), but the catalog only has `Floette-Eternal`. lexicon.mjs therefore adds base-species keys for forms whose base species isn't itself a catalog entry; this has no effect on the iPad run.
  - **Game split**: one splitter for every source (see `splitGames` in `parse.mjs`). A game starts at a leads line ("X sent out A and B!" / "派出了A和B") once the game before it is over: it ended (result or forfeit line), a side has had 4 Pokémon faint, nothing happened for 60 s, or both sides send out leads within 15 s after turns were played. A one-sided double replacement stays in its game. Each game gets its own `match` event (`game`, plus `partial` when the video starts mid-game) and its own turn numbers.
- The generic parse changes help both profiles but leave the iPad log unchanged:
  - After a pivot move (U-turn, Parting Shot, …), the next send-out on that side replaces its user.
  - Intimidate on two mons gives one stat event each.
  - If a mon's only logged HP events are fixed heals and they don't add up to the next plate value, the missing amount is logged as one unknown hit before them (`cause: "unknown"`), so the chain gets solved.

### Broadcast score (floette/window2.ts, 29 min 25 s; 2027 Gdańsk Regional Masters Top 8 A, Jude Lee vs Liam Chatterjee)

```sh
npm run track -- ../floette/window2.ts out-track-floette --truth truth/floette-g2.json --truth truth/floette-g3.json
```

The window holds the end of game 1 (partial: from turn 4 to the forfeit), all of game 2 and all of game 3. The ground truth is `truth/floette-g2.json` (all of game 2) and `truth/floette-g3.json` (turns 0–2 of game 3, where findings.md stops), both from findings.md. Each has a few events marked `added` or `fixed`: banners and Grassy heals findings.md doesn't list, and Whimsicott at 20 % on turn 7 of game 2 (findings.md says 14; the heal message and the plate show 20). Against findings.md alone, the score was 63/67 found and 55 exact for game 2, and 21/22 found and 21 exact for game 3.

| | game 2 (turns 0–7) | game 3 (turns 0–2) |
|---|---|---|
| found | 74 / 77 (96 %) | 25 / 26 (96 %) |
| exact | 67 | 25 |
| false events | 0 | 0 |
| move order | 18/18 | 8/8 |

Every reveal, stat, turn (actives + HP %), switch, mega, move, faint and the end event is exact. All the misses and inexact events are HP:
- **Neutral hits print no message**, so they leave no HP event: Moonblast on Incineroar (game 2 turn 2), Hyper Voice and Dazzling Gleam on Floette and Rillaboom (game 2 turn 4), Dazzling Gleam on Incineroar (game 3 turn 2). Where only one hit is unknown, its value is solved from the plates. With two or more unknown hits (game 2 turns 2–4), only the ends are filled.
- The fix is mid-turn plate reads. The broadcast shows the hit mon's plate during the damage animation. Own plates appear at the choose-screen positions (e.g. Sneasler 29 % / Incineroar 64 % in game 3 turn 2); the opponent's single plate appears further right (Glimmora 94 % in game 2 turn 1). Reading the plate band whenever an HP bar is on it would fill these.

Runtime on this M2: decode + OCR 72 s for 29.4 min of 720p60 (105,900 frames decoded, 7,060 samples at 4 fps). Parse and compare take under 1 s. OCR calls: 2,071 (messages 661; banners 834, gated at 120 stroke pixels, where real banners have 129+; plates 48 reads × 12 = 576).

Not done for the broadcast: player names (own name is in Japanese and reads as junk, opponent's comes from "Liam sent out"), team sheets (shown before each game; they could fill `yourTeam`/`oppSheet`), status/Tailwind/Toxic Spikes as events (matched as templates but not logged), and the game 1 tail has no ground truth.

## Licence

The tracker's own code and documents are under the [PolyForm Noncommercial License 1.0.0](LICENSE.md): you may use, change and share them for any noncommercial purpose, and copies keep the licence and its `Required Notice` line. For commercial use, ask the owner (`nyms0390`).

It does not cover what isn't the tracker's own:

- **Pokémon names, icons and game pictures**, and the game's text in the templates and saved readings. Pokémon and its characters are trademarks of Nintendo, Creatures and GAME FREAK. This project is not affiliated with or endorsed by them.
- **PokéCal**, a separate repository under the same licence. The third-party data in its catalogs keeps its own terms: see its `THIRD_PARTY_NOTICES.md`, which the website publishes too.
- **Third-party parts**: npm packages, the OCR model, ffmpeg and yt-dlp keep their own licences. [desktop/NOTICE.md](desktop/NOTICE.md) lists the main ones the desktop app carries.
