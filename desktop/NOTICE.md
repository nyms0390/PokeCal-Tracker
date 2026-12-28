# What PokéCal Tracker carries, and under which terms

| Part | From | Terms |
| --- | --- | --- |
| ffmpeg, ffprobe | Static builds republished by the ffmpeg-static project (github.com/eugeneware/ffmpeg-static, release b6.1.1); source at ffmpeg.org | GNU GPL, see `ffmpeg-LICENSE` and `ffmpeg-README` in this folder |
| yt-dlp | github.com/yt-dlp/yt-dlp, release 2026.12.12 | The Unlicense; the licences of the libraries inside it are listed in its repository (`THIRD_PARTY_LICENSES.txt`) |
| OCR model (PP-OCRv6 small recogniser) and its dictionary | PaddleOCR, as exported by RapidOCR | Apache License 2.0 |
| ONNX Runtime | github.com/microsoft/onnxruntime | MIT License |
| Electron | github.com/electron/electron | MIT License; Chromium's licences are in `LICENSES.chromium.html` beside the app |
| Pokémon icons | github.com/KevinToodlepoot/pokemon-champions-sprites at the commit `reader/icons.mjs` names | The pictures are the game's own. Pokémon and its characters are trademarks of Nintendo, Creatures and GAME FREAK; this app is not affiliated with them |
| PokéCal's engine and catalogs | github.com/nyms0390/Poke-Cal | PolyForm Noncommercial License 1.0.0, see `LICENSE.md` in the app's `node_modules/pokecal` folder; the notices for the catalogs' third-party data are in `THIRD_PARTY_NOTICES.md` there |

ffmpeg and yt-dlp are separate programs that the app starts; they are not linked into it.
