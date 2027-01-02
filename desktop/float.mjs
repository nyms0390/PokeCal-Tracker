// The overlay floating over the game's own window: a see-through window without a frame, above the others, that clicks go
// through. The Battle page opens it (window.open with preload.cjs's name) and draws in it (ui/public/overlay.js); this
// file keeps it on the game's box in the shared window, and away while that window is closed, minimized, on another
// desktop or behind other windows.
import { ipcMain, screen } from 'electron';
import { idOf, placeOver, watchWindows, windowOf } from './game-window.mjs';

export const NAME = 'pokecal-float';
// 'panel': over another program's full screen on macOS, and never the active window.
export const OPTIONS = {
  show: false, frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false, resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
  focusable: false, skipTaskbar: true, alwaysOnTop: true, roundedCorners: false, minWidth: 0, minHeight: 0, ...(process.platform === 'darwin' ? { type: 'panel' } : {}),
};

// For the tracker's window.
export function float(win) {
  let over = null, want = null, guess = null, endWatch = null, found = null, at = null;
  const say = (now) => { if (now !== found) { found = now; if (!win.isDestroyed()) win.webContents.send('float-found', now); } };
  const close = () => { endWatch?.(); endWatch = null; if (over && !over.isDestroyed()) over.close(); over = null; want = guess = at = found = null; };

  function look(windows) {
    if (!over || over.isDestroyed() || !want) return;
    const own = idOf(over.getMediaSourceId()), mine = [own, idOf(win.getMediaSourceId())];
    if (process.platform === 'win32') windows = windows.map((w) => ({ ...w, ...screen.screenToDipRect(null, w) }));
    // The share names its window, but a pick in the system's own list may not: then the window is told by its picture, once.
    const named = idOf(want.source);
    let id = guess;
    if (windows.some((w) => w.id === named)) { id = guess = named; } else if (id == null) id = guess = windowOf(windows.filter((w) => !mine.includes(w.id)), want, screen.getPrimaryDisplay().scaleFactor)?.id ?? null;
    say(id != null);
    const box = id == null ? null : placeOver(windows, id, want.area, own);
    if (!box) { if (at) { at = null; over.hide(); } return; }
    const next = Object.fromEntries(Object.entries(box).map(([k, v]) => [k, Math.round(v)]));
    if (at && Object.keys(next).every((k) => next[k] === at[k])) return;
    over.setBounds(next);
    if (!at) over.showInactive();
    at = next;
  }

  const mine = (e) => e.sender === win.webContents;
  const place = (e, about) => {
    if (!mine(e)) return;
    if (!about) { close(); return; }
    if (about.share !== want?.share) guess = found = null;
    want = about;
    endWatch ??= watchWindows(look, () => { endWatch = null; say(false); });
  };
  const hold = (e, on) => { if (mine(e) && over && !over.isDestroyed()) over.setIgnoreMouseEvents(!on, { forward: true }); };
  ipcMain.on('float-place', place); ipcMain.on('float-hold', hold);

  win.webContents.on('did-create-window', (made, { frameName }) => {
    if (frameName !== NAME) return;
    over = made; at = null;
    over.setAlwaysOnTop(true, 'screen-saver');
    if (process.platform === 'darwin') over.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    over.setIgnoreMouseEvents(true, { forward: true });
    over.on('closed', () => { if (over === made) { over = null; close(); } });
  });
  win.webContents.on('did-start-navigation', (d) => { if (d.isMainFrame && !d.isSameDocument) close(); });
  win.on('closed', () => { close(); ipcMain.off('float-place', place); ipcMain.off('float-hold', hold); });
}
