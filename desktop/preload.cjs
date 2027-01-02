// What the app gives the Battle page beyond a browser: a see-through window that stays on the game's window
// (desktop/float.mjs). ui/public/overlay.js opens it and draws in it. A page in a browser has no `pokecalFloat`.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pokecalFloat', {
  name: 'pokecal-float', // window.open's name for it
  // { share, source, width, height, area }: the share's name, what it says it shows ("window:123:0"), its picture's size
  // and the game's box in it; null ends it.
  place: (about) => ipcRenderer.send('float-place', about),
  // Whether a click in the floating window is for it (a section's ×) or goes through to the game.
  hold: (on) => ipcRenderer.send('float-hold', on),
  // found: whether the shared window is known. Called when that changes.
  onFound: (f) => { ipcRenderer.on('float-found', (_, found) => f(found)); },
});
