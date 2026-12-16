const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { desktopAcrylicHost, createDesktopAcrylicHost } = require('../desktop-acrylic.cjs');
const { sourceFor, gsettingsValue, createMicaWallpaperReader, wallpaperOrigin, observeWallpaperGeometry, createWallpaperPlacementMailbox } = require('../mica-wallpaper.cjs');

function windowMock() {
  return Object.assign(new EventEmitter(), {
    calls: [], isDestroyed: () => false,
    getBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }),
    setVibrancy(value) { this.calls.push(['vibrancy', value]); },
    setBackgroundColor(value) { this.calls.push(['background', value]); },
    getNativeWindowHandle: () => Buffer.from([55, 1, 0, 0]),
  });
}
test('macOS Acrylic only makes the window transparent after native material is selected', async () => {
  const host = createDesktopAcrylicHost({ platform: 'darwin' }), window = windowMock();
  assert.equal(await host.apply(window, true, 'Dark', 'Base'), true);
  assert.deepEqual(window.calls, [['vibrancy', 'under-window'], ['background', '#00000000']]);
  await host.apply(window, false, 'Dark', 'none');
  assert.deepEqual(window.calls.slice(2), [['background', '#202020'], ['vibrancy', null]]);
});
test('KDE X11 sets the blur region on our own window; GNOME Wayland is never declared acrylic', async () => {
  const calls = [], window = windowMock();
  const execute = async (_command, args) => {
    calls.push(args);
    return { stdout: args[0] === '-root' ? '_KDE_NET_WM_BLUR_BEHIND_REGION(CARDINAL) = 0\n' : '' };
  };
  const host = createDesktopAcrylicHost({ platform: 'linux', environment: { DISPLAY: ':1', XDG_SESSION_TYPE: 'x11', XDG_CURRENT_DESKTOP: 'KDE' }, execute,
    screen: { getDisplayMatching: () => ({ scaleFactor: 1.25 }) } });
  await host.initialize();
  assert.equal(host.transparentWindows(), true);
  assert.equal(await host.apply(window, true, 'Light', 'Thin'), true);
  assert.deepEqual(calls[1], ['-id', '0x137', '-f', '_KDE_NET_WM_BLUR_BEHIND_REGION', '32c', '-set', '_KDE_NET_WM_BLUR_BEHIND_REGION', '0, 0, 1000, 750']);
  await host.apply(window, false, 'Light', 'none');
  assert.deepEqual(calls[2].slice(2), ['-remove', '_KDE_NET_WM_BLUR_BEHIND_REGION']);
  const wan = createDesktopAcrylicHost({ platform: 'linux', environment: { DISPLAY: ':1', XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' }, execute });
  await wan.initialize();
  assert.equal(await wan.apply(window, true, 'Light', 'Base'), false);
  assert.equal(calls.length, 3);
});
test('GNOME Mica reads dark wallpaper, fit and fallback, and rejects a remote URL', async () => {
  const { pathToFileURL } = require('node:url'), path = require('node:path');
  const file = path.resolve('a wallpaper.png');
  const settings = { 'picture-options': "'zoom'", 'primary-color': "'#101010'", 'picture-uri-dark': "'" + pathToFileURL(file).href + "'", 'picture-uri': "'https://example.invalid/wall.jpg'" };
  const command = async (_bin, args) => ({ stdout: settings[args[2]] || "''" });
  assert.equal(gsettingsValue("'path\\'s'"), "path's");
  assert.deepEqual(await sourceFor('linux', 1, true, command, { XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' }), { filename: file, Fit: 'cover', Spanned: false, Fill: '#101010' });
  assert.equal(await sourceFor('linux', 1, false, command, { XDG_CURRENT_DESKTOP: 'GNOME' }), null);
  assert.equal(await sourceFor('linux', 1, true, command, { XDG_CURRENT_DESKTOP: 'KDE' }), null);
  settings['color-scheme'] = "'prefer-dark'";
  assert.equal((await sourceFor('linux', 1, false, command, { XDG_CURRENT_DESKTOP: 'GNOME' })).filename, file);
  settings['color-scheme'] = "'prefer-light'";
  assert.equal(await sourceFor('linux', 1, true, command, { XDG_CURRENT_DESKTOP: 'GNOME' }), null);
});
test('Windows Mica never consults a user wallpaper reader', async () => {
  const get = createMicaWallpaperReader({ platform: 'win32' });
  assert.equal(await get(null, 'Light'), null);
});


test('Ubuntu Mica refreshes after settings and extensionless image changes without moving', async () => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const { pathToFileURL } = require('node:url');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wow-wallpaper-fixture-'));
  const colors = [path.join(dir, 'initial-wallpaper'), path.join(dir, 'updated-wallpaper')];
  const image = color => Buffer.from([0xff, 0xd8, 0xff, color, 0, 0, 0, 0]);
  await Promise.all(colors.map((file, i) => fs.writeFile(file, image(i + 1))));
  const monitors = [];
  const children = () => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), kill() {} });
    monitors.push(child);
    return child;
  };
  let selected = 0;
  const frame = { x: 0, y: 0, width: 800, height: 600 };
  const win = Object.assign(windowMock(), { getContentBounds: () => frame, webContents: { getZoomFactor: () => 1 } });
  const reader = createMicaWallpaperReader({
    platform: 'linux', environment: { XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' }, spawnProcess: children,
    command: async (_bin, args) => ({ stdout: ({ 'picture-uri': "'" + pathToFileURL(colors[selected]).href + "'", 'picture-options': "'zoom'", 'color-scheme': "'default'" })[args[2]] ?? '' }),
    screen: { getDisplayMatching: () => ({ id: 1, bounds: frame }) },
    nativeImage: { createFromBuffer: data => ({ isEmpty: () => false, getSize: () => ({ width: 1, height: 1 }), toJPEG: () => data }) },
  });
  let notify = () => {};
  const detach = reader.Watch(() => notify());
  const change = async action => {
    const refresh = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('wallpaper update timed out')), 3000);
      notify = () => { clearTimeout(timeout); resolve(); };
    });
    await action();
    await refresh;
  };
  try {
    const first = await reader(win, 'Dark');
    assert.ok(first.Image.startsWith('data:image/jpeg;base64,'));
    assert.deepEqual(first.Geometry, {
      Display: { X: 0, Y: 0, Width: 800, Height: 600 },
      Content: { X: 0, Y: 0, Width: 800, Height: 600 },
      ZoomFactor: 1, Origin: 'Unknown',
    });
    assert.equal((await reader(win, 'Dark', first.Revision)).Image, undefined);
    await change(() => { selected = 1; monitors[0].stdout.emit('data', 'picture-uri update'); });
    const second = await reader(win, 'Dark', first.Revision);
    assert.notEqual(second.Image, first.Image);
    await change(() => fs.writeFile(colors[1], image(3)));
    assert.notEqual((await reader(win, 'Dark', second.Revision)).Image, second.Image);
  } finally {
    detach();
    await Promise.all(colors.map(file => fs.unlink(file)));
    await fs.rmdir(dir);
  }
});

