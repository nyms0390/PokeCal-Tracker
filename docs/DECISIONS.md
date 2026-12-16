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
