// The two languages of the pages: English, and Traditional Chinese (ui/locales/zh-tw.mjs). The English words are the
// keys, so the code reads as the English page does, and a text without a translation shows in English.
//   t('{n} s behind', { n })       a text of the page
//   told('No file at /x.mp4.')     a sentence the server wrote, in English, with its values already in it
//   nameOf('move', 'Protect')      a Pokémon, move, item or ability, a type or a nature; logs keep the English name
//   englishOf('move', '守住')       back to what a log holds
// Pure, so the pages and the tests share it; ui/public/language.js holds what needs a page.
import { MESSAGES, TOLD } from './locales/zh-tw.mjs';

export const LOCALES = ['en', 'zh-TW'];
let locale = 'en';
let names = {}, english = {}; // kind -> English name -> Chinese name, and back
const listeners = new Set();

export const getLocale = () => locale;
export function setLocale(next) {
  const to = LOCALES.includes(next) ? next : 'en';
  if (to === locale) return;
  locale = to;
  for (const f of listeners) f();
}
// Called after each change, in the order they were added.
export const onLocaleChange = (f) => { listeners.add(f); };

// The stored choice, else the browser's languages. The same rule as PokéCal's.
export const firstLocale = (stored, languages = []) => (LOCALES.includes(stored) ? stored : languages.some((l) => /^zh-(TW|Hant)(-|$)/i.test(l)) ? 'zh-TW' : 'en');

const fill = (text, params) => text.replace(/\{(\w+)\}/g, (all, key) => {
  const v = params?.[key];
  return v === undefined ? all : String(typeof v === 'function' ? v() : v);
});
// `context` tells apart two uses of one English word ('edit|From' beside 'From').
export function t(text, params, context) {
  const found = locale === 'en' ? null : MESSAGES[`${context}|${text}`] ?? MESSAGES[text];
  return fill(found ?? text, params);
}
// One or many: tn(2, '{n} turn', '{n} turns').
export const tn = (n, one, many, params) => t(n === 1 ? one : many, { n, ...params });
export const listOf = (words) => words.join(locale === 'en' ? ', ' : '、');

// { pokemon: { Garchomp: '烈咬陸鯊' }, move, item, ability, type, nature }, from /api/names. They can come after the page
// was drawn: what shows a name is drawn again, as for a change of language.
export function useNames(all) {
  names = all;
  english = Object.fromEntries(Object.entries(all).map(([kind, of]) => [kind, Object.fromEntries(Object.entries(of).map(([en, zh]) => [zh, en]))]));
  // A Mega is 噴火龍（超級X） in PokéCal and 超級噴火龍X in the game: both can be typed.
  for (const [en, zh] of Object.entries(all.pokemon ?? {})) {
    const [, base, letter] = /^(.+)（超級([XYZ]?)）$/.exec(zh) ?? [];
    if (base) english.pokemon[`超級${base}${letter}`] ??= en;
  }
  if (locale !== 'en') for (const f of listeners) f();
}
export const nameOf = (kind, name) => (locale === 'en' ? name : names[kind]?.[name] ?? name);
export const englishOf = (kind, typed) => english[kind]?.[typed.trim()] ?? typed;
export const allNames = (kind) => Object.values(names[kind] ?? {});

// The server's sentences come with their values filled in, so each is matched against the English it was made from.
// What stands in a place may need words of its own: {species:pokemon}, {why:told}. {why:any} stays as it is, however long;
// without a kind it stays too, but ends where its sentence does.
const words = {
  pokemon: (v) => nameOf('pokemon', v), move: (v) => nameOf('move', v),
  moves: (v) => listOf(v.split(' and ').map((m) => nameOf('move', m))),
  screen: (v) => listOf(v.split(', ').map((x) => t(x))), screens: (v) => v.split(' or ').map(words.screen).join('，或'),
  label: (v) => t(v, null, 'edit'), told: (v) => told(v),
};
let patterns;
function compile() {
  const literal = (key) => key.replace(/\{[^}]+\}/g, '').length;
  return Object.entries(TOLD).sort(([a], [b]) => literal(b) - literal(a)).map(([key, text]) => {
    const kinds = [];
    const source = key.split(/(\{\w+(?::\w+)?\})/).map((part) => {
      const [, name, kind] = /^\{(\w+)(?::(\w+))?\}$/.exec(part) ?? [];
      if (!name) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      kinds.push([name, kind]);
      return kind === 'number' ? '([\\d.]+)' : kind ? '([^]+?)' : '((?:(?![.?] [A-Z])[^])+?)';
    }).join('');
    return { re: new RegExp(`^${source}$`), kinds, text };
  });
}
function match(sentence) {
  if (Object.hasOwn(MESSAGES, sentence)) return MESSAGES[sentence];
  patterns ??= compile();
  for (const { re, kinds, text } of patterns) {
    const m = re.exec(sentence);
    if (m) return fill(text, Object.fromEntries(kinds.map(([name, kind], i) => [name, words[kind]?.(m[i + 1]) ?? m[i + 1]])));
  }
  return null;
}
export function told(text) {
  if (locale === 'en' || !text) return text ?? '';
  // A whole first; else sentence by sentence, each in English when it is not known (what a tool like ffmpeg said).
  const whole = match(text);
  if (whole != null) return whole;
  const sentences = text.split(/(?<=[.?]) (?=[A-Z])/), found = sentences.map(match);
  if (found.every((x) => x == null)) return text;
  // Chinese sentences follow each other without a space; one still in English keeps its own.
  return found.reduce((all, x, i) => `${all}${i && (x == null || found[i - 1] == null) ? ' ' : ''}${x ?? sentences[i]}`, '');
}
