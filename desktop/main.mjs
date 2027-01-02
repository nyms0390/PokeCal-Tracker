// PokéCal Tracker as a desktop app: one window on the tracker's own pages. The pages and the server are the ones
// `npm start` runs (ui/); this file only starts them and stands in for what a browser gives a page:
//   - the server runs as a process of its own (desktop/serve.mjs) with the tools the app carries (desktop/paths.mjs);
//   - "share a window" asks which window, as a browser's own picker does;
//   - leaving while a live capture is fed from this window asks first, as a browser does;
//   - a link to another site opens in the browser;
//   - the overlay can float over the game's own window (desktop/float.mjs), which a browser cannot do.
// Battles are kept in the app's data folder (sessions/), its log in logs/tracker.log there.
import { app, BrowserWindow, desktopCapturer, dialog, Menu, session, shell, systemPreferences } from 'electron';
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NAME as FLOAT, OPTIONS as FLOATING, float } from './float.mjs';
import { serverEnv } from './paths.mjs';
import { say } from './texts.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const NAME = 'PokéCal Tracker';
const START_MS = 30_000; // how long the server gets to say its port
const STOP_MS = 65_000; // a live capture parses its whole session once more before it ends (ui/jobs.mjs gives it 60 s)
const LOG_MAX = 5 * 1024 * 1024;
// The list of windows needs no pictures, but asked for none at all it came back empty when tried (Linux, Electron 45).
const THUMB = { width: 32, height: 32 };
// A page asks a browser for a window with getDisplayMedia, and a closed picker is a NotAllowedError there. Here a
// picker closed without a pick can only be answered in a way the page gets as an AbortError, so it is renamed.
const CLOSED_PICKER = `(() => { const md = navigator.mediaDevices; if (!md?.getDisplayMedia || md.__renamed) return; const real = md.getDisplayMedia.bind(md); md.__renamed = true; md.getDisplayMedia = (...a) => real(...a).catch((e) => { throw e.name === 'AbortError' ? new DOMException('Permission denied', 'NotAllowedError') : e; }); })()`;

app.setName(NAME);
if (!app.requestSingleInstanceLock()) app.exit(0);

let win = null, server = null, origin = null, quitting = false, stopped = false, logPath = null;

// The language the page is in, asked when a page has loaded and when a window is picked; app.getLocale() before that.
let pageLang = null;
const lang = async () => { try { pageLang = await win.webContents.executeJavaScript('document.documentElement.lang'); } catch { /* the page is gone: the last answer stands */ } return pageLang ?? app.getLocale(); };

function startServer() {
  const data = app.getPath('userData');
  mkdirSync(join(data, 'logs'), { recursive: true });
  logPath = join(data, 'logs', 'tracker.log');
  if (existsSync(logPath) && statSync(logPath).size > LOG_MAX) renameSync(logPath, `${logPath}.old`);
  const log = createWriteStream(logPath, { flags: 'a' });
  log.write(`\n--- ${new Date().toISOString()} ${NAME} ${app.getVersion()} (${process.platform} ${process.arch})\n`);
  const child = spawn(process.execPath, [join(here, 'serve.mjs'), '--sessions', join(data, 'sessions')], {
    env: serverEnv(process.env, { resources: app.isPackaged ? process.resourcesPath : null }),
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true,
  });
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  server = child;
  return new Promise((res, rej) => {
    const late = setTimeout(() => rej(new Error('the server did not start in time')), START_MS);
    child.once('message', (m) => { clearTimeout(late); res(m.port); });
    child.once('error', (e) => { clearTimeout(late); rej(e); });
    child.once('exit', (code) => {
      clearTimeout(late); rej(new Error(`the server stopped with code ${code}`));
      // Gone while the app is open: the pages would only say that nothing answers.
      if (!quitting && win) { dialog.showErrorBox(say(app.getLocale(), 'PokéCal Tracker could not start'), `${say(app.getLocale(), 'The log has the details:')} ${logPath}`); app.exit(1); }
    });
  });
}

// Asks the server to end its reads and captures, and waits for it.
function stopServer() {
  const child = server;
  if (!child || child.exitCode != null) return Promise.resolve();
  return new Promise((res) => {
    const kill = setTimeout(() => { child.kill(); res(); }, STOP_MS);
    child.once('exit', () => { clearTimeout(kill); res(); });
    try { child.send('stop'); } catch { child.kill(); }
  });
}

