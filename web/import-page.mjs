// The Import page as the website shows it: only what a browser can do by itself. The page and its script are the app's
// own; this hides the parts that need a program on the computer and corrects the words around them, before the page's
// script and the language switch run. Start live leads; opening a saved battle is one quiet line at the card's foot,
// because such a file only comes from Save on the Battle page or from the desktop app (the owner, 2026-12-26: "Those
// could only be created by our site."). Each text has its Chinese in ui/locales/zh-tw.mjs, like every text of the pages.
export const TEXTS = {
  live: 'Reads a window, a tab or a screen you share while you play. You pick which next.',
  app: 'Video files, YouTube links and OBS need the desktop app.',
  saved: 'Have a battle saved from this site or the desktop app?',
  open: 'Open the file',
  dropIt: 'or drop it here.',
  kept: 'Battles are kept in this browser, on this device. Nothing is uploaded.',
  beta: 'Beta. Works best in Chrome on a computer. Safari and Firefox are untested.',
};
// The card with one column: the button at the left with its explanation beside it, the line for a saved file under a
// hairline. A file dragged over the card lights the whole card, as the drop zone did.
const STYLE = `
.add.solo { grid-template-columns: minmax(0, 1fr); gap: 16px; }
.add.solo .or { padding: 0; border: 0; }
.add.solo [data-live-offer] { display: grid; grid-template-columns: minmax(230px, 280px) minmax(0, 1fr); gap: 20px; align-items: center; }
.add.solo [data-live-offer] .about { display: flex; flex-direction: column; gap: 4px; }
.add.solo [data-live-form] { max-width: 420px; }
.add.solo .from-app { border-top: 1px solid var(--line); padding-top: 14px; }
.add.solo .from-app button.link { display: inline; font-size: inherit; color: inherit; }
.add.solo.over { border-color: var(--accent); background: var(--surface-tint); }
@media (max-width: 900px) { .add.solo [data-live-offer] { grid-template-columns: minmax(0, 1fr); gap: 10px; } }
`;
// A path, a link and how a video is read: the desktop app's part.
const NOT_HERE = ['[data-source-line]', '[data-read]', '[data-link-part]', '.reading', '[data-video-profile]'];

export function webImportPage(document) {
  const form = document.querySelector('[data-source-form]');
  if (!form) return; // another page
  for (const sel of NOT_HERE) for (const node of document.querySelectorAll(sel)) node.hidden = true;
  const make = (tag, className, text) => { const n = Object.assign(document.createElement(tag), { className, textContent: text }); n.setAttribute('data-t', ''); return n; };
  const note = (text) => make('p', 'supporting', text);
  const card = document.querySelector('[data-sources]'), offer = card.querySelector('[data-live-offer]');
  document.head.append(Object.assign(document.createElement('style'), { textContent: STYLE }));
  // The form stays in the page, out of sight: the page's script reads its parts, and the file input lives in it.
  form.hidden = true;
  card.classList.add('solo');
  card.setAttribute('aria-labelledby', 'live-open');
  offer.querySelector('[data-live-open]').id = 'live-open';
  const said = offer.querySelector('.supporting');
  said.textContent = TEXTS.live;
  const about = Object.assign(document.createElement('div'), { className: 'about' });
  said.replaceWith(about);
  about.append(said, note(TEXTS.app));
  // The whole card takes a dropped file: the page's script listens on whatever carries data-drop.
  form.querySelector('[data-drop]').removeAttribute('data-drop');
  card.setAttribute('data-drop', '');
  const open = make('button', 'link', TEXTS.open);
  open.type = 'button';
  open.addEventListener('click', () => document.querySelector('[data-file-input]').click());
  const line = Object.assign(document.createElement('p'), { className: 'supporting from-app' });
  line.append(make('span', '', TEXTS.saved), ' ', open, ' ', make('span', '', TEXTS.dropIt)); // real spaces: the line is also read aloud and copied
  card.append(line);
  // The beta note stands last (the owner's pick of a sketch, 2026-12-26; a link to report a problem comes later).
  card.after(note(TEXTS.kept), note(TEXTS.beta));
}
