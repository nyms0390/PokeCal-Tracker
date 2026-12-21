# Decisions

The owner's decisions for the tracker, newest last. Decisions made before the split from PokéCal (2026-12-15) are in PokéCal's `docs/DECISIONS.md` ("Scope and product", 2026-10-30, and the split itself).

## Cross-platform, open OCR model (2026-12-16)

The tracker must run on Windows, Linux and macOS, not only on the Mac.

- **OCR**: replace Apple Vision with an open, light model that runs on CPU. The plan is the PP-OCRv5 mobile recogniser through ONNX Runtime (as RapidOCR packages it), or another model that fits. The crops are fixed boxes (message line, HP plates, banners), so the recogniser alone should do, without the text detector. It must read Traditional Chinese and English.
- **Capture**: replace the Swift frame picking with something portable (ffmpeg plus Node or Python) for files, and a portable live input (OBS Virtual Camera or another capture device).
- **Unchanged**: the parser, the turn-log format and `review.mjs`.
- **Accuracy must not drop**: the new reader is scored against the Apple Vision results on the saved fixtures and the hand-checked truth files before switching over.
- **Speed**: real time on an ordinary laptop with no GPU, at least 3 to 4 frames per second.
- **Priorities** after the port: (1) reliable tournament broadcast reading (team sheets, player names, mid-turn HP, skipping highlight replays); (2) an after-match review that says which opponent spreads and items fit the observed damage, Speed order and HP changes; (3) the owner's iPad screen (2360×1640, zh-TW UI).
- **Process**: work on a branch and open a draft PR; the owner merges; never push to `main`. Recordings, frame dumps, `out*/` folders and downloaded model files stay out of git.
- **Clean room**: don't copy, decompile or imitate the proprietary "Pokemon Champions Battle Logger" app; its license forbids it.

## Node reader, no Swift reader (2026-12-16)

- The portable reader is written in Node with `onnxruntime-node`, not Python with `rapidocr`: one runtime for the whole tracker. If the Node decode reads worse than RapidOCR's pipeline on our crops, we revisit.
- The Swift reader (`fasttrack.swift`, `ocr.swift`, `run-fast.sh`, `run-live.sh`, `run.sh`, `frames.sh`) is not needed after the switch; the owner left the timing to Claude. It stays until the new reader has been scored against it on the videos, because the comparison needs it, and is then deleted.
- No Windows laptop is available: speed is measured on the Mac (CPU only) and on a Linux machine with 4 cores and no GPU.
- The iPad recording `1030_2005.mov` may be deleted. The iPad side is compared on the 14 full frames kept in the trial folder (`ladder-1/key-frames`); the next iPad recording is kept for an end-to-end score.

## Swift reader removed (2026-12-16)

The owner left the timing to Claude. Removed once the portable reader matched Apple Vision end to end on the Gdańsk broadcast (game 2 76/77 found, 67 exact; game 3 26/26, 25 exact: the same as Vision) and held up on a second broadcast (`match.mp4`, the Baltimore final, no truth file: the same 135 events as the Swift reader after one false choose sample of Swift's, plus game 2, which the Swift run lost; one short message missed before a camera cut) and live at real speed (game 3: 26/26, median delay 1.4 s). Not yet tested at the time: a real capture device, a slower laptop, a full iPad recording. The Swift code stays in the git history.

## Checks on GitHub (2026-12-17)

The owner asked for automatic checks on pull requests. `.github/workflows/ci.yml` runs `npm install` and `npm test` on Linux and Windows for every pull request and every push to `main`. It needs no secrets, because PokéCal is public. The checks can't be made required: rulesets need GitHub Pro for a private repository. They show a ✓ or ✗ on each PR without blocking a merge. Video, OCR-model and live tests stay on the Mac, where the videos are.

## Fix every gap in the template audit (2026-12-17)

The owner had Muse audit the message templates against main-series battle text and seven Champions videos (workhub M-20261217-03: 135 English rows, about 200 Chinese rows, 6 bugs in the existing templates) after the Las Vegas final showed unrecognised lines (M-20261217-02). The owner chose to fix everything in the audit, not only the top ten. Lines that only Showdown or the main series show (not yet seen in Champions) are added with wide patterns and kept even if unseen. Where a line fits a field the turn log already has (`turn.field.tailwind`, `turn.field.screens`, `turn.active.status`, `hp` causes, item and ability `reveal`s) the parser fills it; other recognised lines log no event yet. The one addition to the format is `draw: true` on `end`.

## One game splitter for every source (2026-12-18)

After the fix for review finding R-20261218-02 (a one-sided double replacement split a game), the owner asked for the game split to be more general and redesigned. The profile flag `splitGames` is gone: iPad sessions, live captures and broadcasts use the same rule in `parse.mjs`. A leads line starts a new game only once the game before it is over: a result or forfeit line, a side with 4 fainted Pokémon, 60 s with no battle message or choose screen, or both sides sending out leads within 15 s after turns were played (unless each side has lost exactly two, both in the last turn: a double replacement on both sides). A game's frames run from 5 s before its leads (from just after the previous game's end when the source shows a team preview) to just after its last end line. All saved turn logs are unchanged. A game with no end line stops just after its last battle message, so result and menu screens don't add a turn. A fifth signal (all four HP plates full at the first choose screen after a leads line) was tried and removed at the owner's request: after a double-protect turn 1, all four can still be at full HP mid-game. Command-line `--split`/`--join` options were also tried and removed at the owner's request; fixing a split by hand is left to a review UI, planned separately. Known gap: an iPad session with its result lines missing merges its matches, because the iPad view shows only the opponent's leads line.

