'use strict';
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);
const atom = '_KDE_NET_WM_BLUR_BEHIND_REGION';

function createDesktopAcrylicHost({ platform = process.platform, environment = process.env, execute = run, screen } = {}) {
  const isX11Kde = platform === 'linux' && !!environment.DISPLAY &&
    environment.XDG_SESSION_TYPE === 'x11' && /(?:^|:)(?:kde|plasma)(?:$|:)/i.test(environment.XDG_CURRENT_DESKTOP || '');
  let x11 = false;
  const active = new WeakMap();
  const watching = new WeakSet();
  const getProp = async (...args) => (await execute('xprop', args, { timeout: 1200, maxBuffer: 16384 })).stdout;
  async function initialize() {
    if (!isX11Kde) return;
    try {
      // KWin exposes this on the root only when the Blur effect is enabled.
      const root = await getProp('-root', '_NET_SUPPORTED', atom);
      x11 = root.split(/\r?\n/).some(line => line.startsWith(atom + '(') && !/not found|no such atom/i.test(line)) ||
        root.split(/\r?\n/).some(line => line.startsWith('_NET_SUPPORTED(') && line.split(/[, =]+/).includes(atom));
    } catch { x11 = false; }
  }
  function supports(win) {
    return platform === 'darwin' ? typeof win.setVibrancy === 'function' : x11;
  }
  const idFor = win => '0x' + win.getNativeWindowHandle().readUInt32LE(0).toString(16);
  function resizeBlur(win) {
    const size = win.getBounds();
    // X11 uses device pixels; scale factor, not the renderer's zoom.
    const displayScale = screen?.getDisplayMatching(size).scaleFactor || 1;
    const width = Math.max(1, Math.ceil(size.width * displayScale));
    const height = Math.max(1, Math.ceil(size.height * displayScale));
    return getProp('-id', idFor(win), '-f', atom, '32c', '-set', atom, [0, 0, width, height].join(', '));
  }
  async function apply(win, enabled, theme, kind) {
    const fallback = theme === 'Dark' ? '#202020' : '#f3f3f3';
    const prior = active.get(win);
    if (!enabled) {
      if (!prior) return true;
      active.delete(win);
      win.setBackgroundColor(fallback);
      if (platform === 'darwin') win.setVibrancy(null);
      else if (x11) await getProp('-id', idFor(win), '-remove', atom).catch(() => undefined);
      return true;
    }
    if (!supports(win)) return false;
    if (prior === kind) return true;
    try {
      if (platform === 'darwin') win.setVibrancy('under-window');
      else await resizeBlur(win);
      if (win.isDestroyed()) return false;
      win.setBackgroundColor('#00000000');
      active.set(win, kind);
      if (x11 && !watching.has(win)) {
        watching.add(win);
        win.on('resize', () => { if (active.has(win) && !win.isDestroyed()) void resizeBlur(win).catch(() => { void apply(win, false, theme, kind); }); });
      }
      return true;
    } catch {
      active.delete(win);
      if (!win.isDestroyed()) {
        win.setBackgroundColor(fallback);
        if (platform === 'darwin') try { win.setVibrancy(null); } catch {}
      }
      return false;
    }
  }
  return { initialize, supports, apply, isActive: win => active.has(win), transparentWindows: () => x11 };
}
module.exports = { createDesktopAcrylicHost };

