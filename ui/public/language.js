// The language switch in the header, and the words that stand in the pages' own HTML: an element with data-t holds one
// text, and data-t-attr names the attributes to translate. What a script draws, it draws again itself (onLocaleChange).
// Changed in place, never by loading the page again: that would end a window being shared.
import { firstLocale, getLocale, onLocaleChange, setLocale, t, useNames } from './i18n.mjs';

const STORED = 'pokecal-tracker.locale';
const stored = () => { try { return localStorage.getItem(STORED); } catch { return null; } };

// The Chinese names of Pokémon, moves and so on, asked for once. Without them names stay English.
let named = false;
export async function knowNames() {
  if (named) return;
  try {
    const res = await fetch('/api/names');
    if (res.ok) { useNames(await res.json()); named = true; }
  } catch { /* the app is not there: the page's own requests say so */ }
}

const english = new WeakMap(); // element -> the English its HTML came with, by attribute ('' for its text)
export function translatePage() {
  document.documentElement.lang = getLocale();
  const first = (node, key, value) => {
    if (!english.has(node)) english.set(node, {});
    return (english.get(node)[key] ??= value);
  };
  for (const node of document.querySelectorAll('[data-t]')) node.textContent = t(first(node, '', node.textContent));
  for (const node of document.querySelectorAll('[data-t-attr]')) {
    for (const name of node.dataset.tAttr.split(' ')) node.setAttribute(name, t(first(node, name, node.getAttribute(name))));
  }
  for (const s of document.querySelectorAll('[data-language]')) { s.value = getLocale(); s.onchange = () => choose(s.value); }
}

let chosen; // the latest choice: one made while the names are still coming wins
async function choose(locale) {
  chosen = locale;
  try { localStorage.setItem(STORED, locale); } catch { /* storage is off: the choice lasts as long as the page */ }
  if (locale !== 'en') await knowNames();
  if (chosen === locale) setLocale(locale);
}

onLocaleChange(translatePage);
// The page's own words are there at once. The names come from the app, which on the website first has to start: a page
// that waited for them stood in English, and its buttons did nothing (review M-20261227-01).
const first = firstLocale(stored(), navigator.languages);
setLocale(first);
translatePage();
// For what is drawn around names: settled once they are here, or could not be had.
export const namesAsked = first === 'en' ? Promise.resolve() : knowNames();
