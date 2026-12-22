// The two lists that say how a picture is read: the shape of the game screen and its language. Together they name one
// of the reader's profiles (screens.mjs has the rules).
import { el } from './shared.js';
import { languages, nearestRatio, profileOf, ratioText, ratios } from './screens.mjs';

// Builds the lists in `host`. With `automatic` the reader may be left to choose: both lists start on Automatic.
// Without it a shape is always set (setRatio) and an open language asks for a choice. value() is a profile's name or ''.
// onPick gets the list a person changed: 'shape' or 'language'.
export function screenPicker(host, { automatic = false, onPick = () => {} }) {
  const list = (label) => { const s = el('select', { disabled: true }); host.append(el('label', { className: 'field' }, label, s)); return s; };
  const shape = list('Game screen'), language = list('Language');
  const none = (text) => el('option', { value: '', textContent: text });
  let profiles = [], ratio = null, now = null;
  const show = (nextRatio, profile) => {
    ratio = nextRatio; now = profile;
    shape.replaceChildren(...(automatic || ratio === null ? [none(automatic ? 'Automatic' : 'Choose…')] : []), ...ratios(profiles).map((r) => el('option', { value: String(r), textContent: ratioText(profiles, r) })));
    shape.value = ratio === null ? '' : String(ratio);
    shape.disabled = !profiles.length;
    language.replaceChildren(...(now ? [] : [none(automatic ? 'Automatic' : 'Choose…')]), ...(ratio === null ? [] : languages(profiles, ratio).map((l) => el('option', { value: l.id, textContent: l.text, disabled: !l.can }))));
    language.value = now?.language ?? '';
    language.disabled = ratio === null;
  };
  const pick = (list) => {
    const next = shape.value ? Number(shape.value) : null;
    const settled = profileOf(profiles, next, language.value);
    // Automatic means the reader's own pick, so a shape chosen there always comes with a language.
    show(next, settled ?? (automatic ? profiles.find((p) => p.aspect === next) ?? null : null));
    onPick(list);
  };
  shape.addEventListener('change', () => pick('shape'));
  language.addEventListener('change', () => pick('language'));
  show(null, null);
  return {
    fill: (all) => { profiles = all; show(null, null); },
    set: (name) => { const p = profiles.find((x) => x.name === name); if (p) show(p.aspect, p); },
    setRatio: (aspect, language = null) => { const r = nearestRatio(profiles, aspect); show(r, profileOf(profiles, r, language)); },
    ratio: () => ratio,
    language: () => now?.language ?? null,
    value: () => now?.name ?? '',
  };
}