## Tracker app: two pages, Import and Replay (2026-12-20)

After PR 8's known gap (an iPad session whose result lines were missed merges its matches), the owner asked on 2026-12-18 for a UI to see and fix game splits, then widened it ("I need a UI system for every functionality, not just cmd") and had the `--split`/`--join` command-line options removed from PR 8. A first design with six screens (sessions, read, live, session, review, checks) was sketched and rejected on 2026-12-20 ("none of these are needed"). The owner's shape instead:

- **Page 1, Import**: any kind of source in, a turn log out.
- **Page 2, Replay**: the record rebuilt visually, with play, pause and stepping back, and an Edit button for corrections. Splitting and joining games by hand live here.
- **Live mode**: assist information (Speed order, spread guessing, damage) drawn on top of the video source. Live capture starts from Import; the assist shows on the Replay page.
- **Style**: aligned with PokéCal's design.

The owner approved the sketches ("Seems reasonable. Let's build that."). A browser page served by a local Node script comes first; a desktop window around the same page was discussed and left open. Design and build state: [ui.md](ui.md).

## Corrections are saved in the turn log (2026-12-20)

The owner asked for step 2 of the tracker app ("Move on to step2 with the mentioned pre-rework"): the rework from review M-20261220-01 first, then corrections on Replay as sketched. A correction rewrites the session's `turn-log.jsonl` and marks the changed or added step `src: "manual"`, `conf: "sure"`; the format already allows both, so it does not change. The log from before the first correction is kept as `turn-log.original.jsonl` and "Undo all corrections" brings it back. Splitting and joining games by hand ("Start a new game here", "Join with previous game") is done the same way, by adding or removing a `match` line. The owner also had bench HP added to Replay on the same day ("Yes, show the bench HP."). Details: [ui.md](ui.md).

## Nicknames: species in the events, the nickname on the game line (2026-12-20)

Review M-20261220-03 found nicknames in 22 of 45 named events of a real zh-TW log. The game shows the nickname in battle text and on the HP plates, and neither says the species. The owner: "We need to somehow deal with nicknames", then "we might need some kind of sprite recognition, not just OCR".

- The reader takes the species from the one message that states it, the Mega Evolution line ("X超級進化成了超級<form>！", "X has Mega Evolved into Mega <form>!"), and for the player's own side from a team paste given with `--team` (`parse.mjs`, `run-track.mjs`), whose header `Nickname (Species) @ Item` names it. That name is then logged under the species, before and after the line, and the game's `match` line gets `nicknames: { side: { nickname: species } }`. This is the only addition to the turn-log format.
- A known nickname wins over the catalog: a Pokémon nicknamed with another species' name is logged as what its Mega line or the paste says (M-20261221-01). Two Pokémon on one side showing the same name, one of them by nickname, cannot be told apart from text.
- A nickname is matched as written. One a glyph away may be another Pokémon, so a misread nickname stays in the log as read.
- A nickname learned in one game is used in the recording's other games only where that side's player name was read and is the same, and not where two such games give it to different species. A player who changes team between games and reuses a nickname for another species, with only one of the two identified, is not caught.
- `review.mjs` reads the same paste header for your side, lists under "Not identified" every name it could not check with the number of readings, and says when the log was read without the team.
- A nickname that nothing in the text identifies is still logged as read. The owner's screenshots (2026-12-20) show a picture on every HP plate and, on the team select screen, each nickname beside its picture; the game's icons are its own art (pose and shiny colours differ from public renders). Reading those pictures is the planned way to settle the rest, with naming by hand in the app as the fallback. Neither is built, and the app has no team input yet.

## Pokémon are identified by their icon, matched against the game's own sprites (2026-12-21)

Nicknames hide the species in every text the game shows (review M-20261220-03). The owner: "I think we might need some kind of sprite recognition, not just OCR", then "Can you find the exact same set of icons for recognition?" and, once one was found, "Yeah build the matcher".

