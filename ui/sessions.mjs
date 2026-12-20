// The sessions folder: one folder per import.
//   <sessions>/<id>/{session.json, turn-log.jsonl, ocr.jsonl?, source.<ext>?, …}
// session.json holds { id, title, source, created, error? }. Nothing here knows about running work (ui/jobs.mjs).
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { splitGames } from './replay-model.mjs';
import { HttpError } from './errors.mjs';

// JSON Lines as rows. Blank lines are skipped; an error names the line as the file numbers it.
export const parseLines = (text) => text.split('\n').flatMap((l, i) => {
  if (!l.trim()) return [];
  let row;
  try { row = JSON.parse(l); } catch { throw new HttpError(400, `Line ${i + 1} is not JSON, so this is not a turn log or an OCR file.`); }
  if (!row || typeof row !== 'object' || Array.isArray(row)) throw new HttpError(400, `Line ${i + 1} is not a JSON object, so this is not a turn log or an OCR file.`);
  return [row];
});

// One line per game for the Import page's list: the same games the Replay page offers.
export function summarize(events) {
  return splitGames(events).filter((g) => g.events.length).map((g) => {
    const end = g.events.findLast((e) => e.type === 'end');
    return { turns: g.events.filter((e) => e.type === 'turn').length, partial: !!g.match?.partial, winner: end?.winner ?? null, forfeit: !!end?.forfeit, draw: !!end?.draw, ended: !!end };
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

  return {
    dir,
    file,
    exists: (id) => existsSync(file(id, 'session.json')),
    hasLog: (id) => existsSync(file(id, 'turn-log.jsonl')),
    meta: (id) => JSON.parse(readFileSync(file(id, 'session.json'), 'utf8')),
    readLog: (id) => parseLines(readFileSync(file(id, 'turn-log.jsonl'), 'utf8')),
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

    // Keeps why a reading failed, so the list can say it after the app restarts. A folder already removed stays removed.
    setError(m, error) { if (existsSync(dir(m.id))) save({ ...m, error }); },

    games(id) {
      const { mtimeMs, size } = statSync(file(id, 'turn-log.jsonl'));
      const stamp = `${mtimeMs}:${size}`;
      if (summaries.get(id)?.stamp !== stamp) summaries.set(id, { stamp, games: summarize(this.readLog(id)) });
      return summaries.get(id).games;
    },

    remove(id) {
      summaries.delete(id);
      rmSync(dir(id), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    },
  };
}
