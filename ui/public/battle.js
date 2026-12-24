import { translatePage } from './language.js';

// Turns the Import page into the Battle page in place, so the window being shared stays shared: a browser ends a share
// when its document goes away. The page's markup is replay.html's own, and its script starts once that is in place.
// Fetched first, so that a page that can't be opened is known before a capture starts.
export async function battlePage() {
  const res = await fetch('./replay.html');
  if (!res.ok) throw new Error(`The Battle page could not be opened (${res.status}).`);
  const page = new DOMParser().parseFromString(await res.text(), 'text/html');
  for (const s of page.querySelectorAll('script')) s.remove();
  return async (id) => {
    // Replaced, not added: Back then leaves the document, and the browser asks first.
    history.replaceState(null, '', `./replay.html?id=${encodeURIComponent(id)}`);
    document.title = page.title;
    document.body.replaceChildren(...page.body.childNodes);
    translatePage();
    await import('./replay.js');
  };
}