// "Share a window": a browser shows its own picker for this, an app has to. A list of what is open, by name, under the
// pointer; nothing picked is the same to the page as a closed picker. On macOS 15 and later the system's own picker
// comes up instead and this is not called.
async function pickSource(request, callback) {
  const l = await lang();
  if (process.platform === 'darwin' && ['denied', 'restricted'].includes(systemPreferences.getMediaAccessStatus('screen'))) {
    await dialog.showMessageBox(win, { type: 'info', message: say(l, 'Screen recording is not allowed'), detail: say(l, 'Allow PokéCal Tracker in System Settings, Privacy & Security, Screen Recording, then start it again.') });
    return callback(null);
  }
  // Asked again when nothing comes back: the first answer was now and then empty when tried.
  let sources = [];
  for (let i = 0; i < 3 && !sources.length; i++) {
    if (i) await new Promise((r) => setTimeout(r, 300));
    try { sources = await desktopCapturer.getSources({ types: ['window', 'screen'], thumbnailSize: THUMB }); } catch { /* none to offer */ }
  }
  const own = win.getMediaSourceId();
  const screens = sources.filter((s) => s.id.startsWith('screen:')), windows = sources.filter((s) => s.id.startsWith('window:') && s.id !== own && s.name);
  if (!screens.length && !windows.length) return callback(null);
  let picked = false;
  const item = (source, label) => ({ label, click: () => { picked = true; callback({ video: source }); } });
  Menu.buildFromTemplate([
    ...windows.map((s) => item(s, s.name.length > 80 ? `${s.name.slice(0, 79)}…` : s.name)),
    ...(windows.length && screens.length ? [{ type: 'separator' }] : []),
    ...screens.map((s, i) => item(s, screens.length > 1 ? say(l, 'Whole screen {n}', { n: i + 1 }) : say(l, 'Whole screen'))),
    { type: 'separator' }, { label: say(l, 'Cancel') },
  ]).popup({ window: win, callback: () => { setImmediate(() => { if (!picked) callback(null); }); } });
}

const ours = (url) => { try { return new URL(url).origin === origin; } catch { return false; } };

function openWindow() {
  win = new BrowserWindow({
    width: 1280, height: 900, minWidth: 480, minHeight: 480, title: NAME, autoHideMenuBar: true, show: false,
    // Behind the game most of the time: the page goes on looking at the picture at its own pace.
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload: join(here, 'preload.cjs'), backgroundThrottling: false },
  });
  win.once('ready-to-show', () => win.show());
  float(win);
  win.on('closed', () => { win = null; });
  const wc = win.webContents;
  // The pages stay the tracker's own; anything else is a link for the browser.
  wc.setWindowOpenHandler(({ url, frameName }) => {
    if (frameName === FLOAT && ours(url)) return { action: 'allow', overrideBrowserWindowOptions: FLOATING };
    if (/^https?:/i.test(url) && !ours(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e, url) => { if (!ours(url)) { e.preventDefault(); if (/^https?:/i.test(url)) shell.openExternal(url); } });
  // A page that feeds a live capture asks before it is left (beforeunload). A browser shows its own question then;
  // here nothing would, and the window would not close.
  wc.on('will-prevent-unload', (e) => {
    const l = pageLang ?? app.getLocale();
    const leave = dialog.showMessageBoxSync(win, { type: 'question', buttons: [say(l, 'Close'), say(l, 'Keep it open')], defaultId: 1, cancelId: 1, message: say(l, 'A live capture is running'), detail: say(l, 'Closing the window stops sharing, and the capture ends.') }) === 0;
    if (leave) e.preventDefault();
  });
  wc.on('dom-ready', () => { wc.executeJavaScript(CLOSED_PICKER).catch(() => {}); });
  wc.on('did-finish-load', lang);
  win.loadURL(`${origin}/`);
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => app.quit());
// Quitting (the menu, Cmd-Q, the Dock) goes through the window first, so a page that feeds a live capture is asked
// about as it is when the window is closed; with the window gone the server ends its work, then the app ends.
app.on('before-quit', (e) => {
  if (stopped) return;
  e.preventDefault();
  if (win) { win.close(); return; }
  if (quitting) return;
  quitting = true;
  stopServer().finally(() => { stopped = true; app.exit(0); });
});

// Not awaited at the top of the file: Electron holds "ready" back until this file has run to its end.
app.whenReady().then(async () => {
  try {
    origin = `http://127.0.0.1:${await startServer()}`;
  } catch (e) {
    dialog.showErrorBox(say(app.getLocale(), 'PokéCal Tracker could not start'), `${e.message}\n\n${say(app.getLocale(), 'The log has the details:')} ${logPath}`);
    app.exit(1);
    return;
  }
  // Nothing is granted to anything but the tracker's own pages.
  // What the tracker's own pages use: recording the screen (a shared window) and copying a team to the clipboard.
  const granted = (permission, url) => ours(url) && ['display-capture', 'media', 'clipboard-sanitized-write'].includes(permission);
  session.defaultSession.setPermissionCheckHandler((wc, permission, requestingOrigin) => granted(permission, requestingOrigin));
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => callback(granted(permission, details.requestingUrl ?? wc.getURL())));
  session.defaultSession.setDisplayMediaRequestHandler(pickSource, { useSystemPicker: true });
  // Electron's own menu has links to its site. macOS needs a menu for copy, paste and quit to have their keys.
  Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]) : null);
  openWindow();
});
