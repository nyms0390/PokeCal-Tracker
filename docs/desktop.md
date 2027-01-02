# Desktop app

Status (2026-12-26): **the macOS build starts and passes its check on the owner's Mac (macOS 27.2, Apple Silicon), also from the `.dmg`; the Windows build passes on GitHub and the Linux build where it is developed.** The macOS build used to end with SIGTRAP a tenth of a second after launch: the é of "PokéCal" was one character in `CFBundleName` and two in the helper programs' file names, and Electron compares the two byte for byte before it starts a helper. `desktop/builder.config.mjs` now writes the name as the files have it. The fixed macOS build has not run on GitHub's machine. Nobody has used a build by hand yet. Nothing is published, signed with a certificate or decided about price.

## What it is

The tracker as people can install it without Node, ffmpeg or yt-dlp: one window on the same two pages `npm start` serves (Import and Battle), with every import way the pages have (a video file, a YouTube link, a saved turn log or OCR file, a capture device such as OBS Virtual Camera or a capture card, the whole screen, a shared window). The pages, the server, the readers, the parser and the review are the repository's files, unchanged; `desktop/` only wraps them.

| File | What it does |
| --- | --- |
| `desktop/main.mjs` | The Electron window. Starts the server as a process of its own, asks which window to share (a browser's picker has no equal in an app), asks before a window that feeds a live capture is closed, sends links to other sites to the browser. |
| `desktop/float.mjs`, `desktop/preload.cjs` | The overlay over the game's own window: the see-through window the Battle page opens and draws in (`ui/public/overlay.js`, `ui/public/floating.html`), kept on the game's box. The preload is how the page asks for it; a browser has none, so the button is not there. |
| `desktop/game-window.mjs` | Where the shared window is on the screen. Electron does not say, so a program of the system's own prints every window's id and place about six times a second while the overlay floats (macOS `osascript`, Windows `powershell`, Linux `xprop` and `xwininfo`); no names, no pictures, no permission asked for. A picture as large as a screen whose share names no window is taken for the whole screen and gets no overlay, a game window in full screen on macOS included: Fill screen is for that. |
| `desktop/serve.mjs` | `ui/server.mjs` as the app runs it: says which port it took, ends its reads and captures when the app asks or is gone. |
| `desktop/paths.mjs` | Where the carried tools are and how the server is told (PATH, `POKECAL_MODELS`, `POKECAL_ICONS`, the yt-dlp command). |
| `desktop/binaries.mjs` | Which builds of ffmpeg, ffprobe and yt-dlp are carried, each by its SHA-256. |
| `desktop/stage.mjs`, `desktop/builder.config.mjs` | Lay the app out (`desktop/build/`) and wrap it with electron-builder (`desktop/dist/`). |
| `desktop/check.mjs` | Starts a built app and tries it: window, capture list, a video read to the end, yt-dlp. |
| `desktop/texts.mjs` | The few sentences the app says outside the pages, in English and Traditional Chinese. |

How it runs: the window's program is also Node when started with `ELECTRON_RUN_AS_NODE=1`. The server and every reader it starts (`process.execPath`) run that way, so no Node is carried twice, and yt-dlp uses the same program as the JavaScript runtime YouTube needs. Battles are kept in the app's data folder (`sessions/` under `~/Library/Application Support/PokéCal Tracker`, `%APPDATA%\PokéCal Tracker`), its log in `logs/tracker.log` there. The pages are served on port 41730 (any free port when that one is taken; what the pages remember is kept by address, so it is lost for that run).

## Build

```sh
cd desktop
npm ci             # Electron, electron-builder, Playwright's driver (not the tracker's packages)
npm run dist       # lays out desktop/build, wraps it into desktop/dist for this machine's system
node check.mjs     # starts the built app and tries it; --video <file> --profile <name> --turns <n> reads a real video
npm start          # the window on the repository as it is, with the ffmpeg and yt-dlp on the PATH
```

A build is for the system it runs on: macOS on Apple Silicon (`darwin-arm64`), Windows on x64 (`win32-x64`), and Linux x64 for trying it where it is developed. ONNX Runtime has no library for Intel Macs, so there is no Intel Mac build.

## Size (Linux build, 2026-12-26)

563 MB unpacked: Electron 250 MB, ffmpeg + ffprobe + yt-dlp 192 MB, ONNX Runtime 47 MB, the model 21 MB, PokéCal's catalogs 20 MB, the icons 16 MB. The installers (2026-12-26): macOS `.dmg` 257 MB, Windows installer 237 MB.

## What is carried, and its terms

`desktop/NOTICE.md` goes into the app with the licence texts. Two things to settle before the app is handed to anyone:

- **ffmpeg.** The carried builds are GPL builds (they hold x264, which the kept picture of a live run is encoded with). Handing them out asks for the licence text (carried) and a pointer to the source (in the notice). The macOS build's own description says `--enable-nonfree`, which by ffmpeg's rules makes that file not redistributable, though it names no non-free library. Before a public release the macOS ffmpeg has to be another build, or one built here.
- **The Pokémon icons** are the game's own pictures. From the repository they are downloaded by each user; in the app they would be handed out with it.

## Not decided (the owner's)

- Whether the app is free (he called the web version free).
- Signing. Unsigned, macOS says the app "cannot be opened" until it is allowed in System Settings (or `xattr -cr`), and Windows SmartScreen warns. An Apple Developer account and a Windows certificate cost money every year.
- Where the app is offered for download.
- An app icon; the build has Electron's.

## Known, not fixed

- **Windows: a console window may come up for each ffmpeg, ffprobe and yt-dlp run.** The app has no terminal, and the tracker starts those programs without asking Windows to hide their window. Not seen (the check cannot see windows); the fix is `windowsHide: true` where the tracker starts them, which changes files this branch leaves alone.
- A failed read can say "The terminal running the app shows its last output"; in the app that is `logs/tracker.log`.
- A server that has not ended 65 s after it was asked is ended alone; on Windows a reader it started could stay.

## Not tried

- The floating overlay with a real shared game window. On the owner's Mac (macOS 27.2.1, main display) and on Linux it stood exactly on a stand-in window, followed it, and went away when that was minimized, covered or closed. Open: a second display, Windows (only the listing of windows runs there, on GitHub), on macOS whether the window is told right by its picture's shape (a pick in the system's own list names none), and the × under the pointer.
- The Windows app opened by a person; the Windows installer itself (the check starts the unpacked app).
- A YouTube download from the built app (the check sees yt-dlp start and find ffmpeg and its JavaScript runtime).
- A capture device, and sharing a window on macOS and Windows. On Linux under a virtual screen the list comes up every time and closing it is taken as a closed picker; a pick gave the page its picture in 4 of 6 tries, the others failing inside the virtual screen's capture.
- The question before closing a window that feeds a live capture.