test('Wallpaper global geometry distinguishes native Wayland from XWayland', () => {
  const wayland = { XDG_SESSION_TYPE: 'wayland', DISPLAY: ':0', WAYLAND_DISPLAY: 'wayland-0' };
  assert.equal(wallpaperOrigin('linux', wayland, ''), 'Unknown');
  assert.equal(wallpaperOrigin('linux', wayland, 'auto'), 'Unknown');
  assert.equal(wallpaperOrigin('linux', wayland, 'x11'), 'Known');
  assert.equal(wallpaperOrigin('linux', { XDG_SESSION_TYPE: 'x11' }, 'wayland'), 'Unknown');
  assert.equal(wallpaperOrigin('linux', { DISPLAY: ':0' }), 'Known');
  assert.equal(wallpaperOrigin('darwin', {}), 'Known');
});
test('Gallery sends bounded live geometry updates even when XWayland delays move events', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let x = 0; const reported = [];
  const win = Object.assign(windowMock(), { getContentBounds: () => ({x, y: 0, width: 800, height: 600}) });
  const tracking = observeWallpaperGeometry(win, () => reported.push(x), { poll: true, delay: 38 });
  for (const next of [20, 40, 60, 80]) {
    x = next;
    t.mock.timers.tick(38);
  }
  assert.deepEqual(reported,[20,40,60,80]);
  x = 92;
  win.emit('move'); win.emit('move'); win.emit('move');
  assert.deepEqual(reported,[20,40,60,80]);
  t.mock.timers.tick(38);
  assert.deepEqual(reported,[20,40,60,80,92]);
  tracking.close();
  x = 100;
  win.emit('move');
  t.mock.timers.tick(114);
  assert.deepEqual(reported,[20,40,60,80,92]);
});
test('Linux low latency publishes native moves immediately and samples each changed focused position only once', t => {
  t.mock.timers.enable({apis:['setTimeout','setInterval']});
  let x=0, focused=true, shown=true;
  const reported=[];
  const win=Object.assign(windowMock(),{
    getContentBounds:()=>({x,y:0,width:800,height:600}),isFocused:()=>focused,isVisible:()=>shown,
  });
  const tracking=observeWallpaperGeometry(win,()=>reported.push(x),{poll:true,delay:16,pollInterval:8,immediate:true});
  x=18;win.emit('move');win.emit('move');
  assert.deepEqual(reported,[18]);
  x=32;t.mock.timers.tick(8);
  assert.deepEqual(reported,[18,32]);
  focused=false;x=48;t.mock.timers.tick(16);
  assert.deepEqual(reported,[18,32]);
  shown=false;win.emit('resize');
  assert.deepEqual(reported,[18,32]);
  shown=true;focused=true;t.mock.timers.tick(8);
  assert.deepEqual(reported,[18,32,48]);
  tracking.close();
  x=92;t.mock.timers.tick(160);win.emit('move');
  assert.deepEqual(reported,[18,32,48]);
});

test('a blocked renderer receives only the latest wallpaper position after its earlier frame',()=>{
  const messages=[];
  const slot=createWallpaperPlacementMailbox((position,ticket)=>messages.push([position,ticket]));
  slot.offer(1);
  for(let i=2;i<=80;i++)slot.offer(i);
  assert.deepEqual(messages,[[1,1]]);
  slot.ack(99); assert.deepEqual(messages,[[1,1]]);
  slot.ack(1); assert.deepEqual(messages,[[1,1],[80,2]]);
  slot.reset();slot.offer(90);slot.offer(99);
  slot.ack(2);assert.deepEqual(messages,[[1,1],[80,2],[90,3]]);
  slot.ack(3);assert.deepEqual(messages,[[1,1],[80,2],[90,3],[99,4]]);
});
