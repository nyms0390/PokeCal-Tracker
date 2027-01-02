// Where the game's window is on the screen, for the overlay that floats over it (desktop/float.mjs). Electron does not
// tell where another program's windows are, so a small program of the system's own prints them several times a second:
// one line a look, [[id, x, y, width, height], …], the frontmost window first. Nothing but ids and places is asked for,
// which needs no permission; no window's name or picture is read.
//   macOS    osascript (JavaScript), in points
//   Windows  powershell, in pixels (desktop/float.mjs turns them into the screen's own units)
//   Linux    xprop and xwininfo, where they are installed: for trying the app where it is developed
import { spawn } from 'node:child_process';

export const EVERY_MS = 150;
// The copied list may not be given back by the script's bridge: the macOS program is started anew now and then.
const RENEW_MS = 5 * 60_000;

// 17: on screen, without the desktop's own. Layer 0 is where programs have their windows; menus, the Dock and floating
// panels have others.
const MAC = `ObjC.import('Foundation'); ObjC.import('CoreGraphics');
function run() {
  const out = $.NSFileHandle.fileHandleWithStandardOutput;
  for (;;) {
    const list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(17, 0))) || [];
    const line = JSON.stringify(list.filter((w) => w.kCGWindowLayer === 0 && w.kCGWindowAlpha > 0).map((w) => { const b = w.kCGWindowBounds; return [w.kCGWindowNumber, b.X, b.Y, b.Width, b.Height]; })) + '\\n';
    out.writeData($(line).dataUsingEncoding($.NSUTF8StringEncoding));
    delay(${EVERY_MS / 1000});
  }
}`;
// Cloaked windows (other virtual desktops, sleeping Store apps) and minimized ones are not on the screen. Windows that
// clicks go through (0x20: a recorder's or a graphics card's layer over everything) cover nothing.
const WINDOWS = `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class Shown {
  [StructLayout(LayoutKind.Sequential)] public struct R { public int L, T, Rt, B; }
  delegate bool Each(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each f, IntPtr p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out R r, int n);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int n);
  public static string List() {
    var all = new List<string>();
    EnumWindows((h, p) => {
      R r; int cloaked = 0;
      if (!IsWindowVisible(h) || IsIconic(h) || (GetWindowLong(h, -20) & 0x20) != 0) return true;
      if (DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0) return true;
      if (DwmGetWindowAttribute(h, 9, out r, 16) != 0 || r.Rt <= r.L || r.B <= r.T) return true;
      all.Add("[" + h.ToInt64() + "," + r.L + "," + r.T + "," + (r.Rt - r.L) + "," + (r.B - r.T) + "]");
      return true;
    }, IntPtr.Zero);
    return "[" + string.Join(",", all) + "]";
  }
}
'@
while ($true) { [Console]::Out.WriteLine([Shown]::List()); [Console]::Out.Flush(); Start-Sleep -Milliseconds ${EVERY_MS} }`;
const LINUX = `while :; do
  s=
  for id in $(xprop -root _NET_CLIENT_LIST_STACKING 2>/dev/null | sed 's/.*#//; s/,/ /g'); do
    w=$(xwininfo -id "$id" 2>/dev/null | awk '/Absolute upper-left X/{x=$4} /Absolute upper-left Y/{y=$4} /Width:/{w=$2} /Height:/{h=$2} /IsViewable/{v=1} END{if(v)print x","y","w","h}')
    [ -n "$w" ] && s="[$((id)),$w]\${s:+,$s}"
  done
  echo "[$s]" || exit
  sleep ${EVERY_MS / 1000}
done`;

const PROGRAM = {
  darwin: () => ['/usr/bin/osascript', ['-l', 'JavaScript', '-e', MAC]],
  win32: () => ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(WINDOWS, 'utf16le').toString('base64')]],
  linux: () => ['/bin/sh', ['-c', LINUX]],
};

// Calls onWindows with [{ id, x, y, width, height }], frontmost first, every look; onEnd when no more will come. Returns a
// function that ends it.
export function watchWindows(onWindows, onEnd = () => {}, platform = process.platform) {
  let child = null, renew = null, over = false;
  const end = () => { if (over) return; over = true; clearTimeout(renew); child?.kill(); };
  const start = () => {
    const mine = child = spawn(...PROGRAM[platform](), { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    let rest = '';
    mine.stdout.setEncoding('utf8');
    mine.stdout.on('data', (d) => {
      const lines = (rest + d).split('\n');
      rest = lines.pop();
      if (over || child !== mine || !lines.length) return;
      let list;
      try { list = JSON.parse(lines.at(-1)); } catch { return; }
      onWindows(list.map(([id, x, y, width, height]) => ({ id, x, y, width, height })));
    });
    const gone = () => { if (!over && child === mine) { end(); onEnd(); } };
    mine.once('error', gone); mine.once('exit', gone);
    if (platform === 'darwin') renew = setTimeout(() => { start(); mine.kill(); }, RENEW_MS);
  };
  if (!PROGRAM[platform]) { over = true; queueMicrotask(onEnd); } else start();
  return end;
}

// ---------- which window, and where on it ----------

const SHAPE = 0.01, SCALE = 0.02; // a pixel of rounding, in shares of a side
// The window whose picture is shared, told by its shape, for a share that does not say which window it
// is of: of the windows of the picture's shape the one the picture is an exact copy of (as large, at the
// screen's scale), else the frontmost.
export function windowOf(windows, { width, height }, scale = 1) {
  const like = windows.filter((w) => Math.abs((w.width / w.height) / (width / height) - 1) < SHAPE);
  return like.find((w) => Math.abs(width / (w.width * scale) - 1) < SCALE) ?? like[0] ?? null;
}

// The id a shared window goes by ("window:123:0"); null for a screen.
export const idOf = (source) => { const m = /^window:(\d+):/.exec(source ?? ''); return m ? Number(m[1]) : null; };

// Whether a picture that names no window is a whole screen's. The overlay must not stand on that: the reader would read it.
// A window that fills the screen looks the same and is taken for one too.
export const isScreen = ({ width, height }, displays) => displays.some((d) => Math.abs(width / (d.size.width * d.scaleFactor) - 1) < SCALE && Math.abs(height / (d.size.height * d.scaleFactor) - 1) < SCALE);

const COVERED = 1 / 3; // the share of the game other windows may cover with the overlay still shown
// Where the overlay goes: the game's box (`area`, in fractions of the window) on the screen, or null while the window is
// not there or other windows cover the game. `own`: the overlay's own window.
export function placeOver(windows, id, area, own) {
  const at = windows.findIndex((w) => w.id === id);
  if (at < 0) return null;
  const w = windows[at], box = { x: w.x + area.x * w.width, y: w.y + area.y * w.height, width: area.w * w.width, height: area.h * w.height };
  const side = (a, al, b, bl) => Math.max(0, Math.min(a + al, b + bl) - Math.max(a, b));
  const covers = (o) => (side(o.x, o.width, box.x, box.width) * side(o.y, o.height, box.y, box.height)) / (box.width * box.height);
  return windows.slice(0, at).some((o) => o.id !== own && covers(o) > COVERED) ? null : box;
}
