// What the Replay page's "Your team" panel shows of a game's team (the match line's yourTeam paste): per set its
// species, item, ability, nature, stat points and moves, and whether its stat points are exact. Pure; also served
// to the page.
//   teamView(text, { ownSheet }) -> { source: 'team-screen' | 'open-sheet' | 'preview' | null, exact, onSheet, sets: [...] }
// source says where the paste came from, by what it holds: stat points only come from your own team sheet in the
// game (own-team.mjs), abilities and natures without them from a broadcast's open team sheet (team-sheet.mjs),
// names and items alone from the team preview. A set from the team sheet without stat points lacks them because a
// field was not read: `missing` names the item or ability when that is what is absent (own-team.mjs leaves the
// stat points out when either is unsettled).
import { t, tn } from './i18n.mjs';

const field = (lines, re) => lines.map((l) => re.exec(l)?.[1]?.trim()).find(Boolean) ?? null;

export function teamView(text, { ownSheet = false } = {}) {
  const blocks = String(text ?? '').replace(/\r/g, '').split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
  const sets = blocks.map((b) => {
    const [head, ...lines] = b.split('\n').map((l) => l.trim());
    const [name, item] = head.split(/\s+@\s+/);
    const plain = name.replace(/\s*\((M|F)\)\s*$/, ''); // a gender mark, not a nickname
    const nick = /^(.*?)\s*\(([^)]+)\)\s*$/.exec(plain);
    const s = {
      species: (nick ? nick[2] : plain).trim(), nickname: nick ? nick[1] : null, item: item?.trim() || null,
      level: field(lines, /^Level:\s*(\d+)$/), ability: field(lines, /^Ability:\s*(.+)$/), nature: field(lines, /^(\w+) Nature$/), sps: field(lines, /^SPs:\s*(.+)$/),
      moves: lines.filter((l) => l.startsWith('- ')).map((l) => l.slice(2).trim()),
    };
    return { ...s, exact: !!s.sps };
  });
  const source = !sets.length ? null : sets.some((s) => s.sps) ? 'team-screen' : sets.some((s) => s.ability || s.nature) ? (ownSheet ? 'team-screen' : 'open-sheet') : 'preview';
  // Beside your sheet, a set without the Level line every sheet paste writes (own-team.mjs, team-sheet.mjs) is a team
  // preview line kept for a Pokémon the sheet left out (parse.mjs): not one of the sheet's sets. Its other fields
  // cannot tell: a sheet set leaves out each one its reads did not settle.
  for (const s of sets) {
    s.fromPreview = source === 'team-screen' && !s.level;
    s.missing = source === 'team-screen' && !s.exact && !s.fromPreview ? [!s.item && 'item', !s.ability && 'ability'].filter(Boolean) : [];
  }
  return { source, exact: sets.filter((s) => s.exact).length, onSheet: sets.filter((s) => !s.fromPreview).length, sets };
}

// ---------- while a live capture waits for a game ----------
// The answer to "may I queue?" on top of Your team, and the six sets under it, from what the server gives of the team
// read so far: { team: { t, at, tabs, sets, paste } | null, visit: { t, tabs } | null, before: sets | null } (parse.mjs
// --team-out). `games`: the games of the log so far, as the page has them.

// No game runs: none was read yet, the last one ended, or the team menu was opened after it (its end was not read).
export function waitsForGame(games, read) {
  const last = games.at(-1)?.events.at(-1);
  return !last || last.type === 'end' || (read?.visit?.t ?? -Infinity) > last.t;
}

const TABS = { ability: '能力', status: '狀態' }; // as the game shows them, on either page language
const ON_STATUS = ['sp', 'nature'];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const isMove = (f) => f.startsWith('move');

