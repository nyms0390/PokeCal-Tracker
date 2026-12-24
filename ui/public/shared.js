// What both pages use: element helpers, the status line, and calls to ui/server.mjs.
import { onLocaleChange, t, told } from './i18n.mjs';

export const $ = (sel) => document.querySelector(sel);
export const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null));
  return node;
};
// say('Copying {name}…', { name }): a text of the page. say(error) and say(text) also take what the server wrote.
// Kept in English, so that it changes with the language.
let line = () => '';
function showLine() {
  // Looked up each time: Import can turn into the Battle page (battle.js), which has its own line.
  const statusLine = $('[data-status]'), text = line();
  statusLine.textContent = text; statusLine.hidden = !text;
}
export function say(what, params) {
  const text = what instanceof Error ? what.message : what ?? '';
  line = () => (params ? t(text, params) : told(text));
  showLine();
}
onLocaleChange(showLine);

export async function api(path, options) {
  const res = await fetch(path, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error ?? `The tracker app answered ${res.status}.`), { status: res.status });
  return data;
}

// Seconds as m:ss; nothing for an event with no time.
export const clock = (s) => (typeof s === 'number' ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '');
