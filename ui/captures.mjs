// What a live capture can read on this machine, and how the live driver (live.mjs) is asked for it.
// A source is { device: name } or { screen: number } as reader/source.mjs lists them; the pages name one by its id.
// { url } is the stream of a window or screen shared from the page (ui/frames.mjs), which the browser picks, not a list.
import { captureSources } from '../reader/source.mjs';

const PREFERRED = /^OBS\b/i; // the way the README recommends getting the game into the reader

export const SHARED = 'shared'; // the id of a capture the page itself feeds

export const defaultCaptures = {
  list: captureSources,
  args: (source, dir) => ['track', dir, ...(source.url ? ['--url', source.url] : source.screen != null ? ['--screen', source.screen] : ['--device', source.device])],
};

// The sources as the Import page offers them: OBS first, then the other devices, then screens.
export function captureChoices(sources) {
  const screens = sources.filter((s) => s.screen != null);
  const rank = (s) => (s.screen != null ? 2 : PREFERRED.test(s.device) ? 0 : 1);
  return sources.map((source) => ({
    source,
    id: source.screen != null ? `screen:${source.screen}` : `device:${source.device}`,
    label: source.screen == null ? source.device : screens.length > 1 ? `Whole screen ${Number(source.screen) + 1}` : 'Whole screen',
  })).sort((a, b) => rank(a.source) - rank(b.source));
}
