// The tracker app without a server: ui/server.mjs itself, answering the pages' requests inside the browser. Battles are
// kept in the browser's own store, a saved file is parsed by parse.mjs and a shared window is read by live.mjs and
// track.mjs, each run as web/node/child_process.mjs runs a script. Nothing leaves the computer.
import './node/globals.mjs';
import { T, said } from './node/shared.mjs';
import { flush, mount, unmount } from './node/fs.mjs';
import { loadFiles } from './static.mjs';
import { createApp } from '../ui/server.mjs';
import live from 'script:live.mjs';
import { createLooks } from './looks.mjs';
import { createParser } from './parser.mjs';
import { NOT_HERE_TEXT, STORE_FULL_TEXT, notKeptText, storeClosedText } from './app-texts.mjs';

// What needs a program on the computer (ffmpeg, yt-dlp): the desktop app's part.
const NOT_HERE = /^\/api\/import\/(video|video-upload|youtube)$/;
const json = (status, data) => ({ status, type: 'application/json; charset=utf-8', body: JSON.stringify(data) });

// The JPEG in one piece of the stream the app writes for the reader (ui/frames.mjs).
const pictureIn = (piece) => piece.subarray(piece.indexOf('\r\n\r\n') + 4, piece.length - 2);

// What the store refused, as the browser names it: kept for a report, and shortened for the person.
const whyOf = (e) => { console.error(e); said('store', `${e?.name ?? 'Error'}: ${e?.message ?? e}`); return e?.name ?? 'Error'; };
const openStore = async () => { try { await mount('/sessions'); } catch (e) { throw Object.assign(new Error(storeClosedText(whyOf(e))), { forPerson: true }); } };

// base: the site's address. startParser: () -> a Worker of parser.worker.js. load: how a file of the site is fetched (a
// test reads it from disk).
export async function startApp({ base, startParser, load }) {
  T.base = base;
  const parser = createParser(startParser);
  Object.assign(T.scripts, { 'live.mjs': live });
  Object.assign(T.programs, { 'parse.mjs': parser.run });
  Object.assign(T.workers, { 'track.mjs': 'reader.worker.js', 'locate-worker.mjs': 'locate.worker.js', 'review-worker.mjs': 'review.worker.js' });
  await Promise.all([openStore(), loadFiles(load)]);
  const server = createApp({
    sessionsDir: '/sessions',
    // The only capture is the window the page shares. Its picture is not kept: that takes a video encoder.
    captures: { list: async () => [], args: (source, dir) => ['track', dir, '--url', source.url, '--no-picture'] },
  });
  // The reader gets each new picture once; it repeats the last one itself (web/pictures.mjs).
  T.openUrl = (url, onPicture) => {
    let last = null;
    const { pathname, search } = new URL(url);
    return server.open(pathname + search, (piece) => { const jpeg = pictureIn(piece); if (!last?.equals(jpeg)) { last = jpeg; onPicture(Uint8Array.from(jpeg)); } });
  };
  const looks = createLooks();
  return {
    // { method, url: path and query, body: bytes | null } -> { status, type, body }
    async handle(asked) {
      const { pathname } = new URL(asked.url, 'http://localhost');
      if (NOT_HERE.test(pathname)) return json(400, { error: NOT_HERE_TEXT });
      // What the reader and the parser last said, for a report of something that went wrong: the site has no terminal.
      if (pathname === '/api/web/said') return json(200, T.said);
      // During a capture most of the page's looks for the game are not answered (web/looks.mjs).
      const look = pathname === '/api/locate' ? new URL(asked.url, 'http://localhost').searchParams : null;
      if (look && looks.skip(look, Date.now())) return json(200, { skipped: true });
      const answer = await server.handle(asked);
      if (look) looks.answered(look, answer.status === 200 ? JSON.parse(answer.body).found : null, Date.now());
      // A page may leave as soon as it has its answer, and this worker with it: what was changed is kept first.
      if ((asked.method ?? 'GET') !== 'GET' && !/\/(frame|locate)$/.test(pathname)) {
        try { await flush(); } catch (e) {
          const why = whyOf(e);
          // An import that could not be kept is taken back whole: left in memory it would be written again with every
          // later change, and a file too large for the store would keep the small ones out too.
          if (answer.status === 201 && pathname.startsWith('/api/import/')) {
            await server.handle({ method: 'DELETE', url: `/api/logs/${encodeURIComponent(JSON.parse(answer.body).id)}` });
            await flush().catch(whyOf);
          }
          return json(500, { error: why === 'QuotaExceededError' ? STORE_FULL_TEXT : notKeptText(why) });
        }
      }
      return answer;
    },
    async close() { await server.stopJobs(); parser.close(); server.close(); await unmount(); },
  };
}
