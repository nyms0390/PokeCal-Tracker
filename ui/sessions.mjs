// The sessions folder: one folder per import.
//   <sessions>/<id>/{session.json, turn-log.jsonl, turn-log.original.jsonl?, team.txt?, forms.json?, ocr.jsonl?, teams-seen.jsonl?, team.json?, source.<ext>?, …}
// turn-log.original.jsonl is the turn log as it was before the first correction. The log counts as corrected
// while it differs from that copy; undoing the corrections removes the copy.
// team.txt is your team as pasted on the Battle page, for a recording that does not show your stat points.
// teams-seen.jsonl holds the teams a live capture showed while its reader was not reading: { at, teamScreen | sheet } a
// line, `at` in seconds since 1970 (parse.mjs --teams).
// team.json is the team a live capture read last, before a game uses it (parse.mjs --team-out).
// session.json holds { id, title, source, created, name?, error?, stars? }; name is what a person called it on the Import page, stars the games a person starred. Nothing here knows about running work (ui/jobs.mjs).
import { appendFileSync, closeSync, copyFileSync, existsSync, openSync, readSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { splitGames } from './replay-model.mjs';
import { HttpError } from './errors.mjs';

const FIRST_LINE_BYTES = 4096; // more than the reader's first line ever holds

// JSON Lines as rows. Blank lines are skipped; an error names the line as the file numbers it.
export const parseLines = (text) => text.split('\n').flatMap((l, i) => {
  if (!l.trim()) return [];
  let row;
  try { row = JSON.parse(l); } catch { throw new HttpError(400, `Line ${i + 1} is not JSON, so this is not a turn log or an OCR file.`); }
  if (!row || typeof row !== 'object' || Array.isArray(row)) throw new HttpError(400, `Line ${i + 1} is not a JSON object, so this is not a turn log or an OCR file.`);
  return [row];
});

// One line per game for the Battles list: the same games the Replay page offers, with who played, what each side led
// with and sent out, your six, their six where the game showed them, and the second the first turn was read at.
export function summarize(events) {
  return splitGames(events).filter((g) => g.events.length).map((g) => {
    const end = g.events.findLast((e) => e.type === 'end');
    const first = g.events.find((e) => e.type === 'turn')?.active ?? {};
    const leads = (side) => ['left', 'right'].map((slot) => first[side]?.[slot]?.species).filter(Boolean);
    const turns = g.events.filter((e) => e.type === 'turn');
    // Every Pokémon a side had on the field, in the order they came; a Mega Evolution is the one it came from.
    const picked = (side) => {
      const seen = [];
      const add = (species) => { const name = species?.replace(/-Mega.*$/, ''); if (name && !seen.includes(name)) seen.push(name); };
      for (const e of g.events) {
        if (e.type === 'turn') for (const slot of ['left', 'right']) add(e.active?.[side]?.[slot]?.species);
        if (e.type === 'switch' && e.side === side) add(e.in);
      }
      return seen;
    };
    // Your six by name, from the team paste the match carries.
    const team = String(g.match?.yourTeam ?? '').split(/\n\s*\n/).map((block) => block.split('\n')[0].split(' @ ')[0].trim()).filter(Boolean);
    return { turns: turns.length, partial: !!g.match?.partial, winner: end?.winner ?? null, forfeit: !!end?.forfeit, draw: !!end?.draw, ended: !!end,
      players: { you: g.match?.players?.you ?? null, opp: g.match?.players?.opp ?? null }, leads: { you: leads('you'), opp: leads('opp') },
      start: typeof turns[0]?.t === 'number' ? turns[0].t : null, team, preview: Array.isArray(g.match?.oppPreview) ? g.match.oppPreview : [], picked: { you: picked('you'), opp: picked('opp') } };
  });
}

export function createSessions(sessionsDir) {
  mkdirSync(sessionsDir, { recursive: true });
  const summaries = new Map(); // id -> { stamp, games }: a turn log is summarized again only when its file changes

  // The only way to a session's folder: an id that is not a plain slug never becomes a path.
  const dir = (id) => {
    if (!/^[a-z0-9][a-z0-9-]{0,80}$/.test(id)) throw new HttpError(404, 'No such turn log.');
    return join(sessionsDir, id);
  };
  const file = (id, name) => join(dir(id), name);
  const save = (m) => writeFileSync(file(m.id, 'session.json'), JSON.stringify(m, null, 1));
  const readLog = (id) => parseLines(readFileSync(file(id, 'turn-log.jsonl'), 'utf8'));
  const same = (a, b) => readFileSync(a).equals(readFileSync(b));
  const edited = (id) => existsSync(file(id, 'turn-log.original.jsonl')) && !same(file(id, 'turn-log.original.jsonl'), file(id, 'turn-log.jsonl'));

  return {
    dir,
    file,
    exists: (id) => existsSync(file(id, 'session.json')),
    hasLog: (id) => existsSync(file(id, 'turn-log.jsonl')),
    logText: (id) => readFileSync(file(id, 'turn-log.jsonl'), 'utf8'),
    // Whether the turn log holds a turn yet.
    hasTurns: (id) => { try { return readFileSync(file(id, 'turn-log.jsonl'), 'utf8').includes('"type":"turn"'); } catch { return false; } },
    meta: (id) => JSON.parse(readFileSync(file(id, 'session.json'), 'utf8')),
    readLog,
    ids: () => readdirSync(sessionsDir, { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join(sessionsDir, d.name, 'session.json'))).map((d) => d.name),

    create(title, source) {
      const slug = title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'log';
      let id = slug;
      for (let n = 2; existsSync(join(sessionsDir, id)); n++) id = `${slug}-${n}`;
      mkdirSync(join(sessionsDir, id));
      const m = { id, title, source, created: new Date().toISOString() };
      save(m);
      return m;
    },

    // A new title for a session (a YouTube video's own, once yt-dlp has said it). A folder already removed stays removed.
    rename(m, title) { if (existsSync(dir(m.id))) save({ ...this.meta(m.id), title }); },

    // The name a person gives a battle; '' takes it away. The title stays what the import called it.
    setName(id, name) { const { name: _was, ...m } = this.meta(id); save(name ? { ...m, name } : m); },

    // The games a person starred, each by its key (ui/games-model.mjs gameKey).
    // What a saved battle's file says of the battle it was saved from: when it was made, how it was played, its stars and name.
    restore(id, { created, played, stars, name }) { const m = this.meta(id); save({ ...m, ...(created ? { created } : {}), ...(played ? { source: { ...m.source, played } } : {}), ...(stars?.length ? { stars } : {}), ...(name ? { name } : {}) }); },
    setStar(id, game, on) {
      const { stars = [], ...m } = this.meta(id);
      const next = on ? [...new Set([...stars, game])] : stars.filter((k) => k !== game);
      save(next.length ? { ...m, stars: next } : m);
    },

    // The screen a running capture is read as from now on.
    setProfile(id, profile) { if (existsSync(dir(id))) { const m = this.meta(id); save({ ...m, source: { ...m.source, profile } }); } },

    // Keeps why a reading failed, so the list can say it after the app restarts. A folder already removed stays removed.
    setError(m, error) { if (existsSync(dir(m.id))) save({ ...m, error }); },

    games(id) {
      const { mtimeMs, size } = statSync(file(id, 'turn-log.jsonl'));
      const stamp = `${mtimeMs}:${size}`;
      if (summaries.get(id)?.stamp !== stamp) summaries.set(id, { stamp, games: summarize(readLog(id)) });
      return summaries.get(id).games;
    },

    // Corrected: the log differs from the kept first version. (A kept copy equal to the log is what a
    // correction interrupted before the log was replaced leaves; it is not a correction.)
    edited,
    // The screen (profile) a video was read as: the reader names it on the first line of its output.
    readAs(id) {
      try {
        const fd = openSync(file(id, 'ocr.jsonl'), 'r'), buf = Buffer.alloc(FIRST_LINE_BYTES);
        try { return JSON.parse(buf.toString('utf8', 0, readSync(fd, buf, 0, buf.length, 0)).split('\n', 1)[0]).profile ?? null; } finally { closeSync(fd); }
      } catch { return null; }
    },
    // What the reader found: text in the message box, a move-choice screen.
    found(id) {
      let ocr = '';
      try { ocr = readFileSync(file(id, 'ocr.jsonl'), 'utf8'); } catch { /* nothing was read */ }
      return { text: ocr.includes('"msg":[{'), choose: ocr.includes('"choose":true') };
    },
    // Names the turn log's exact content, so a page can say which version it is correcting.
    rev: (id) => createHash('sha256').update(readFileSync(file(id, 'turn-log.jsonl'))).digest('hex').slice(0, 16),

    // Saves a corrected turn log. The first correction keeps the log as it was, so it can be brought back.
    saveLog(id, events) {
      const log = file(id, 'turn-log.jsonl'), kept = file(id, 'turn-log.original.jsonl'), next = file(id, 'turn-log.next.jsonl');
      if (!existsSync(kept)) copyFileSync(log, kept);
      // Written beside the log and moved over it, so a failed write cannot leave half a log.
      writeFileSync(next, events.map((e) => JSON.stringify(e)).join('\n') + '\n');
      renameSync(next, log);
    },

    // Brings back the turn log from before the first correction.
    revertLog(id) {
      if (!edited(id)) throw new HttpError(400, 'This turn log has no corrections to undo.');
      renameSync(file(id, 'turn-log.original.jsonl'), file(id, 'turn-log.jsonl'));
    },

    // Your pasted team ('' when there is none).
    team: (id) => (existsSync(file(id, 'team.txt')) ? readFileSync(file(id, 'team.txt'), 'utf8') : ''),
    saveTeam: (id, text) => writeFileSync(file(id, 'team.txt'), text),

    // The forms chosen on the Battle page for Pokémon whose name does not tell them: { '<first game of the match, from 0>|<side>|<species>': form }.
    forms: (id) => { try { const kept = JSON.parse(readFileSync(file(id, 'forms.json'), 'utf8')); return kept && typeof kept === 'object' && !Array.isArray(kept) ? kept : {}; } catch { return {}; } },
    saveForms: (id, forms) => writeFileSync(file(id, 'forms.json'), JSON.stringify(forms)),

    // The team a running capture would give its next game, as parse.mjs --team-out writes it; null before its first parse.
    teamRead: (id) => { try { return JSON.parse(readFileSync(file(id, 'team.json'), 'utf8')); } catch { return null; } },

    // What was read from the picture, for a saved battle: the lines of ocr.jsonl, then those of teams-seen.jsonl. ''
    // when nothing was read here, or its first line, which names the screen, is missing. A line cut off as its reader was killed is left out.
    readingText(id) {
      const lines = (name) => { try { return readFileSync(file(id, name), 'utf8').split('\n').filter((l) => { try { return !!JSON.parse(l); } catch { return false; } }); } catch { return []; } };
      const read = lines('ocr.jsonl');
      const first = read.length ? JSON.parse(read[0]) : {};
      if (!first.profile) return '';
      // The first line can name the window or the file that was read: that stays here, for the saved file may be passed on.
      if ('window' in first) { delete first.window; read[0] = JSON.stringify(first); }
      return `${[...read, ...lines('teams-seen.jsonl')].join('\n')}\n`;
    },
    // The same lines as an imported file brought them, unchanged, each back in its own file.
    saveReading(id, lines) {
      const seen = (l) => { const r = JSON.parse(l); return typeof r.at === 'number' && r.t == null; };
      const write = (name, some) => { if (some.length) writeFileSync(file(id, name), some.map((l) => `${l.trimEnd()}\n`).join('')); };
      write('ocr.jsonl', lines.filter((l) => !seen(l)));
      write('teams-seen.jsonl', lines.filter(seen));
    },

    addTeamsSeen(id, rows) { if (rows.length && existsSync(dir(id))) appendFileSync(file(id, 'teams-seen.jsonl'), rows.map((r) => `${JSON.stringify(r)}\n`).join('')); },
    // The teams in ocr.jsonl, kept before another reader starts that file anew.
    keepTeamsRead(id) {
      let rows; try { rows = readFileSync(file(id, 'ocr.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return; } // nothing was read
      const start = rows[0]?.liveStart;
      if (start != null) this.addTeamsSeen(id, rows.flatMap(({ t, teamScreen, sheet }) => (teamScreen ? [{ at: start + t, teamScreen }] : sheet ? [{ at: start + t, sheet }] : [])));
    },

    remove(id) {
      summaries.delete(id);
      rmSync(dir(id), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    },
  };
}