- The game draws one icon per Pokémon on each HP plate and on the team select screen (own six beside their nicknames, the opponent's six with no text). The icons are the game's own art; public HOME renders differ in pose.
- The sprite set is `KevinToodlepoot/pokemon-champions-sprites` (a public collection that says it is sourced from Bulbapedia): 120×120, normal and shiny, Megas included, named by Showdown name. 379 of the 390 names in PokéCal's Champions catalog have a sprite under their own name; the other 11 are forms the set names differently or lacks. It is read at one fixed commit, downloaded into the user cache folder by `npm run icons`, and never committed.
- `reader/icons.mjs` compares a frame with every sprite at the place and size the screen draws the icon, and reports a match only when it is close and clearly ahead of the next species. On the owner's ten 1280×720 screenshots: 52 of 56 icon places read, none wrong; the four left unread were two plates under a caption and two that were fading in. About 50 ms per icon on one CPU core. The same pictures scaled to 854×480, 1366×768 and 1920×1080 read 52 or 53, none wrong; at 640×360 they read 47, none wrong.
- Some forms share one picture (the three Tatsugiri Megas; Latias-Mega and Latios-Mega differ by almost nothing): the matcher then names the group (`alike`). Normal or shiny is reported only when the two sprites fit clearly differently. A form with no sprite of its own (Maushold-Four, Meowstic-F, Indeedee-F and eight more) can only be read as a sibling form or not at all: whatever uses the matcher has to allow for that.
- Built so far: the matcher, the download, the 16:9 player-view layout, and `tools/icon-check.mjs` for still frames. Not built: calling it from `track.mjs`, writing icons into `ocr.jsonl`, and using them in `parse.mjs` (both formats need the owner's OK). The player view has no reader profile yet (M-20261217-02) and the iPad screen's icon places are not measured.

## The reader writes the icons it sees; the parser names nicknamed Pokémon by them (2026-12-21)

After the matcher was merged the owner was asked whether to connect it for the player view, with the note that this adds the icons to `ocr.jsonl`. The owner: "Connect it to the reader."

- **`ocr.jsonl` addition.** A line can carry `icons`: `{ "opp_left": { "species", "shiny", "score", "margin", "alike"? }, … }`, the confident matches only. Plate places (`opp_left`, `opp_right`, `you_left`, `you_right`) are looked at on the samples that read the plates, the opponent's six on the team select screen (`preview_opp_1…6`) on the samples that read its list; the own six are not looked at until the own team list is parsed. A profile opts in with `"icons": "<layout of reader/icons.mjs>"`; a profile without it, a reader run with `--no-icons`, or a machine that cannot download the sprites writes lines as before. `track.mjs` downloads the sprites on first use, like the models.
- **Parser.** A nickname is only needed to read the battle text, so a text on a plate becomes a nickname when the battle text calls a Pokémon by exactly that name and the plate's icon shows the same Pokémon on at least 80% of the samples that have both that text and a confident icon (one such sample is enough: the battle text has to say the name too). This joins the Mega line and the team paste as a source of `nicknames`; the two text sources win where they differ. Not taken from icons: the icon's own species name, misread or not, and a text that is exactly another species' name (one wrong icon would rename a correctly read Pokémon; a Pokémon nicknamed with another species' name still needs its Mega line or the paste). An icon of a Mega or of a form names the Pokémon as the game's text does (the base species: Basculegion for Basculegion-F). An icon that could be several Pokémon (`alike`) is not used. A plate whose name is unread, or only resembles a species, is named by its icon for that turn. `oppPreview` on the `match` line is filled from the opponent's team select icons, within the reader's existing limit: the team select screen is read only before a recording's first choose screen, so only the first game can get it, and a slot not read with confidence on two samples is left out of the list. The turn-log format does not change.
- **Anything else over a plate** (a video caption, a misread name) is not a nickname, because no battle line calls a Pokémon by it; the icon still names the plate.
- **Sprites.** A download that was cut off is finished before the reader matches against the folder: `.complete` holds the sprite commit and the number of catalog names it covered, and a folder without a matching one is downloaded again (files already there are kept). Offline with such a folder, the reader reads without icons and says so.
- **Live.** A live run looks at the plate icons once per choose screen instead of on each of its three plate reads, because matching four icons (0.2 to 0.5 s) is longer than a sample's slot at 4 per second. Not tried on a live capture.
- **Cost.** Matching runs in the reader's frame loop: about 0.2 to 0.3 s for the four plates of a sample, at most three samples per choose screen, and about 1 s for a team select sample. Not measured on a live capture.
- **Left as is.** Two Pokémon on one side showing the same nickname are still one name to the parser (as decided for nicknames on 2026-12-20).
- **Player view profile** `player-zh` (16:9, zh-TW, the first profile with an icon layout): plates, the COMMAND label used as the choose detector, the team select boxes and the icon places come from the owner's ten 1280×720 screenshots; the choose template was learned from those ten frames only. Its message boxes are the iPad boxes scaled to this screen, because none of the screenshots shows battle text: I could not check them. The reviewer then read two real player-view videos with the profile (M-20261221-03): 58 sentences with 4 unmatched and 41 events on a 340 s span of the screenshots' video, all four nicknames named by their icons and the opponent's six filled; 38 events on a second video through the app. So the boxes work on those two videos; they are still not measured against a frame. Auto-picking keeps reading a 16:9 picture as `broadcast-en`; the player view is chosen by name (`--profile player-zh`, or the Import page's screen list).
- **Not done.** The own team on the team select screen (nickname and item beside each icon) is not parsed for this profile, so `yourTeam` stays empty there; the Mega state and shiny colouring the icons show are written by the reader and not used; the iPad profile has no icon layout (its icon places are unmeasured).
