// The worker each page of the site starts: the app (web/app.mjs), asked by the page's own calls (web/web.js).
import { startApp } from './app.mjs';
import { isExit } from './node/shared.mjs';
import { COULD_NOT_START_TEXT } from './app-texts.mjs';

const app = startApp({ base: new URL('./', self.location.href).href });
// A script run in this thread ends by throwing (process.exit).
self.addEventListener('unhandledrejection', (e) => { if (isExit(e.reason)) e.preventDefault(); });
self.onmessage = async ({ data: { id, ...asked } }) => {
  let answer;
  try { answer = await (await app).handle(asked); } catch (e) {
    console.error(e);
    answer = { status: 500, type: 'application/json; charset=utf-8', body: JSON.stringify({ error: e?.forPerson ? e.message : COULD_NOT_START_TEXT }) };
  }
  postMessage({ id, ...answer });
};