// What of a set is another than in the game before: { species } when it was not on the team.
function changesOf(set, before) {
  if (!before || !set.species) return {};
  const was = before.find((b) => b.species === set.species);
  if (!was) return before.some((b) => !b.species) ? {} : { species: true };
  const other = (f) => set[f] && was[f] && !same(set[f], was[f]);
  const moves = was.unsure.some(isMove) ? [] : set.moves.filter((m) => !was.moves.includes(m));
  return { ...(other('item') ? { item: was.item } : {}), ...(other('ability') ? { ability: true } : {}), ...(other('sps') ? { sps: true } : {}), ...(other('nature') ? { nature: true } : {}), ...(moves.length ? { moves } : {}) };
}

// The one thing that was not read of a team read nearly whole, in words.
function notRead(set, names) {
  const kinds = [...new Set(set.unsure.map((f) => (isMove(f) ? 'move' : f)))], name = set.species && names(set.species);
  if (kinds.includes('species') || !name) return t('One Pokémon was not read.');
  if (kinds.length > 1) return t('{name}’s set was not read whole.', { name });
  if (kinds[0] === 'item') return t('{name}’s item was not read.', { name });
  if (kinds[0] === 'ability') return t('{name}’s ability was not read.', { name });
  if (kinds[0] === 'move') return t('Not every move of {name} was read.', { name });
  if (kinds[0] === 'nature') return t('{name}’s nature was not read.', { name });
  return t('{name}’s stat points were not read.', { name });
}

export function waitView(read, games = [], names = (x) => x) {
  const { team = null, visit = null } = read ?? {}, before = games.length ? read?.before ?? null : null;
  const open = (tab) => t('Open the {tab} tab', { tab: TABS[tab] }), again = (tab) => t('Show the {tab} tab again', { tab: TABS[tab] });
  const sets = (team?.sets ?? []).map((s) => {
    // A tab that was not opened is asked for once, above; only what an opened tab did not give is marked on its set.
    const unsure = team.tabs.includes('status') ? s.unsure : s.unsure.filter((f) => !ON_STATUS.includes(f));
    return { ...s, unsure, changed: changesOf(s, before) };
  });
  const view = (kind, mark, title, text, aside = null) => ({ kind, mark, title, text, aside, sets, at: team?.at ?? null, paste: team?.paste ?? null, before: games.filter((g) => g.events[0].t <= (team?.t ?? 0)).length + 1 });
  if (!visit) return view('none', '0/2', t('Open your team menu'), t('Show {a} and {b}, a second each.', { a: TABS.ability, b: TABS.status }), t('Optional. Without it the review has no stat points for your sets.'));
  // The 狀態 tab names no Pokémon, so alone it says nothing about a team.
  if (!team || visit.t > team.t) return view('todo', '1/2', open('ability'), t('Items and moves are not read yet.'), team ? t('Optional. Without it the team below stays.') : t('Optional. Without it the review has no items or moves for your sets.'));
  if (!team.tabs.includes('status')) return view('todo', '1/2', open('status'), t('Stat points are not read yet.'), t('Optional. Without it the review has no stat points for your sets.'));
  const lacking = sets.filter((s) => s.unsure.length || !s.species);
  if (lacking.length) {
    const tab = lacking.some((s) => !s.species || s.unsure.some((f) => !ON_STATUS.includes(f))) ? 'ability' : 'status';
    return view('todo', `${sets.length - lacking.length}/${sets.length}`, again(tab), lacking.length === 1 ? notRead(lacking[0], names) : t('{n} sets were not read whole.', { n: lacking.length }), t('Optional. Without it the review guesses that part.'));
  }
  if (!before) return view('good', null, t('Team read'), t('Queue when you like.'));
  const changed = sets.filter((s) => Object.keys(s.changed).length).length;
  if (changed) return view('good', null, t('Team updated'), tn(changed, '{n} set changed. Queue when you like.', '{n} sets changed. Queue when you like.'));
  return view('good', null, t('Same team kept'), t('Queue when you like.'), t('Changed it? Open the team menu again.'));
}
