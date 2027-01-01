// The Battles list by game: what the server knows of each import (ui/server.mjs status, ui/sessions.mjs summarize)
// as one row per game, each side's six, the teams among them, and what the search and the filters keep. No page.

// A Mega Evolution is the Pokémon it came from.
const plain = (species) => species.replace(/-Mega.*$/, '');
// One Pokémon under two names: a team sheet says Indeedee where the battle says Indeedee-F.
const same = (a, b) => a === b || a.startsWith(`${b}-`) || b.startsWith(`${a}-`);

// A side as its row shows it: the two it led with, then the others it sent out, then the rest of its six (`known`,
// from the team sheet or the preview; [] when its six were never shown). Each is { species, lead, picked }.
export function sixOf(leads = [], picked = [], known = []) {
  const out = [];
  const add = (species, more) => { const name = plain(species); if (!out.some((m) => same(m.species, name))) out.push({ species: name, lead: false, picked: false, ...more }); };
  for (const s of leads) add(s, { lead: true, picked: true });
  for (const s of picked) add(s, { picked: true });
  for (const s of known) add(s);
  return out;
}

// A team is its six, in any order.
const teamKeyOf = (team) => (team?.length ? team.map(plain).sort().join('|') : null);
const resultOf = (g) => (g.draw ? 'draw' : g.winner === 'you' ? 'won' : g.winner === 'opp' ? 'lost' : 'none');
// What names a game within its import: the second its first turn was read at, else its place.
export const gameKey = (g, i) => String(g.start ?? `g${i}`);

// One row per game, newest first. A live capture knows when each game began (its start and the second in it); a
// video or a saved file does not, so its games stand at the time it was added. An import that has no game to show
// (a running capture, a failed reading, a log with no battle) keeps a row of its own (`plain`): a running capture
// first, the others at their time. Imports still being copied, fetched or read are on the Import page.
export function gameRows(logs) {
  const rows = [];
  for (const log of logs) {
    const live = log.state === 'live', games = log.games ?? [];
    if (!live && log.state !== 'done' && log.state !== 'failed') continue;
    if (live || log.state === 'failed' || !games.length) rows.push({ id: log.id, plain: true, live, at: log.created ?? '', log });
    if (log.state === 'failed') continue;
    games.forEach((g, i) => {
      const began = (log.source?.kind === 'live' || log.source?.played === 'live') && typeof g.start === 'number' && !Number.isNaN(Date.parse(log.created)) ? new Date(Date.parse(log.created) + g.start * 1000).toISOString() : log.created ?? '';
      const key = gameKey(g, i), team = g.team ?? [];
      rows.push({ id: log.id, game: i, of: games.length, key, at: began, live, log, result: resultOf(g), turns: g.turns, partial: !!g.partial, forfeit: !!g.forfeit,
        you: { player: g.players?.you?.trim() || null, six: sixOf(g.leads?.you, g.picked?.you, team), team, teamKey: teamKeyOf(team) },
        opp: { player: g.players?.opp?.trim() || null, six: sixOf(g.leads?.opp, g.picked?.opp, g.preview) },
        starred: (log.stars ?? []).includes(key) });
    });
  }
  return rows.sort((a, b) => (b.plain && b.live ? 1 : 0) - (a.plain && a.live ? 1 : 0) || String(b.at).localeCompare(String(a.at)) || (b.game ?? 0) - (a.game ?? 0));
}

// How many letters two names differ by (changed, added or left out).
function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}
// Your name on a row. The game's reading of one name varies (nyms, nms, Dms), so a name a letter or two off the one
// read most often in all rows is shown as that one; any other name (a broadcast's player) stays. A name not read is
// the one read most often in the same import, and stays unread when that import read none: another import's player
// is not put on it.
export function shownName(row, rows) {
  const most = (list) => {
    const count = new Map();
    for (const r of list) { const n = r.you?.player; if (n) count.set(n, (count.get(n) ?? 0) + 1); }
    return [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  };
  const read = row.you?.player;
  if (!read) return most(rows.filter((r) => r.id === row.id));
  const usual = most(rows);
  return usual && distance(read.toLowerCase(), usual.toLowerCase()) <= 2 ? usual : read;
}

// The teams of the rows, most played first: { key, name, six, games }. A team goes by its first two Pokémon.
export function teamsOf(rows) {
  const teams = new Map();
  for (const r of rows) {
    if (r.plain || !r.you.teamKey) continue;
    const t = teams.get(r.you.teamKey) ?? { key: r.you.teamKey, name: r.you.team.slice(0, 2).map(plain).join(' '), six: r.you.team.map(plain), games: 0 };
    t.games += 1;
    teams.set(t.key, t);
  }
  return [...teams.values()].sort((a, b) => b.games - a.games);
}

// The rows that fit every filter set: text (a player's name or a Pokémon of either side, as `nameOf` reads it or in
// English), result ('won', 'lost', 'draw', 'none'), team (a key of teamsOf), since (a time: games from then on) and
// starred. A row that is not a game is kept only while nothing is asked for.
export function filterRows(rows, { text = '', result = '', team = '', since = '', starred = false } = {}, nameOf = (n) => n) {
  const words = text.trim().toLowerCase();
  if (!words && !result && !team && !since && !starred) return rows;
  return rows.filter((r) => {
    if (r.plain) return false;
    if (result && r.result !== result) return false;
    if (team && r.you.teamKey !== team) return false;
    if (since && String(r.at) < since) return false;
    if (starred && !r.starred) return false;
    if (!words) return true;
    const hay = [r.you.player, r.opp.player, ...[...r.you.six, ...r.opp.six].flatMap((m) => [m.species, nameOf(m.species)])];
    return hay.some((h) => h && h.toLowerCase().includes(words));
  });
}
