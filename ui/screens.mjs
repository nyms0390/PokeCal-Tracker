// The screens the reader knows, by ratio and language: which there are, and the words for them, for the page's lists and
// the server's messages alike.
// A profile is what /api/profiles lists: { name, device, language, aspect, … }.
const uniq = (xs) => [...new Set(xs)];
const LANGUAGE = { en: 'English', 'zh-TW': '繁體中文' };

export const languageText = (id) => LANGUAGE[id] ?? id;
// "16:9 (Switch)": the ratio, and in brackets the devices whose game has it.
export const ratioText = (profiles, ratio) => {
  const devices = uniq(profiles.filter((p) => p.aspect === ratio).map((p) => p.device).filter(Boolean));
  return `${Math.abs(ratio - 16 / 9) < 0.01 ? '16:9' : `${ratio.toFixed(2)}:1`}${devices.length ? ` (${devices.join(', ')})` : ''}`;
};
export const screenText = (profiles, name) => {
  const p = profiles.find((x) => x.name === name);
  return p ? `${ratioText(profiles, p.aspect)} in ${languageText(p.language)}` : name;
};

export const ratios = (profiles) => uniq(profiles.map((p) => p.aspect)).sort((a, b) => b - a);
export const nearestRatio = (profiles, aspect) => ratios(profiles).sort((a, b) => Math.abs(a - aspect) - Math.abs(b - aspect))[0];
// Every language some screen can be read in, and whether a screen of this shape can.
export const languages = (profiles, ratio) => uniq(profiles.map((p) => p.language)).map((id) => {
  const can = profiles.some((p) => p.aspect === ratio && p.language === id);
  return { id, can, text: `${languageText(id)}${can ? '' : ' (not supported yet)'}` };
});
// The profile for a shape and a language. A shape read in one language only settles the language; null: still open.
export const profileOf = (profiles, ratio, language) => {
  const of = profiles.filter((p) => p.aspect === ratio);
  return of.find((p) => p.language === language) ?? (of.length === 1 ? of[0] : null);
};
