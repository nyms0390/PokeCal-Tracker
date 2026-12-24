// The lists that say how a picture is read: the shape of the game screen, the player's own view or a broadcast, and the
// language. Together they name one of the reader's profiles (screens.mjs has the rules).
import { t } from './i18n.mjs';
import { el } from './shared.js';
import { choices, nearestRatio, profileOf, ratioText, ratios } from './screens.mjs';

// Builds the lists in `host`. With `automatic` the reader may be left to choose: all lists start on Automatic.
// Without it a shape is always set (setRatio), and what is still open asks for a choice. value() is a profile's name or ''.
// onPick gets the list a person changed: 'aspect', 'view' or 'language'.
export function screenPicker(host, { automatic = false, onPick = () => {} }) {
  const unset = automatic ? 'Automatic' : 'Choose…';
  let profiles = [], ratio = null, now = null, wish = {}; // wish: the view and language chosen, also before they settle a profile
  const list = (key, label) => {
    const s = el('select', { disabled: true });
    s.dataset.list = key;
    s.addEventListener('change', () => pick(key));
    const words = el('span', { textContent: label });
    words.dataset.t = ''; // translated with the page's own words (language.js)
    host.append(el('label', { className: 'field' }, words, s));
    return s;
  };
  const shape = list('aspect', 'Game screen'), view = list('view', 'View'), language = list('language', 'Game language');
  const none = () => el('option', { value: '', textContent: t(unset) });
  const show = (nextRatio, profile, like = {}) => {
    ratio = nextRatio; now = profile;
    const from = ratio === null ? {} : now ?? like;
    wish = { view: from.view ?? '', language: from.language ?? '' };
    shape.replaceChildren(...(automatic || ratio === null ? [none()] : []), ...ratios(profiles).map((r) => el('option', { value: String(r), textContent: ratioText(profiles, r) })));
    shape.value = ratio === null ? '' : String(ratio);
    shape.disabled = !profiles.length;
    for (const [select, key] of [[view, 'view'], [language, 'language']]) {
      const known = ratio === null ? [] : choices(profiles, key, ratio, key === 'language' ? wish.view : null);
      select.replaceChildren(...(wish[key] ? [] : [none()]), ...known.map((c) => el('option', { value: c.id, textContent: c.text, disabled: !c.can })));
      select.value = wish[key];
      select.disabled = ratio === null;
    }
  };
  const pick = (key) => {
    const next = shape.value ? Number(shape.value) : null;
    const like = { view: view.value, language: language.value };
    const settled = profileOf(profiles, next, like);
    // Automatic means the reader's own pick, so a shape chosen there always comes with the rest.
    show(next, settled ?? (automatic ? profiles.find((p) => p.aspect === next) ?? null : null), like);
    onPick(key);
  };
  show(null, null);
  return {
    fill: (all) => { profiles = all; show(null, null); },
    set: (name) => { const p = profiles.find((x) => x.name === name); if (p) show(p.aspect, p); },
    // `like`: the { view, language } to keep where this shape has them.
    setRatio: (aspect, like = {}) => { const r = nearestRatio(profiles, aspect); show(r, profileOf(profiles, r, like), like); },
    // The lists again, in the page's language now; what is chosen stays.
    relabel: () => show(ratio, now, wish),
    ratio: () => ratio,
    like: () => wish,
    value: () => now?.name ?? '',
  };
}
