// Rules of the Import page and the Battles list that need no page: what a pasted line or a dropped file is, who a
// battle is between, and what the list holds.

// A pasted line is a link when it starts like a web address, and a path on this computer otherwise.
export function sourceOf(text) {
  const value = String(text ?? '').trim();
  if (!value) return null;
  return { kind: /^(https?:\/\/|www\.|([a-z0-9-]+\.)*(youtube\.com|youtu\.be)\/)/i.test(value) ? 'link' : 'path', value };
}

// A dropped or browsed file: a saved turn log or OCR file by its ending, a video otherwise.
export const fileKind = (name) => (/\.(jsonl|json|txt)$/i.test(name) ? 'log' : 'video');

// Who a log's battles are between, from its games (sessions.mjs summarize): per side the player's name and the two
// Pokémon it first led with. One capture can hold several matches, so a side whose games name different players has
// no one name: it carries how many (`players`). null when neither side has a name or a lead.
export function sidesOf(games) {
  const side = (s) => {
    const names = [...new Set(games.map((g) => g.players?.[s]).filter(Boolean))];
    return { player: names.length === 1 ? names[0] : null, ...(names.length > 1 ? { players: names.length } : {}), leads: games.find((g) => g.leads?.[s]?.length)?.leads[s] ?? [] };
  };
  const you = side('you'), opp = side('opp');
  return [you, opp].some((x) => x.player || x.players || x.leads.length) ? { you, opp } : null;
}

// What the Battles list holds, of all the server knows: what can be opened and what failed, newest first, a running
// capture before them. A video still being copied, fetched or read is on Import until it is done.
export function battlesOf(logs) {
  const newest = (a, b) => String(b.created).localeCompare(String(a.created));
  return [...logs.filter((s) => s.state === 'live').sort(newest), ...logs.filter((s) => s.state === 'done' || s.state === 'failed').sort(newest)];
}
