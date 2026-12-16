'use strict';
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs/promises');
const { watch } = require('node:fs');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const run = promisify(execFile);

const appKitWallpaper = [
  "ObjC.import('AppKit')",
  "function run(argv) {",
  "  var wanted = String(argv[0]); var screens = $.NSScreen.screens; var ws = $.NSWorkspace.sharedWorkspace;",
  "  for (var i = 0; i < Number(screens.count); i++) {",
  "    var s = screens.objectAtIndex(i);",
  "    var id = s.deviceDescription.objectForKey('NSScreenNumber');",
  "    if (String(ObjC.unwrap(id)) !== wanted && (wanted !== 'primary' || i !== 0)) continue;",
  "    var url = ws.desktopImageURLForScreen(s);",
  "    var p = ObjC.unwrap(url.path);",
  "    if (typeof p === 'string' && p.length) return p;",
  "  }",
  "  return '';",
  "}"
].join('\n');

const fitModes = { zoom: 'cover', scaled: 'contain', stretched: 'stretch', centered: 'center', wallpaper: 'tile', spanned: 'cover' };
function gsettingsValue(output) {
  const raw = output.trim();
  const m = /^(['"])([\s\S]*)\1$/.exec(raw);
  return m ? m[2].replace(/\\(['"\\])/g, '$1') : '';
}
function localPicture(uri) {
  try {
    const value = new URL(uri);
    if (value.protocol !== 'file:' || (value.hostname && value.hostname !== 'localhost') || value.search || value.hash) return null;
    return fileURLToPath(value);
  } catch { return null; }
}
async function sourceFor(platform, display, dark, command = run, environment = process.env) {
  const query = async (bin, args) => {
    try { return (await command(bin, args, { timeout: 2200, maxBuffer: 8192, encoding: 'utf8' })).stdout.trim(); }
    catch { return ''; }
  };
  if (platform === 'darwin') {
    const filename = await query('/usr/bin/osascript', ['-l', 'JavaScript', '-e', appKitWallpaper, String(display)]);
    return filename && path.isAbsolute(filename) ? { filename, Fit: 'cover' } : null;
  }
  if (platform !== 'linux' || !/(?:^|:)(?:gnome|ubuntu|pop)(?:$|:)/i.test(environment.XDG_CURRENT_DESKTOP || '')) return null;
  const colorSchema = 'org.gnome.desktop.background';
  const get = async key => gsettingsValue(await query('gsettings', ['get', colorSchema, key]));
  const [options, primary, darkUri, baseUri, appearance] = await Promise.all([
    get('picture-options'), get('primary-color'), get('picture-uri-dark'), get('picture-uri'),
    query('gsettings', ['get', 'org.gnome.desktop.interface', 'color-scheme']),
  ]);
  // The system selects the visible wallpaper independently of in-app tint.
  const colorScheme = gsettingsValue(appearance); 
  const desktopDark = colorScheme ? colorScheme === 'prefer-dark' : dark;
  if (options === 'none') return null;
  const filename = (desktopDark ? localPicture(darkUri) : null) || localPicture(baseUri);
  const Fill = /^#[\da-f]{6}$/i.test(primary) ? primary : undefined;
  return filename ? { filename, Fit: fitModes[options] || 'cover', Spanned: options === 'spanned', Fill } : null;
}

function wallpaperOrigin(platform, environment = process.env, ozone = '') {
  if (platform !== 'linux') return 'Known';
  const backend = ozone.toLowerCase();
  if (backend === 'x11') return 'Known';
  if (backend === 'wayland') return 'Unknown';
  const session = (environment.XDG_SESSION_TYPE || '').toLowerCase();
  if (session === 'x11') return 'Known';
  if (session === 'wayland' || environment.WAYLAND_DISPLAY || environment.WAYLAND_SOCKET) return 'Unknown';
  return environment.DISPLAY ? 'Known' : 'Unknown';
}
const geometryRect = ({x, y, width, height}) => ({ X: x, Y: y, Width: width, Height: height });

/** Main process only. Renderer receives image bytes, never wallpaper paths or filesystem access. */
function createMicaWallpaperReader({ nativeImage, screen, platform = process.platform, environment = process.env, command = run, spawnProcess = spawn, ozonePlatform = () => "" }) {
  const sources = new Map(), pictures = new Map(), windowSources = new WeakMap();
  let nextRevision = 0;
  let currentFile, fileWatcher, notify, pending, children = [];
  const changed = () => {
    sources.clear();
    if (!notify) return;
    clearTimeout(pending);
    pending = setTimeout(() => { pending = undefined; notify?.(); }, 130);
    pending.unref?.();
  };
  const watchFile = filename => {
    if (!notify || currentFile === filename) return;
    fileWatcher?.close();
    fileWatcher = undefined;
    currentFile = filename;
    if (!filename) return;
    try {
      // GNOME can replace the file atomically without changing its settings URI.
      fileWatcher = watch(path.dirname(filename), { persistent: false }, (_type, leaf) => {
        if (!leaf || leaf.toString() === path.basename(filename)) changed();
      });
      fileWatcher.on('error', () => { fileWatcher?.close(); fileWatcher = undefined; currentFile = undefined; });
    } catch { currentFile = undefined; /* Periodic refresh still checks the file. */ }
  };
  const retained = (cache, key, value, max) => { cache.set(key, value); if (cache.size > max) cache.delete(cache.keys().next().value); return value; };
  async function loadPicture(source) {
    const absolute = source.filename;
    const namedImage = /\.(?:png|jpe?g|webp|bmp|gif|heic|heif|tiff?)$/i.test(absolute);
    const stat = await fs.stat(absolute);
    if (!stat.isFile() || stat.size > 80 * 1024 * 1024) return null;
    const key = JSON.stringify([absolute, stat.dev, stat.ino, stat.mtimeMs, stat.ctimeMs, stat.size]);
    return pictures.get(key) || retained(pictures, key, (async () => {
      let bitmap;
      if (namedImage) {
        bitmap = nativeImage.createFromPath(absolute);
      } else {
        // GNOME can store a JPEG or PNG at an extensionless path.
        // Check the signature before passing an unexpected filename to the image decoder.
        const file = await fs.open(absolute, 'r');
        try {
          const info = await file.stat();
          if (!info.isFile() || info.size < 8 || info.size > 80 * 1024 * 1024 || info.size !== stat.size || info.mtimeMs !== stat.mtimeMs || info.ino !== stat.ino || info.dev !== stat.dev) return null;
          const header = Buffer.alloc(8);
          const { bytesRead } = await file.read(header, 0, header.length, 0);
          if (bytesRead !== header.length) return null;
          const png = header.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
          const jpeg = header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff;
          if (!png && !jpeg) return null;
          const bytes = Buffer.alloc(info.size);
          let offset = 0;
          while (offset < bytes.length) {
            const { bytesRead: count } = await file.read(bytes, offset, bytes.length - offset, offset);
            if (!count) return null;
            offset += count;
          }
          bitmap = nativeImage.createFromBuffer(bytes);
        } finally { await file.close(); }
      }
      // AppKit can point at a HEIC wallpaper Electron cannot decode. Use the still image, not a screen capture.
      if (bitmap.isEmpty() && platform === 'darwin') {
        const os = require('node:os');
        const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'winui-mica-'));
        const file = path.join(tmp, 'wallpaper.png');
        try {
          await run('/usr/bin/sips', ['-Z', '1600', '-s', 'format', 'png', absolute, '--out', file], { timeout: 5000, maxBuffer: 8192 });
          bitmap = nativeImage.createFromPath(file);
        } finally { await fs.rm(file, { force: true }); await fs.rmdir(tmp); }
      }
      if (bitmap.isEmpty()) return null;
      const size = bitmap.getSize();
      if (size.width <= 0 || size.height <= 0) return null;
      if (Math.max(size.width, size.height) > 1600) bitmap = bitmap.resize(size.width > size.height ? { width: 1600 } : { height: 1600 });
      const encoded = bitmap.toJPEG(86);
      return encoded.length ? { Image: 'data:image/jpeg;base64,' + encoded.toString('base64'), Revision: String(++nextRevision) } : null;
    })().catch(() => null), 8);
  }
  const geometry = (win, source) => {
    const content = win.getContentBounds(), current = screen.getDisplayMatching(win.getBounds());
    let box = current.bounds;
    if (source?.Spanned) {
      const displays = screen.getAllDisplays().map(item => item.bounds);
      const x = Math.min(...displays.map(r => r.x)), y = Math.min(...displays.map(r => r.y));
      box = { x, y, width: Math.max(...displays.map(r => r.x + r.width)) - x, height: Math.max(...displays.map(r => r.y + r.height)) - y };
    }
    return { Display: geometryRect(box), Content: geometryRect(content), ZoomFactor: win.webContents.getZoomFactor() || 1,
      Origin: wallpaperOrigin(platform, environment, ozonePlatform()) };
  };
  const read = async (win, theme, knownRevision) => {
    if (platform !== 'darwin' && platform !== 'linux') return null;
    try {
      const current = screen.getDisplayMatching(win.getBounds());
      // Chromium and NSScreen use the native display ID on macOS.
      const display = current.id, dark = theme === 'Dark';
      const id = platform === 'darwin' ? display : 'desktop';
      const key = id + ':' + dark;
      let selection = sources.get(key);
      if (!selection || Date.now() - selection.time > 3500)
        selection = retained(sources, key, { time: Date.now(), value: sourceFor(platform, id, dark, command, environment) }, 16);
      let source = await selection.value;
      if (!source && platform === 'darwin' && screen.getAllDisplays().length === 1) source = await sourceFor(platform, 'primary', dark, command, environment);
      if (platform === 'linux') watchFile(source?.filename);
      if (!source) return null;
      const pixels = await loadPicture(source);
      if (!pixels || win.isDestroyed()) return null;
      windowSources.set(win, source);
      const Geometry = geometry(win, source), { Display: d, Content: c, ZoomFactor: zoom } = Geometry;
      return { Revision: pixels.Revision, ...(knownRevision !== pixels.Revision ? { Image: pixels.Image } : {}),
        X: (d.X - c.X) / zoom, Y: (d.Y - c.Y) / zoom,
        Width: d.Width / zoom, Height: d.Height / zoom, Fit: source.Fit, Fill: source.Fill, Geometry };
    } catch { return null; }
  };
  read.Geometry = win => {
    if (!windowSources.has(win)) return null;
    try { return geometry(win, windowSources.get(win)); } catch { return null; }
  };
  read.Watch = listener => {
    if (platform !== 'linux' || !/(?:^|:)(?:gnome|ubuntu|pop)(?:$|:)/i.test(environment.XDG_CURRENT_DESKTOP || '')) return () => {};
    notify = listener;
    for (const args of [['monitor', 'org.gnome.desktop.background'], ['monitor', 'org.gnome.desktop.interface', 'color-scheme']]) {
      const child = spawnProcess('gsettings', args, { stdio: ['ignore', 'pipe', 'ignore'] });
      child.on('error', () => {}); // Fall back to refreshing on a timer.
      child.stdout.on('data', changed);
      children.push(child);
    }
    return () => {
      notify = undefined;
      clearTimeout(pending);
      fileWatcher?.close();
      fileWatcher = undefined;
      currentFile = undefined;
      for (const child of children) child.kill();
      children = [];
    };
  };
  return read;
}

/** XWayland can defer Electron's move event until mouse-up. Poll only the client
 * bounds after the window requests Mica, and publish a true frame throttle. */
function observeWallpaperGeometry(win, publish, { poll = false, delay = 38, immediate = false, pollInterval = delay } = {}) {
  let pending = false, gate, lastBounds;
  const signature = () => {
    const {x, y, width, height} = win.getContentBounds();
    return [x, y, width, height].join(':');
  };
  const emit = () => {
    if (win.isDestroyed()) return;
    begin();
    publish();
  };
  const begin = () => {
    gate = setTimeout(() => {
      gate = undefined;
      if (!pending) return;
      pending = false;
      emit();
    }, delay);
    gate.unref?.();
  };
  const invalidate = () => {
    if (win.isDestroyed()) return;
    // XWayland's event and sampling paths must not stack two frame delays.
    // Resolve the newest bounds and send immediately; the renderer applies a
    // retained-layer transform, not a wallpaper read or repaint.
    if (immediate) { publish(); return; }
    if (gate) { pending = true; return; }
    emit();
  };
  const boundsChanged = () => {
    if (win.isDestroyed() || win.isMinimized?.() || win.isVisible?.() === false) return;
    const next = signature();
    if (next === lastBounds) return;
    lastBounds = next;
    invalidate();
  };
  lastBounds = signature();
  const timer = poll ? setInterval(() => {
    if (immediate && win.isFocused?.() === false) return;
    boundsChanged();
  }, pollInterval) : undefined;
  timer?.unref?.();
  win.on('move', boundsChanged); win.on('resize', boundsChanged);
  return { invalidate, close() {
    clearInterval(timer); clearTimeout(gate);
    win.off('move', boundsChanged); win.off('resize', boundsChanged);
    pending = false;
  }};
}
// Movement is replaceable state. Limit IPC to one in-flight position, and
// replace any pending position instead of asking the renderer to replay it.
function createWallpaperPlacementMailbox(send) {
  let sequence=0, inflight=0, latest;
  const flush=()=>{
    if (inflight || latest===undefined) return;
    const value=latest; latest=undefined;
    inflight=++sequence;
    send(value,inflight);
  };
  return {
    offer(value) { latest=value; flush(); },
    ack(ticket) { if (ticket!==inflight||!inflight) return; inflight=0; flush(); },
    reset() { latest=undefined; inflight=0; },
  };
}
module.exports = { createWallpaperPlacementMailbox, createMicaWallpaperReader, gsettingsValue, sourceFor, wallpaperOrigin, observeWallpaperGeometry };

