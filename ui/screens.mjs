// The screens the reader knows, by ratio, view and language: which there are, and the words for them, for the page's
// lists and the server's messages alike.
// A profile is what /api/profiles lists: { name, device, view, language, aspect, … }.
import { listOf, t } from './i18n.mjs';

const uniq = (xs) => [...new Set(xs)];
const WORDS = {
  view: { gameplay: 'Gameplay', broadcast: 'Broadcast' }, // the player's own screen, or a tournament's
  language: { en: 'English', 'zh-TW': '繁體中文' },
};
const word = (key, id) => t(WORDS[key][id] ?? id);

// "16:9 (Switch)": the ratio, and in brackets the devices whose game has it.
export const ratioText = (profiles, ratio) => {
  const devices = uniq(profiles.filter((p) => p.aspect === ratio).map((p) => p.device).filter(Boolean));
  return `${Math.abs(ratio - 16 / 9) < 0.01 ? '16:9' : `${ratio.toFixed(2)}:1`}${devices.length ? ` (${devices.join(', ')})` : ''}`;
};
export const screenText = (profiles, name) => {
  const p = profiles.find((x) => x.name === name);
  return p ? listOf([ratioText(profiles, p.aspect), word('view', p.view), word('language', p.language)]) : name;
};

export const ratios = (profiles) => uniq(profiles.map((p) => p.aspect)).sort((a, b) => b - a);
export const nearestRatio = (profiles, aspect) => ratios(profiles).sort((a, b) => Math.abs(a - aspect) - Math.abs(b - aspect))[0];
// Every view or language (`key`) some screen can be read in, and whether one of this ratio (and `view`, if set) can.
export const choices = (profiles, key, ratio, view = null) => uniq(profiles.map((p) => p[key])).map((id) => {
  const can = profiles.some((p) => p.aspect === ratio && (!view || p.view === view) && p[key] === id);
  return { id, can, text: can ? word(key, id) : t('{name} (not supported yet)', { name: word(key, id) }) };
});
// The profile of a ratio, view and language. What that ratio can't be read in gives way to what it can, the view
// before the language; null while more than one is left.
export function profileOf(profiles, ratio, { view, language } = {}) {
  let left = profiles.filter((p) => p.aspect === ratio);
  for (const fits of [(p) => p.view === view, (p) => p.language === language]) if (left.some(fits)) left = left.filter(fits);
  return left.length === 1 ? left[0] : null;
}
