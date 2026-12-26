// The Import page as the website shows it (the owner's pick, 2026-12-26: "A: same layout as the app"): only what a
// browser can do by itself. The page and its script are the app's own; this hides the parts that need a program on
// the computer and corrects the words around them, before the page's script and the language switch run.
// Each text has its Chinese in ui/locales/zh-tw.mjs, like every text of the pages.
export const TEXTS = {
  drop: 'Drop a saved turn log or an OCR file here',
  live: 'Reads a window, a tab or a screen you share while you play. You pick which next.',
  app: 'Video files, YouTube links and OBS need the desktop app.',
  kept: 'Battles are kept in this browser, on this device. Nothing is uploaded.',
  beta: 'Beta. Works best in Chrome on a computer. Safari and Firefox are untested.',
};
// A path, a link and how a video is read: the desktop app's part.
const NOT_HERE = ['[data-source-line]', '[data-read]', '[data-link-part]', '.reading', '[data-video-profile]'];

export function webImportPage(document) {
  const form = document.querySelector('[data-source-form]');
  if (!form) return; // another page
  for (const sel of NOT_HERE) for (const node of document.querySelectorAll(sel)) node.hidden = true;
  const note = (text) => { const p = Object.assign(document.createElement('p'), { className: 'supporting', textContent: text }); p.setAttribute('data-t', ''); return p; };
  const hint = form.querySelector('label.hint');
  hint.textContent = TEXTS.drop;
  hint.setAttribute('for', 'file-input');
  document.querySelector('[data-live-offer] .supporting').textContent = TEXTS.live;
  form.append(note(TEXTS.app));
  // The beta note stands last (the owner's pick of a sketch, 2026-12-26; a link to report a problem comes later).
  document.querySelector('[data-sources]').after(note(TEXTS.kept), note(TEXTS.beta));
}
