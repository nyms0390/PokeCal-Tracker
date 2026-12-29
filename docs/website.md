# The website (`web/`)

A static site with no server: the visitor's own browser does the reading. It is the app's own code, built for the browser. `npm start` and the desktop app are not changed by it.

```sh
npm run build:site   # writes site/ (git-ignored); downloads the OCR model once, like npm run models
npm run site         # serves site/ on http://127.0.0.1:4174 with the headers of web/_headers
node web/build.mjs out-dir --no-model   # another folder, without the 21 MB model (what the test does)
```

## What it does, and what it leaves to the desktop app

| On the website | Desktop app only |
| --- | --- |
| A battle saved as a file with Save on the Battle page, here or in the desktop app ("Open the file", or drop it on the card) | A video file, a path on the computer |
| The Battle page: steps, corrections, split and join, Their sets, pasted teams | A YouTube link |
| Live reading of a window, a tab or a screen the visitor shares | OBS Virtual Camera, capture cards |

Battles are kept in the browser (IndexedDB), on that device. Nothing is uploaded: there is nothing to upload to.

A browser can close its store under an open page (the site's data was cleared, its storage was restarted). A change that could not be written for any reason but a full store is tried once more on a new connection. One that still fails is said on the page with the browser's own name for the reason, and an import that could not be kept is taken back, so it does not stand in the way of a smaller one.

## How it is built

- **The pages are the app's, untouched.** `web/build.mjs` copies what `ui/server.mjs` serves (its `STATIC` list) and puts one script in front of each page's own: `web/web.js`. It sends the page's `fetch('/api/…')` calls to a worker instead of a server. `web/import-page.mjs` hides the parts of Import that need a program on the computer (the owner's pick: sketch A, same layout as the app).
- **The app runs in that worker** (`web/app.worker.js`, `web/app.mjs`): `createApp` from `ui/server.mjs`, bundled by esbuild with stand-ins for Node's modules (`web/node/`: `fs` in memory with `/sessions` saved to IndexedDB, `http`, `child_process`, `path`, `stream`, `zlib`, …). Only what the tracker uses is there.
- **"Processes"**: `live.mjs` is bundled as a script and runs inside the app's worker with a `process` of its own. `parse.mjs` runs in a worker of its own (`web/parser.mjs`, `web/parser.worker.js`): the app's worker also takes the shared window's pictures, and a capture's parse, every 2 s, takes seconds once it holds a few games. Their sets (`ui/review-worker.mjs`) has one too (`web/review.worker.js`), for the same reason. The reader (`track.mjs`) and the game finder (`reader/locate-worker.mjs`) run in workers of their own (`web/reader.worker.js`, `web/locate.worker.js`). ffmpeg's part, pictures of the shared window at the asked size and rate, is `web/pictures.mjs`.
- **OCR** is the same model on `onnxruntime-web` (WASM) through `web/ort.mjs`. Two or more threads need the page to be cross-origin isolated: `web/_headers` asks for that on Cloudflare Pages, `web/serve.mjs` sends the same. Without them, and in a browser that does not know `credentialless` (Safari), it reads with one thread.
- **Pokémon icons** for the matcher are fetched by the visitor's browser from the same public source `npm run icons` uses, and kept in its IndexedDB. The site hosts none.
- **Texts**: what the website says of its own is in `web/import-page.mjs` and `web/app-texts.mjs`, with its Chinese in `ui/locales/zh-tw.mjs` like every other text.

## Limits

- **Leaving the Battle page in the middle of a capture** ends the reading with the page (the page asks first, as in the app). What was read until the last save, a few seconds before, is kept; the last parse may be missing from the battle.
- **Leaving during the import of an OCR file** can leave it in the list as "Stopped before it finished.", to be deleted there.
- **A capture belongs to the tab that started it.** Another tab shows that battle as a saved one.
- **Speed.** WebAssembly reads a line about three times slower than the app (40 ms against 14 ms in the sandbox). So the game finder, which the app asks every 5 s during a capture, is answered once a minute here once the capture's screen was read (`web/looks.mjs`), and works on one thread. A window that is moved or resized during a capture is followed that much later.
- **Nothing to look at when something goes wrong**: there is no terminal. The last 300 lines the reader and the parser wrote, with how many threads the browser gave the reading and how long a line takes, are at `/api/web/said`; in the browser's console: `await (await fetch('/api/web/said')).json()`.

## Publishing (Cloudflare)

The repository is connected in Cloudflare as a Worker named `pokecal-tracker` (Workers & Pages, the Worker's Settings, Build). `wrangler.jsonc` says the Worker is the files of `site/` and no script. It also names the build (`npm run build:site`), which `npx wrangler deploy`, Cloudflare's default deploy command, runs first: nothing has to be set in the Worker's build settings. Node comes from `.node-version`. A push to the production branch publishes; other branches are built as previews. `site/_headers` is applied to the files. The largest files (model 21 MB, ONNX runtime 15 MB) are under the 25 MiB a file Cloudflare allows.

Connected as a Pages project instead, the same build command with output directory `site` does it, and `wrangler.jsonc` is not used.

## Checked, and not

`test/website.test.js` builds the site and runs its app in Node against the real `createApp`: the same answers for saved files, Their sets, corrections, names; battles survive a reopen. In Chromium (headless, this repository's sandbox): Import and Battle with a saved file, English and Chinese; the game found in a shared picture with the same answer as the app on five pictures; a live run on kept iPad pictures drawn to a canvas in place of a shared window.

That live run, at one picture a second, gave the battle the app reads from the same pictures (leads, both megas, both moves with their HP, the switch, the terrain, the end) and stopped in under a second. On a first visit the reader takes about half a minute to start (it downloads the model and 848 icons, kept afterwards), and what is on screen in that time is not read: in the run that was the team preview.

The import failures of review M-20261227-01 ("storage is full or switched off") were made to happen in Chromium in two ways: the site's data cleared while the page is open, after which every import failed until the page was loaded again, and a store with too little room, where one file too large also kept later small ones out. Which of them the reviewer's browser had is not known. A browser that refuses to share, and one that never shows its picker, were tried with a stand-in for the browser's call.

Not checked: a real shared window, a real laptop's speed, Safari and Firefox, the site on Cloudflare. In the 4-core sandbox the browser reads 2.3 to 2.8 samples a second where the app reads 4, so a screen that is up for under a second can be missed there.
