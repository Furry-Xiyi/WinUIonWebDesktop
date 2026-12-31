const fs = require('node:fs')
const path = require('node:path')
const { release: osRelease } = require('node:os')
const { pathToFileURL } = require('node:url')
const { app, BrowserWindow, ipcMain, Menu, dialog, clipboard, ClipboardItem, nativeImage, nativeTheme, net, Notification, protocol, screen, shell, systemPreferences } = require('electron')
const { APP_URL, appRoute, sampleDocument, samplePopup, standardSampleCaption, startupCenterOffset, waitForStartupFrame, assetPath, notificationPayload, parseNotificationActivation, jumpItems, notificationImageFile, windowsToastImageUri, notificationFeatures, notificationControlsSupported, nativeNotificationOptions, localNotificationAction } = require('./contract.cjs')
const { createLinuxNotifications } = require('./linux-notifications.cjs')
const { taskMenuKind, setNativeTaskMenu, isNativeFileClipboardSupported, copySelectedFileReferences, readFileReferenceNames } = require('./native-platform-translation.cjs')
const { loadWindowsDpi, syncWindowsScale } = require('./windows-dpi.cjs')
const { createMicaWallpaperReader, wallpaperOrigin, observeWallpaperGeometry, createWallpaperPlacementMailbox } = require('./mica-wallpaper.cjs')
const readMicaWallpaper = createMicaWallpaperReader({ nativeImage, screen, ozonePlatform: () => app.commandLine.getSwitchValue('ozone-platform') })
const { createDesktopAcrylicHost } = require('./desktop-acrylic.cjs')
const desktopAcrylicHost = createDesktopAcrylicHost({ screen })
const readWindowsDpi = loadWindowsDpi()
const product = 'WinUI on Web Gallery'
const galleryLanguage = () => { const languages = app.getPreferredSystemLanguages?.() ?? []; return languages.find(value => /^(zh|en)(?:[-_]|$)/i.test(value)) ?? languages[0] ?? app.getLocale() }
const linuxGalleryTitle = () => /^zh(?:[-_]|$)/i.test(galleryLanguage()) ? 'WinUI on Web 示例库' : product
const windowsBadge = require('./windows-badge.cjs').loadWindowsBadge()
const clipboardOptions=require('./windows-clipboard-options.cjs').loadWindowsClipboardOptions()
const clipboardMonitor=require('./windows-clipboard-monitor.cjs').createWindowsClipboardMonitor({notify:win=>win.webContents.send('gallery:clipboard-changed')})
const appId = windowsBadge?.appUserModelId ?? 'com.furryxiyi.winuionwebgallery'
const debug = !app.isPackaged && process.env.WINUI_GALLERY_DESKTOP_DEBUG === '1'
const renderer = path.join(__dirname, debug ? 'renderer-debug' : 'renderer')
// Windows 11 22H2 is the first release supporting the DWM backdrop API.
const nativeMica = process.platform === 'win32' && Number(osRelease().split('.')[2]) >= 22621
const setDarkBackdropMode = (() => {
  if (!nativeMica) return null
  try { return require('koffi').load('dwmapi.dll').func('int __stdcall DwmSetWindowAttribute(void *hwnd, int attr, void *value, int size)') }
  catch { return null }
})()
const desktopAcrylic = (() => {
  if (!nativeMica) return null
  const directory = app.isPackaged ? path.join(process.resourcesPath, 'native-snap') : path.join(__dirname, 'native', 'bin')
  const file = path.join(directory, 'win32-' + process.arch, 'desktop-acrylic-brush.dll')
  if (!fs.existsSync(file)) return null
  try {
    const lib = require('koffi').load(file)
    const queryRegion = lib.func('int __stdcall QuerySystemBackdropRegion(unsigned int mica)')
    const setRegion = lib.func('int __stdcall SetSystemBackdropRegion(void *hwnd, unsigned int kind, int x, int y, unsigned int width, unsigned int height, unsigned int radius, unsigned int cropLeft, unsigned int cropTop, unsigned int cropRight, unsigned int cropBottom, unsigned int tint, unsigned int tintAlpha, unsigned int luminosityColor, unsigned int luminosity)')
    const clearRegion = lib.func('void __stdcall ClearSystemBackdropRegion(void *hwnd)')
    const regions = new WeakMap()

    const handle = window => {
      const bytes = window.getNativeWindowHandle()
      return bytes.length === 8 ? bytes.readBigUInt64LE() : BigInt(bytes.readUInt32LE())
    }
    return {
      supportsRegion(mica) { return queryRegion(mica ? 1 : 0) === 0 },
      applyRegion(window, kind, shape, profile) {
        const hwnd = handle(window)
        const result = setRegion(hwnd, kind, ...shape, profile.tint, profile.tintAlpha, profile.luminosityColor, profile.luminosity)
        if (result !== 0) {
          if (smoke) console.warn('Native system backdrop region failed:', '0x' + (result >>> 0).toString(16))
          return false
        }
        if (!regions.has(window)) {
          const cleanup = () => { clearRegion(hwnd); regions.delete(window) }
          regions.set(window, cleanup)
          window.once('closed', cleanup)
        }
        return true
      },
      hasRegion(window) { return regions.has(window) },
      clearRegion(window) {
        const cleanup = regions.get(window)
        if (cleanup) { window.removeListener('closed', cleanup); cleanup() }
      }
    }
  } catch (error) { console.warn('Native Thin Acrylic could not load:', error.message); return null }
})()
// Gallery uses WinUI Tall title bar metrics. The startup cover and the
// loaded TitleBar must share the same DPI-independent geometry.
const captionHeight = 47
const captionWidth = 48
const usesWebCaption = process.platform === 'win32'
const setNativeSnapRect = require('./windows-snap.cjs').loadWindowsSnap()
const inkPen = require('./windows-ink-pen.cjs').loadWindowsInkPen()
const activeSnap = new WeakMap()
const sampleCaptionWindows = new WeakMap()
const supportsColoredOverlay = process.platform === 'linux'
const startupBackground = dark => dark ? '#202020' : '#f3f3f3'
const captionOverlay = (dark, starting = false) => ({ height: captionHeight, color: starting ? startupBackground(dark) : '#00000000', symbolColor: dark ? '#FFFFFF' : '#000000' })
function galleryCaptionWindowOptions(starting = false) {
  return { titleBarStyle: 'hidden',
    ...(usesWebCaption ? {} : { titleBarOverlay: supportsColoredOverlay ? captionOverlay(nativeTheme.shouldUseDarkColors, starting) : true }) }
}
const INDEX_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "media-src 'self' data: blob: https:",
  "font-src 'self' data: https:",
  "connect-src 'self' https:",
  "worker-src 'self' blob:",
  "frame-src 'self' blob: data: https:",
  "manifest-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
].join('; ')
const iconPath = path.join(__dirname, 'assets', process.platform === 'win32' ? 'AppIcon.ico' : 'AppIcon.png')
const { installWindowLifecycle, closeUnpresentedPopupWithOwner } = require('./window-lifecycle.cjs')
const lifecycle = installWindowLifecycle(app, process.platform)
const windows = new Set()
const startupScreens = new WeakMap()
const active = new Map()
const notificationSurveys = new Map()
const notificationActions = new Map()
const notificationTagTails = new Map()
const linuxNotificationHost = process.platform === 'linux' ? createLinuxNotifications() : null
const commonPlatforms = new Set(['win32', 'darwin', 'linux'])
const readWindowsAccent = require('./windows-accent.cjs').loadWindowsAccent()
const normalizeSystemAccent = rgba =>
  typeof rgba === 'string' && /^[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(rgba) ? '#' + rgba.slice(0, 6) : null
const readSystemAccent = () => {
  if (process.platform !== 'win32') return null
  const palette = readWindowsAccent?.()
  if (palette) return palette
  try {
    const AccentColor = normalizeSystemAccent(systemPreferences.getAccentColor())
    return AccentColor ? { AccentColor } : null
  } catch { return null }
}
const sentAccent = new WeakMap()
let smokeAccentOverride
const broadcastSystemAccent = (accent = smokeAccentOverride ?? readSystemAccent()) => {
  const key = JSON.stringify(accent)
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed() || window.webContents.isDestroyed()) continue
    const url = new URL(window.webContents.getURL() || 'about:blank')
    if (url.protocol === 'gallery:' && url.host === 'app' && url.pathname === '/WinUIonWeb/') {
      if (sentAccent.get(window.webContents) === key) continue
      sentAccent.set(window.webContents, key)
      window.webContents.send('gallery:system-accent-changed', accent)
    }
  }
}
let currentRoute = routeFromArgs(process.argv)

protocol.registerSchemesAsPrivileged([{ scheme: 'gallery', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }])
app.setName(product)
if (process.platform === 'win32') {
  app.setAppUserModelId(debug ? appId + '.debug' : appId)
  if (app.isPackaged) app.setToastActivatorCLSID('{D69DE4EA-8CE9-48FA-907B-408C5726193C}')
}
// Chromium's Windows elasticity is a base feature, not a Blink wheel API.
// Non-root scrolling includes ScrollPresenter, ScrollViewer and native lists.
if (process.platform === 'win32') {
  const features = new Set(app.commandLine.getSwitchValue('enable-features').split(',').filter(Boolean))
  const disabled = new Set(app.commandLine.getSwitchValue('disable-features').split(','))
  for (const feature of ['ElasticOverscroll', 'OverscrollEffectOnNonRootScrollers']) {
    if (!disabled.has(feature)) features.add(feature)
  }
  if (features.size) app.commandLine.appendSwitch('enable-features', [...features].join(','))
}
const smoke = process.argv.includes('--gallery-smoke')
const checkSlowStartup = smoke && process.argv.includes('--gallery-smoke-startup-slow')
let slowHeroRequested = false
let releaseSlowHero
const delayedHeroReady = checkSlowStartup ? new Promise(resolve => { releaseSlowHero = resolve }) : null
if (smoke && process.argv.includes('--gallery-smoke-startup-reduced')) app.commandLine.appendSwitch('force-prefers-reduced-motion')
if (smoke) {
  const os = require('node:os')
  app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'winuionweb-desktop-smoke-')))
}
if (debug && !smoke) app.setPath('userData', path.join(app.getPath('appData'), 'WinUI on Web Gallery Debug'))
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', (_, args) => { void present(routeFromArgs(args)).catch(error => { if (!lifecycle.quitting) console.error(error) }) })
  app.whenReady().then(async () => {
    protocol.handle('gallery', async request => {
      if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 })
      const target = assetPath(renderer, request.url)
      if (!target) return new Response(null, { status: 404 })
      if (delayedHeroReady && /(?:^|[\\/])AppIcon-192-[^\\/]+\.png$/i.test(target)) {
        slowHeroRequested = true
        await delayedHeroReady
      }
      return net.fetch(pathToFileURL(target).href, { method: request.method }).then(async response => {
        if (!target.endsWith(path.sep + 'index.html')) return response
        const headers = new Headers(response.headers)
        headers.set('Content-Security-Policy', INDEX_CSP)
        if (request.method === 'GET' && response.ok) {
          let html = await response.text()
          const language = galleryLanguage()
          if (/^[A-Za-z0-9_-]+$/.test(language)) html = html.replace('</head>', '<meta name="winui-system-language" content="' + language + '"></head>')
          if (process.platform === 'win32') {
            // The desktop host already normalizes Windows text scale against monitor DPI.
            html = html.replace(/<meta\s+name="text-scale"\s+content="scale"\s*\/?>/i, '<meta name="text-scale" content="legacy">')
            if (nativeMica) html = html.replace(/<html\b/i, '<html data-gallery-desktop-backdrop="mica"')
            const accent = readSystemAccent()
            if (accent) html = html.replace(/<html\b/i, `<html data-gallery-system-accent='${JSON.stringify(accent)}'`)
          }
          const url = new URL(request.url)
          if (url.pathname === new URL(APP_URL).pathname && !url.search) html = injectStartupCover(html)
          headers.delete('content-length')
          return new Response(html, { status: response.status, headers })
        }
        return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
      }).catch(() => new Response(null, { status: 404 }))
    })
    app.on('activate', () => { void present(null).catch(error => { if (!lifecycle.quitting) console.error(error) }) })
    registerIpc()
    if (process.platform === 'win32') {
      // Electron's notification can miss changes to the WinUI palette when
      // title-bar coloring is disabled. Read UISettings while any Gallery window is visible.
      systemPreferences.on('accent-color-changed', () => broadcastSystemAccent())
      systemPreferences.on('color-changed', () => broadcastSystemAccent())
      app.on('browser-window-focus', () => broadcastSystemAccent())
      const watchAccent = setInterval(() => {
        if (BrowserWindow.getAllWindows().some(window => window.isVisible() && !window.isMinimized())) broadcastSystemAccent()
      }, 500)
      watchAccent.unref()
      app.once('will-quit', () => clearInterval(watchAccent))
    }
    await desktopAcrylicHost.initialize()
    registerBackdropIpc()
    if (supportsInteractiveNotification()) {
      updateOwnNotificationShortcut()
      Notification.handleActivation(detail => {
        const activation = parseNotificationActivation(detail)
        if (!activation) return
        deliverNotificationActivation(activation)
      })
    }
    try {
      const startupAtHome = smoke && process.argv.includes('--gallery-smoke-startup-home')
      const opening = present(smoke ? (process.argv.includes('--gallery-smoke-lifecycle') ? '#/systembackdrops' : startupAtHome ? '#/home' : '#/appnotification') : currentRoute)
      if (checkSlowStartup && startupAtHome) {
        try { await verifyStartupDoesNotWaitForHomeArtwork() }
        finally { releaseSlowHero?.() }
      }
      const win = await opening
      if (!win) return
      if (smoke && process.argv.includes('--gallery-smoke-lifecycle')) {
        await verifyWindowLifecycle(win)
        return
      }
      if (smoke) {
        if (process.argv.includes('--gallery-smoke-startup')) await verifyStartupScreen(win, startupAtHome)
        if (startupAtHome) await win.loadURL(APP_URL + '#/appnotification')
        if (process.argv.includes('--gallery-smoke-wallpaper-mica')) {
          const wallpaper = await win.webContents.executeJavaScript('(' + async function () {
            const source = window.winUIOnWebMicaWallpaper
            if (!source) throw new Error('Missing trusted wallpaper bridge')
            const light = await source.Read('Light')
            const dark = await source.Read('Dark')
            if (!light?.Image || !dark?.Image) throw new Error('No local desktop wallpaper was available')
            const root = document.getElementById('app')
            window.dispatchEvent(new Event('focus'))
            for (let index = 0; index < 100 && !root.dataset.winuiWallpaperMica; index++) await new Promise(resolve => setTimeout(resolve, 30))
            const paint = getComputedStyle(root, '::before').backgroundImage
            if (!root.dataset.winuiWallpaperMica || !paint.startsWith('url(')) throw new Error('Gallery application window did not paint Mica')
            const invalid = await source.Read('not-a-theme')
            if (invalid !== null) throw new Error('Wallpaper reader accepted an invalid theme')
            return { render: root.dataset.systemBackdropState, paint: 'wallpaper', canDesktopAcrylic: await source.SupportsAcrylic(), width: dark.Width, height: dark.Height }
          } + ')()')
          console.log('Gallery wallpaper smoke:', JSON.stringify(wallpaper))
          app.quit()
          return
        }
        const data = await win.webContents.executeJavaScript(`(async () => {
          const bridge = window.winUIOnWebDesktop;
          await new Promise((resolve, reject) => {
            let frame = 0;
            const check = () => {
              if (document.querySelector('.app-notification-page')) resolve();
              else if (++frame > 240) reject(new Error('Gallery route did not render: ' + location.hash + ' ' + document.body.innerText.slice(0,200)));
              else setTimeout(check, 50);
            };
            check();
          });
          const capabilities = await bridge.GetCapabilities();
          const rejectedNotification = await bridge.ShowNotification({Title:'Rejected', LaunchUrl:'https://example.invalid/'});
          const rejectedJumpList = await bridge.SetJumpList([{Title:'Rejected', Route:'https://example.invalid/'}]);
          const badge = capabilities.Badges ? await bridge.SetBadge(5) : null;
          const nativeGlyphs = capabilities.BadgeGlyphs ? await Promise.all(${JSON.stringify(require('./badge-glyphs.cjs').BADGE_GLYPHS)}.map(glyph => bridge.SetBadgeGlyph(glyph))) : [];
          const rejectedGlyph = capabilities.BadgeGlyphs ? await bridge.SetBadgeGlyph('invalid') : false;
          const rejectedCount = await bridge.SetBadge(0x100000000);
          const dot = await bridge.SetBadge();
          if (${usesWebCaption} && (rejectedCount || dot)) throw new Error('Windows accepted an unsupported badge');
          const clear = capabilities.Badges ? await bridge.ClearBadge() : null;
          return { title: document.title, capabilities, badge, clear, nativeGlyphs, rejectedGlyph, rejectedNotification, rejectedJumpList,
            snapNative: typeof window.electronAPI?.windowControls?.SetCaptionButtonHitTestMode === 'function',
            node: typeof require, protocol: location.protocol, url: location.href };
        })()`)
        if (nativeMica) {
          const layers = await win.webContents.executeJavaScript(`({
            marker: document.documentElement.dataset.galleryDesktopBackdrop,
            backgrounds: [document.documentElement, document.body, document.getElementById('app'), document.querySelector('.gallery-titlebar')]
              .map(element => getComputedStyle(element).backgroundColor)
          })`)
          if (layers.marker !== 'mica' || layers.backgrounds.some(color => color !== 'rgba(0, 0, 0, 0)')) {
            throw new Error('A web background is covering the Windows Mica backdrop: ' + JSON.stringify(layers))
          }
          console.log('Gallery Mica layers:', JSON.stringify(layers))
        }
        if (usesWebCaption) await verifyWindowsDpi(win)
        const titleBarDetails = async () => win.webContents.executeJavaScript(`(async () => {
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const overlay = navigator.windowControlsOverlay;
          const rect = overlay?.getTitlebarAreaRect();
          const title = document.querySelector('.gallery-titlebar');
          const parts = [...document.querySelectorAll('.gallery-titlebar-search input, .gallery-titlebar-search-button, .win-titlebar-back-button, .win-titlebar-pane-toggle-button, .win-titlebar-caption-button')]
            .filter(el => el.getBoundingClientRect().width > 0 && getComputedStyle(el).display !== 'none');
          const region = el => getComputedStyle(el).getPropertyValue('app-region') || getComputedStyle(el).getPropertyValue('-webkit-app-region');
          const actions = parts.map(el => ({ noDrag: region(el) === 'no-drag', left: el.getBoundingClientRect().left, right: el.getBoundingClientRect().right }));
          return { overlay: overlay?.visible, rect: rect?.toJSON(), viewport: innerWidth,
            webButtons: document.querySelectorAll('.win-titlebar-caption-button').length,
            drag: region(title), height: title.getBoundingClientRect().height,
            top: title.getBoundingClientRect().top, actions };
        })()`)
        const wideTitleBar = await titleBarDetails()
        win.setSize(620, 700)
        const compactTitleBar = await titleBarDetails()
        console.log('Gallery title bar:', JSON.stringify({ wide: wideTitleBar, compact: compactTitleBar }))
        for (const state of [wideTitleBar, compactTitleBar]) {
          const left = usesWebCaption ? 0 : state.rect?.left
          const right = usesWebCaption ? state.viewport : state.rect?.right
          if ((!usesWebCaption && (!state.overlay || !state.rect)) || !state.actions.length ||
              state.webButtons !== (usesWebCaption ? 3 : 0) || state.drag !== 'drag' ||
              state.actions.some(action => !action.noDrag || action.left < left - 1 || action.right > right + 1)) {
            throw new Error('Caption ownership or interactive title bar bounds are invalid')
          }
        }
        if (Boolean(setNativeSnapRect) !== data.snapNative) throw new Error('Native Snap preload did not match the host')
        if (usesWebCaption) {
          await verifyWebCaptionClicks(win)
          await verifyMainTitleBarSearch(win)
        }
        if (process.platform === 'win32' && (windowsBadge
          ? data.badge !== true || data.clear !== true || data.nativeGlyphs.length !== 13 || data.nativeGlyphs.some(value => value !== true) || data.rejectedGlyph
          : data.capabilities.Badges || data.capabilities.BadgeDot || data.capabilities.BadgeGlyphs || data.nativeGlyphs.length)) {
          throw new Error('Windows badge glyph demo failed')
        }
        if (process.platform === 'win32' && process.argv.includes('--gallery-smoke-ink-pen')) {
          const bridge = await win.webContents.executeJavaScript(
            "typeof window.winUIOnWebInkPen?.Begin === 'function' && typeof window.winUIOnWebInkPen?.End === 'function'"
          )
          if (!bridge || !inkPen?.isWatching(win) || inkPen.begin(win, 42, 'BallpointPen'))
            throw new Error('Ink pen host unavailable or accepted a stroke without native pen contact')
          data.inkPen = 'Native bridge armed; no hardware contact correctly skipped'
        }
        if (process.platform === 'win32' && process.argv.includes('--gallery-smoke-system-accent')) {
          const initial = readSystemAccent()
          const initialCss = await win.webContents.executeJavaScript(
            "document.documentElement.style.getPropertyValue('--winui-system-accent-color')"
          )
          if (!initial?.AccentColorDark1 || !initial.AccentColorLight2 || initialCss !== initial.AccentColor)
            throw new Error('Gallery did not read the WinRT palette on launch')
          const sample = { ...initial, AccentColor: '#29834a', DarkThemeAccentColor: '#65c693', AccentColorLight2: '#65c693' }
          // Exercise the polling path even without a live OS notification.
          smokeAccentOverride = sample
          const observed = await win.webContents.executeJavaScript(`new Promise((resolve, reject) => {
            const expected = '${sample.AccentColor}';
            const style = document.documentElement.style;
            let remaining = 90;
            const check = () => {
              const accent = style.getPropertyValue('--winui-system-accent-color');
              const dark = style.getPropertyValue('--winui-system-accent-color-dark');
              if (accent === expected && dark === '${sample.DarkThemeAccentColor}') resolve({ accent, dark });
              else if (--remaining) setTimeout(check, 32);
              else reject(new Error('Live native accent did not reach the renderer'));
            };
            check();
          })`)
          smokeAccentOverride = undefined
          data.systemAccent = { initial, ...observed }
        }
        if (nativeMica && process.argv.includes('--gallery-smoke-default-background')) {
          const initialBacking = win.getBackgroundColor().toLowerCase()
          for (const [theme, expected] of [['Light', '#f3f3f3'], ['Dark', '#202020']]) {
            const result = await win.webContents.executeJavaScript('window.winUIOnWebBackdrop.Apply(null, "none", ' + JSON.stringify(theme) + ', true)')
            const color = win.getBackgroundColor().toLowerCase()
            if (!result || color !== expected) throw Error('Unmaterialed default background mismatch: ' + JSON.stringify({theme,color,result}))
          }
          const restored = await win.webContents.executeJavaScript('window.winUIOnWebBackdrop.Apply(null, "mica", "Light", true)')
          if (!restored || inspectWindowsBackdrop(win) !== 2 || win.getBackgroundColor().toLowerCase() !== initialBacking) throw Error('Mica restoration did not clear native window fill: '+JSON.stringify({restored,dwm:inspectWindowsBackdrop(win),color:win.getBackgroundColor()}))
          console.log('WinUI default window background #F3F3F3 / #202020, native Mica restoration PASS')
        }
        if (process.argv.includes('--gallery-smoke-windows')) data.sampleWindows = await verifySampleWindows(win)
        if (process.argv.includes('--gallery-smoke-app-window')) await verifyAppWindow(win)
        if (process.argv.includes('--gallery-smoke-app-window-title-bar')) await verifyAppWindowTitleBar(win)
        if(process.argv.includes('--gallery-smoke-native-platform')){
          if(await win.webContents.executeJavaScript('window.winUIOnWebDesktop.SupportsClipboardFiles()'))throw Error('Clipboard capability leaked outside sample route')
          await win.loadURL(APP_URL+'#/clipboard')
          const result=await win.webContents.executeJavaScript("(async()=>{const h=window.winUIOnWebDesktop;return {files:await h.SupportsClipboardFiles(),options:await h.SupportsClipboardOptions(),monitor:await h.SupportsClipboardMonitor(),taskMenu:(await h.GetCapabilities()).JumpListKind}})()")
          if(!result.files||(process.platform==='win32'&&(!result.options||!result.monitor||result.taskMenu!==taskMenuKind(process.platform,app))))throw Error('Native platform capabilities not exposed: '+JSON.stringify(result))
          data.nativePlatform=result
          console.log('Native platform read-only capability smoke:',JSON.stringify(result))
        }
        console.log('Gallery smoke:', JSON.stringify(data))
        if (windowsBadge) fs.writeFileSync(path.join(app.getPath('temp'), 'winuionweb-msix-badge-smoke.json'), JSON.stringify(data))
        if (data.node !== 'undefined' || data.protocol !== 'gallery:' || !data.title || data.rejectedNotification || data.rejectedJumpList) throw new Error('Invalid Gallery launch')
        app.quit()
      }
    } catch (error) {
      console.error('Gallery failed to open:', error)
      app.exit(1)
    }
  })
}

async function verifyWindowLifecycle(win) {
  const prior = new Set(BrowserWindow.getAllWindows())
  const opened = new Promise(resolve => win.webContents.once('did-create-window', resolve))
  await win.webContents.executeJavaScript("Boolean(window.open('about:blank', '', 'popup=yes,width=400,height=300'))", true)
  const popup = await Promise.race([opened, new Promise((_,reject)=>setTimeout(()=>reject(new Error('Hidden sample did not open')),3000))])
  if (prior.has(popup) || popup.isVisible() || popup.isDestroyed()) throw new Error('Expected a new unpresented sample window')
  const complete = () => {
    if (!popup.isDestroyed() || BrowserWindow.getAllWindows().length !== 0) { console.error('Hidden popup survived closing its owner'); app.exit(1); return }
    console.log('Gallery window lifecycle smoke: owner and hidden sample closed; all BrowserWindows gone')
  }
  app.once('will-quit', complete)
  setTimeout(() => { console.error('Gallery window lifecycle smoke timed out'); app.exit(1) }, 5000).unref()
  if (usesWebCaption && process.argv.includes('--gallery-smoke-lifecycle-caption')) {
    // Exercise the real Gallery Close action through its trusted host IPC.
    await win.webContents.executeJavaScript(`new Promise((resolve, reject) => {
      const deadline = performance.now() + 3000
      const poll = () => {
        const close = document.querySelector('[data-titlebar-caption-button="close"]')
        if (close && !close.disabled) { resolve(true); setTimeout(() => close.click(), 0); return }
        if (performance.now() > deadline) { reject(new Error('Gallery title bar did not render')); return }
        setTimeout(poll, 50)
      }
      poll()
    })`)
  } else win.close()
}

function routeFromArgs(args) {
  const entry = args.find(x => x.startsWith('--gallery-route='))
  return entry ? appRoute(entry.slice('--gallery-route='.length)) : null
}
function trust(url) {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'gallery:' && parsed.host === 'app' && !parsed.username && !parsed.password &&
      parsed.pathname === '/WinUIonWeb/' && !parsed.search && (!parsed.hash || !!appRoute(APP_URL + parsed.hash))
  } catch { return false }
}
function connectWindowCaption(window, isCurrentDocument) {
  if (usesWebCaption) {
    const sendCaptionState = () => {
      if (!window.isDestroyed() && !window.webContents.isDestroyed() && isCurrentDocument(window.webContents.getURL())) {
        window.webContents.send('gallery:caption-state-changed')
      }
    }
    for (const name of ['maximize', 'unmaximize', 'restore']) window.on(name, () => {
      sendCaptionState()
      if (startupScreens.has(window) && !window.isDestroyed() && !window.webContents.isDestroyed() && isCurrentDocument(window.webContents.getURL())) {
        window.webContents.send('gallery:startup-caption-state', name === 'maximize' || (name === 'restore' && window.isMaximized()))
      }
    })
    if (setNativeSnapRect) {
      window.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
        if (!mainFrame || inPlace) return
        activeSnap.delete(window)
        setNativeSnapRect(window)
      })
      window.hookWindowMessage(0x8379, () => {
        if (activeSnap.get(window) === true && isCurrentDocument(window.webContents.getURL())) {
          window.webContents.send('gallery:snap-caption-action', 'maximize')
        }
      })
      window.hookWindowMessage(0x837a, parameter => {
        if (activeSnap.get(window) !== true || !isCurrentDocument(window.webContents.getURL())) return
        const state = parameter.readUInt32LE(0)
        window.webContents.send('gallery:snap-caption-state', {
          Button: state ? 'maximize' : null,
          State: state === 2 ? 'pressed' : state === 1 ? 'pointerOver' : 'normal',
        })
      })
    }
  }
}
async function verifyStartupDoesNotWaitForHomeArtwork() {
  const deadline = Date.now() + 23000
  while (Date.now() < deadline) {
    const win = windows.values().next().value
    if (slowHeroRequested && win && startupScreens.get(win)?.notified) {
      const image = await win.webContents.executeJavaScript("document.querySelector('.home-header-project-icon')?.dataset.imageLoadState")
      if (image !== 'pending') throw new Error('The test artwork was not held pending')
      console.log('Gallery startup: first mounted page becomes usable without waiting for optional artwork.')
      return
    }
    await new Promise(resolve => setTimeout(resolve, 30))
  }
  throw new Error('Optional artwork blocked startup readiness')
}
async function verifyStartupScreen(window, startupAtHome) {
  const splash = startupScreens.get(window)
  const contents = window.webContents
  if (!splash || !await contents.executeJavaScript("!!document.getElementById('gallery-startup')")) {
    throw new Error('Missing in-document startup cover')
  }
  if (usesWebCaption) {
    const captions = await contents.executeJavaScript(
      '[...document.querySelectorAll("#gallery-startup .caption button")].map(el => [el.dataset.caption, el.getBoundingClientRect().width, el.getBoundingClientRect().height])')
    if (JSON.stringify(captions) !== JSON.stringify([['minimize', captionWidth, captionHeight], ['maximize', captionWidth, captionHeight], ['close', captionWidth, captionHeight]])) {
      throw new Error('Missing or clipped startup caption buttons')
    }
    const glyphs = await contents.executeJavaScript('[...document.querySelectorAll("#gallery-startup .startup-button-glyph")].map(el => [el.getBoundingClientRect().width, el.getBoundingClientRect().height, getComputedStyle(el).overflow])')
    const dpr = await contents.executeJavaScript('devicePixelRatio')
    const icon = Math.floor(10 * dpr + 0.00001) / dpr
    if (glyphs.length !== 3 || glyphs.some(([width,height,overflow]) => Math.abs(width-icon) > .03 || Math.abs(height-icon) > .03 || overflow !== 'visible')) throw new Error('Incorrect startup caption glyph sizing: ' + JSON.stringify({dpr, icon, glyphs}))
    if (process.argv.includes('--gallery-smoke-startup-pointer')) {
      if (!window.isVisible()) window.showInactive()
      const positions = await contents.executeJavaScript(`[...document.querySelectorAll('#gallery-startup .caption button')].map(b=>{const r=b.getBoundingClientRect();return {name:b.dataset.caption,x:Math.floor(r.x+r.width/2),y:Math.floor(r.y+r.height/2),normal:getComputedStyle(b).backgroundColor}})`)
      contents.debugger.attach('1.3')
      try { for (const p of positions) {
        await contents.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseMoved',x:p.x,y:p.y,button:'none'})
        await new Promise(resolve=>setTimeout(resolve,200))
        const result=await contents.executeJavaScript(`(()=>{const b=document.querySelector('#gallery-startup [data-caption=${p.name}]');return {hover:b.matches(':hover'),color:getComputedStyle(b).backgroundColor,target:document.elementFromPoint(${p.x},${p.y})?.outerHTML.slice(0,100),region:getComputedStyle(b).getPropertyValue('app-region'),cover:[...['pointerEvents','zIndex','position','opacity','visibility','interactivity'].map(v=>[v,getComputedStyle(b.closest('#gallery-startup'))[v]])],button:getComputedStyle(b).pointerEvents,portal:getComputedStyle(document.querySelector('.win-titlebar-caption-host')).zIndex,stack:document.elementsFromPoint(${p.x},${p.y}).slice(0,5).map(e=>e.id||e.className)}})()`)
        if (!result.hover || result.color === p.normal || result.cover.find(([key])=>key==='interactivity')?.[1] === 'inert' || !result.target?.includes('data-caption=')) throw new Error('Splash button failed hit test/hover: '+JSON.stringify({p,result}))
        console.log('Startup pointer and hover PASS',p.name,result.color)
      } } finally { contents.debugger.detach() }
    }
    // Exercise an actual shown native window, but keep smoke runs unfocused and transparent.
    if (!window.isVisible()) window.showInactive()
    for (const maximizing of [true, false]) {
      await contents.executeJavaScript('document.querySelector("#gallery-startup .caption [data-caption=maximize]").click()')
      const deadline = Date.now() + 8000
      for (;;) {
        const updated = await contents.executeJavaScript('document.querySelector("#gallery-startup .caption [data-caption=maximize]").hasAttribute("data-maximized")')
        if (window.isMaximized() === maximizing && updated === maximizing) break
        if (Date.now() > deadline) throw new Error('Startup caption did not toggle native maximize: target=' + maximizing + ' native=' + window.isMaximized() + ' glyph=' + updated)
        await new Promise(resolve => setTimeout(resolve, 25))
      }
    }
  }
  if (window.getBackgroundColor() === '#00000000') throw new Error('Native startup background was transparent before Gallery readiness')
  const probe = () => contents.executeJavaScript("(() => { const mask = document.getElementById('gallery-startup'); const box=mask.getBoundingClientRect(); return { color: getComputedStyle(mask).backgroundColor, systemTheme: mask.getAttribute('data-system-theme'), logo: mask.querySelector('img').naturalWidth, failed: !mask.querySelector('p').hidden, fills: box.left===0 && box.top===0 && Math.abs(box.width-innerWidth)<1 && Math.abs(box.height-innerHeight)<1, inert: getComputedStyle(document.getElementById('app')).interactivity === 'inert' }; })()")
  async function checkCover() {
    const info = await probe()
    const expected = splash.dark ? 'rgb(32, 32, 32)' : 'rgb(243, 243, 243)'
    if (info.color !== expected || info.systemTheme !== (splash.dark ? 'dark' : 'light') || !info.logo || info.failed || !info.fills || !info.inert) {
      throw new Error('Startup cover does not fully cover the inactive Gallery: ' + JSON.stringify(info))
    }
  }
  const original = window.getBounds()
  await checkCover()
  // Simulate both OS appearances without changing the user's Windows theme,
  // while the document itself asks for the opposite color scheme.
  const appearance = splash.systemAppearance
  for (const dark of [false,true]) {
    splash.updateAppearance(dark)
    await contents.executeJavaScript("document.documentElement.style.colorScheme=" + JSON.stringify(dark?'light':'dark'))
    await checkCover()
    if (window.getBackgroundColor().slice(-6).toLowerCase() !== (dark?'202020':'f3f3f3')) throw new Error('Native splash backing color did not follow system appearance')
  }
  splash.updateAppearance(appearance ?? nativeTheme.shouldUseDarkColors)
  await contents.executeJavaScript("document.documentElement.style.removeProperty('color-scheme')")
  await checkCover()
  console.log('Startup system theme: light/dark host and cover agree independently of Gallery theme PASS')
  window.setSize(645, 700)
  await checkCover()
  window.setBounds(original)
  await checkCover()
  const deadline = Date.now() + 15000
  async function waitFor(predicate) {
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error('Timed out waiting for Gallery startup')
      await new Promise(resolve => setTimeout(resolve, 25))
    }
  }
  await waitFor(() => splash.notified)
  const rootSelector = startupAtHome ? '.gallery-home-scroll' : '.app-notification-page'
  if (!await window.webContents.executeJavaScript('Boolean(document.querySelector(' + JSON.stringify(rootSelector) + '))')) {
    throw new Error('Startup announced readiness before the initial sample mounted')
  }
  await checkCover()
  splash.holding = false
  await splash.ready()
  if (!await contents.executeJavaScript("!document.getElementById('gallery-startup')")) {
    throw new Error('Startup cover did not release the document')
  }
  if (splash.fade?.duration !== (splash.fade?.reduced ? 0 : 167)) throw new Error('Unexpected startup fade: ' + JSON.stringify(splash.fade))
  console.log('Gallery startup: native paint and renderer readiness, CSS fade, and cover removal passed.', JSON.stringify(splash.fade))
}
function fadeStartupCover() {
  const cover = document.getElementById('gallery-startup')
  if (!cover) return null
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
  const duration = Math.round(parseFloat(getComputedStyle(cover).transitionDuration) * 1000)
  // Match Security Center: CSS handles the visual fade; transitionend
  // is optional because a minimized/occluded window may not paint it.
  return new Promise(resolve => {
    let timer
    const remove = () => {
      clearTimeout(timer)
      cover.remove()
      resolve({ reduced, duration })
    }
    cover.addEventListener('transitionend', remove, { once: true })
    cover.setAttribute('data-ready', '')
    timer = setTimeout(remove, reduced ? 0 : 200)
  })
}
async function waitForStartupCenter() {
  const cover = document.getElementById('gallery-startup')
  if (!cover) return
  if (!cover.dataset.logoPaintAt) await new Promise(resolve => {
    const done = () => { clearTimeout(timer); observer.disconnect(); resolve() }
    const observer = new MutationObserver(() => { if (cover.dataset.logoPaintAt) done() })
    const timer = setTimeout(done, 1200)
    observer.observe(cover, { attributes: true, attributeFilter: ['data-logo-paint-at'] })
  })
  // Time only the visible, centered logo. A slow app has usually already
  // satisfied this; a cache-fast app still shows it before the normal fade.
  const shownAt = Number(cover.dataset.logoPaintAt)
  if (!Number.isFinite(shownAt)) return
  const remaining = 160 - (performance.now() - shownAt)
  if (remaining > 0) await new Promise(resolve => setTimeout(resolve, remaining))
}
let startupIcon
function injectStartupCover(html) {
  startupIcon ??= fs.readFileSync(path.join(__dirname, 'assets', 'AppIcon.png')).toString('base64')
  const startupCaption = usesWebCaption || supportsColoredOverlay
  const zh = /^zh(?:[-_]|$)/i.test(galleryLanguage())
  const svgGlyph = markup => '<svg class="startup-button-glyph" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1" aria-hidden="true" focusable="false">' + markup + '</svg>'
  // Match TitleBar's native-sized Fluent Chrome contours. Do not use
  // rounded text rendering here: its hinting also thickens the startup glyphs.
  const minimizeGlyph = svgGlyph('<path d="M.5 5H9.5" stroke-linecap="round"/>')
  const maximizeGlyph = svgGlyph('<rect class="maximize-glyph" x=".5" y=".5" width="9" height="9" rx=".975"/><g class="restore-glyph"><path d="M2.5 2.5V1.475Q2.5 .5 3.475 .5H8.525Q9.5 .5 9.5 1.475V6.525Q9.5 7.5 8.525 7.5H7.5"/><rect x=".5" y="2.5" width="7" height="7" rx=".975"/></g>')
  const closeGlyph = svgGlyph('<path d="M.5 .5 9.5 9.5M9.5 .5 .5 9.5" stroke-linecap="round"/>')
  const caption = startupCaption ? '<div class="caption" role="group">' +
    (zh
      ? '<button data-caption="minimize" aria-label="最小化" title="最小化">' + minimizeGlyph + '</button><button data-caption="maximize" data-maximize="最大化" data-restore="还原" aria-label="最大化" title="最大化">' + maximizeGlyph + '</button><button data-caption="close" aria-label="关闭" title="关闭">' + closeGlyph + '</button>'
      : '<button data-caption="minimize" aria-label="Minimize" title="Minimize">' + minimizeGlyph + '</button><button data-caption="maximize" data-maximize="Maximize" data-restore="Restore" aria-label="Maximize" title="Maximize">' + maximizeGlyph + '</button><button data-caption="close" aria-label="Close" title="Close">' + closeGlyph + '</button>') + '</div>' : ''
  const captionCss = startupCaption ? '.caption{position:absolute;top:0;right:0;display:flex;height:47px;app-region:no-drag;-webkit-app-region:no-drag}' +
    '.caption button{width:var(--startup-caption-button-width,48px);height:47px;display:grid;place-items:center;position:relative;padding:0;border:0;color:inherit;background:transparent;app-region:no-drag;-webkit-app-region:no-drag}' +
    '.caption button:hover{background:rgba(127,127,127,.18)}.caption button:active{background:rgba(127,127,127,.27)}' +
    '.caption button[data-caption=close]:hover{background:#c42b1c;color:white}.caption button[data-caption=close]:active{background:var(--startup-close-pressed,#c84031);color:white}@media(forced-colors:active){.caption button[data-caption=close]:hover,.caption button[data-caption=close]:active{background:Highlight;color:HighlightText}}' +
    '.caption button:focus-visible{outline:2px solid currentColor;outline-offset:-3px}' +
    '.caption button .startup-button-glyph{display:block;width:var(--startup-caption-glyph-size,10px);height:var(--startup-caption-glyph-size,10px);pointer-events:none;overflow:visible;transform:translate(var(--startup-caption-glyph-offset,-1px),var(--startup-caption-glyph-offset,-1px))}' +
    '.caption button .restore-glyph{display:none}.caption button[data-maximized] .restore-glyph{display:inline}.caption button[data-maximized] .maximize-glyph{display:none}' : ''
  const linuxThemeCss = supportsColoredOverlay ?
    'html[data-gallery-startup-native-caption] #gallery-startup .caption{display:none}' +
    '#gallery-startup .startup-drag{position:absolute;inset:0 0 auto;height:47px;-webkit-app-region:drag}' : ''
  const css = 'body:has(>#gallery-startup:not([data-ready]))>#app{interactivity:inert}' +
    '#gallery-startup{position:fixed;inset:0;z-index:2147483647;overflow:hidden;background:#f3f3f3;color:#1a1a1a;font:14px system-ui;opacity:1;transition:opacity 167ms linear}' +
    '#gallery-startup[data-system-theme=dark]{background:#202020;color:#fff;--startup-close-pressed:#b3271d}' +
    (supportsColoredOverlay ? '#gallery-startup:not([data-positioned])>img{visibility:hidden}' : '') +
    '#gallery-startup>img{position:absolute;top:var(--startup-anchor-y,calc(50% + var(--startup-center-y,0px)));left:var(--startup-anchor-x,calc(50% + var(--startup-center-x,0px)));display:block;width:96px;height:96px;object-fit:contain;transform:translate(-50%,-50%)}' +
    '#gallery-startup>p{position:absolute;top:calc(50% + 65px);inset-inline:16px;margin:0;text-align:center}' +
    '#gallery-startup[data-ready]{opacity:0;pointer-events:none}' +
    '@media(prefers-reduced-motion:reduce){#gallery-startup{transition:none}}' +
    captionCss.replaceAll('.caption', '#gallery-startup .caption') + linuxThemeCss +
    '@media(forced-colors:active){#gallery-startup{background:Canvas;color:CanvasText}}'
  const cover = '<div id="gallery-startup" data-winui-window-chrome data-system-theme="' + (nativeTheme.shouldUseDarkColors ? 'dark' : 'light') + '" role="status" aria-label="' + (zh ? '正在启动示例库' : 'Starting Gallery') + '">' +
    '<img draggable="false" alt="" src="data:image/png;base64,' + startupIcon + '">' + (supportsColoredOverlay ? '<div class="startup-drag" aria-hidden="true"></div>' : '') + caption +
    '<p role="status" hidden>' + (zh ? '启动未完成，请关闭窗口后重试。' : 'Startup did not finish. Close the window and try again.') + '</p></div>'
  return html.replace(/<\/head>/i, '<style>' + css + '</style>$&')
    .replace(/<body(?:\s[^>]*)?>/i, tag => tag + cover)
}

function createStartupScreen(window, color, revealWindow, holdForTest) {
  const contents = window.webContents
  contents.backgroundThrottling = false
  const startupNotice = message => {
    if (window.isDestroyed() || contents.isDestroyed() || startupScreens.get(window) !== state || state.backingReady) return
    revealWindow()
    void contents.executeJavaScript(`(() => {
      const status = document.querySelector('#gallery-startup > p');
      if (status) { if (${JSON.stringify(message)} != null) status.textContent = ${JSON.stringify(message)}; status.hidden = false; }
    })()`).catch(() => {})
  }
  const failure = () => startupNotice(/^zh(?:[-_]|$)/i.test(galleryLanguage())
    ? '启动未完成，请关闭窗口后重试。' : 'Startup did not finish. Close the window and try again.')
  const watchdog = setTimeout(() => {
    if (!state.backingReady) startupNotice(/^zh(?:[-_]|$)/i.test(galleryLanguage())
      ? '启动比平时更久，仍在加载。' : 'Startup is taking longer than usual. Still loading…')
    // If the compositor did not report its first paint, a mounted page can
    // still replace the cover once the window has been presented.
    if (state.notified && window.isVisible()) state.paintReady()
  }, 30000)
  watchdog.unref()
  const state = {
    material: 'mica', color, finalColor: undefined, dark: nativeTheme.shouldUseDarkColors, systemAppearance: undefined, captionDark: undefined, notified: false, holding: holdForTest, materialsReady: false, logoRelease: null,
    handoff: null, fade: null, backingReady: false, navigated: false, painted: window.isVisible(), dispose: cleanup,
    paintReady() { state.painted = true; if (state.notified) void state.ready() },
    waitForLogoRelease() {
      return state.logoRelease ??= new Promise(resolve => { state.releaseLogoGate = resolve })
    },
    completeMaterials() {
      state.materialsReady = true
      if (state.notified) void state.ready()
    },
    waitForFrame() {
      return state.stableFrame ??= waitForStartupFrame({
        shown: () => state.painted && (window.isVisible() && !window.isMinimized() || smoke),
        stopped: () => window.isDestroyed() || contents.isDestroyed() || startupScreens.get(window) !== state,
        sample: () => {
          const viewport = state.viewport
          if (!viewport || window.isDestroyed() || contents.isDestroyed()) return null
          const outer = window.getBounds(), content = window.getContentBounds()
          const zoom = contents.getZoomFactor() || 1
          const agrees = (actual, expected) => Math.abs(actual - expected) <= 3
          if (!agrees(viewport.Width * zoom, content.width) || !agrees(viewport.Height * zoom, content.height)) return null
          if (wallpaperOrigin(process.platform, process.env, app.commandLine.getSwitchValue('ozone-platform')) === 'Known') {
            if (!agrees(viewport.ScreenX, content.x) || !agrees(viewport.ScreenY, content.y)) return null
            if (window.isMaximized()) {
              const work = screen.getDisplayMatching(outer).workArea
              if (!agrees(outer.x, work.x) || !agrees(outer.y, work.y) || !agrees(outer.width, work.width) || !agrees(outer.height, work.height)) return null
            }
          }
          return { Viewport: viewport, Outer: outer, Content: content, Zoom: zoom, Maximized: window.isMaximized() }
        },
      }, { maxShown: 7500 })
    },
    updateAppearance(dark) {
      state.systemAppearance = dark
      updateStartupOsAppearance()
    },
    ready() {
      state.notified = true
      if (state.holding || !state.painted) return
      if (supportsColoredOverlay && !state.materialsReady) {
        // A failed integration must not keep an otherwise usable route
        // covered indefinitely. Geometry is still checked after this deadline.
        state.materialDeadline ??= setTimeout(() => state.completeMaterials(), 8000)
        return
      }
      return state.handoff ??= (async () => {
        if (window.isDestroyed() || startupScreens.get(window) !== state) return
        clearTimeout(watchdog)
        clearTimeout(state.materialDeadline)
        state.backingReady = true
        // Keep the cover through the first paint, like Security Center.
        await new Promise(resolve => setTimeout(resolve, 90))
        if (window.isDestroyed() || startupScreens.get(window) !== state) return
        try {
          if (nativeMica) {
            if (state.material === 'none') { window.setBackgroundMaterial('none'); window.setBackgroundColor(state.finalColor ?? state.color) }
            else { window.setBackgroundColor('#00000000'); window.setBackgroundMaterial(state.material) }
          } else if (!desktopAcrylicHost.isActive(window)) window.setBackgroundColor(state.finalColor ?? state.color)
          revealWindow()
          if (supportsColoredOverlay) {
            state.waitForLogoRelease()
            state.releaseLogoGate(await state.waitForFrame())
            if (window.isDestroyed() || startupScreens.get(window) !== state) return
            if (await state.waitForLogoRelease()) await contents.executeJavaScript('(' + waitForStartupCenter.toString() + ')()')
          }
          if (window.isDestroyed() || startupScreens.get(window) !== state) return
          state.fade = await contents.executeJavaScript('(' + fadeStartupCover.toString() + ')()')
        } catch (error) {
          if (!window.isDestroyed() && !contents.isDestroyed()) console.warn('Gallery startup fade skipped:', error.message)
        } finally {
          if (!window.isDestroyed() && !contents.isDestroyed() && startupScreens.get(window) === state) {
            try { await contents.executeJavaScript(
              "document.getElementById('gallery-startup')?.remove();"
            ) } catch {}
            if (!window.isDestroyed() && !contents.isDestroyed() && startupScreens.get(window) === state) {
              if (supportsColoredOverlay) window.setTitleBarOverlay(captionOverlay(state.captionDark ?? state.dark))
              if (state.snapRect && activeSnap.get(window) === true) setNativeSnapRect?.(window, state.snapRect)
              cleanup()
              if (!smoke) contents.backgroundThrottling = true
              if (window.isFocused()) contents.focus()
            }
          }
        }
      })()
    },
  }
  function cleanup() {
    clearTimeout(watchdog)
    clearTimeout(state.materialDeadline)
    if (startupScreens.get(window) === state) startupScreens.delete(window)
    nativeTheme.off('updated', updateStartupOsAppearance)
    contents.removeListener('did-fail-load', failedLoad)
    contents.removeListener('render-process-gone', failure)
    window.removeListener('closed', cleanup)
  }
  function failedLoad(_event, code, _description, _url, isMainFrame) {
    if (isMainFrame && code !== -3) { revealWindow(); failure() }
  }
  const updateStartupOsAppearance = () => {
    if (window.isDestroyed() || contents.isDestroyed() || state.backingReady || startupScreens.get(window) !== state) return
    state.dark = state.systemAppearance ?? nativeTheme.shouldUseDarkColors
    state.color = startupBackground(state.dark)
    window.setBackgroundColor(state.color)
    if (supportsColoredOverlay) window.setTitleBarOverlay(captionOverlay(state.dark, true))
    // The cover is pinned to OS appearance instead of the renderer's app
    // theme. Native-theme updates also repaint a still-visible cover.
    void contents.executeJavaScript('document.getElementById("gallery-startup")?.setAttribute("data-system-theme",' + JSON.stringify(state.dark ? 'dark' : 'light') + ')').catch(() => {})
  }
  startupScreens.set(window, state)
  nativeTheme.on('updated', updateStartupOsAppearance)
  contents.on('did-fail-load', failedLoad)
  contents.on('render-process-gone', failure)
  window.once('closed', cleanup)
}

function createWindow() {
  const startupColor = nativeTheme.shouldUseDarkColors ? '#202020' : '#f3f3f3'
  const window = new BrowserWindow({
    title: process.platform === 'linux' ? linuxGalleryTitle() : product, icon: iconPath, width: 1280, height: 880, minWidth: 620, minHeight: 440,
    show: false, autoHideMenuBar: true, backgroundColor: startupColor,
    ...(desktopAcrylicHost.transparentWindows() ? { transparent: true } : {}),
    ...galleryCaptionWindowOptions(true),
    ...(smoke && usesWebCaption ? { opacity: 0, focusable: false } : {}),
    // On Windows, the Gallery draws the caption buttons and calls the host directly.
    // On other platforms Chromium keeps managing the native caption overlay.
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, spellcheck: false, backgroundThrottling: false, additionalArguments: setNativeSnapRect ? ['--gallery-native-snap'] : [] },
  })
  syncWindowsScale(window, screen, readWindowsDpi)
  windows.add(window)
  inkPen?.watch(window)
  connectWindowCaption(window, trust)
  window.on('closed', () => windows.delete(window))
  let presented = false
  const revealWindow = () => {
    if (presented || smoke || lifecycle.quitting || window.isDestroyed()) return
    presented = true
    window.show()
    if (debug && process.argv.includes('--gallery-devtools') && windows.size === 1) window.webContents.openDevTools({ mode: 'detach' })
  }
  const contents = window.webContents
  createStartupScreen(window, startupColor, revealWindow, smoke && process.argv.includes('--gallery-smoke-startup'))
  window.once('ready-to-show', () => { revealWindow(); startupScreens.get(window)?.paintReady() })
  contents.on('did-start-navigation', (_event, url, isSameDocument, isMainFrame) => {
    if (!isMainFrame || isSameDocument || !trust(url)) return
    const current = startupScreens.get(window)
    if (current && !current.navigated) {
      current.navigated = true
      return
    }
    current?.dispose()
    if (nativeMica) window.setBackgroundMaterial('none')
    else void desktopAcrylicHost.apply(window, false, nativeTheme.shouldUseDarkColors ? 'Dark' : 'Light')
    const restartColor = startupBackground(nativeTheme.shouldUseDarkColors)
    window.setBackgroundColor(restartColor)
    if (supportsColoredOverlay) window.setTitleBarOverlay(captionOverlay(nativeTheme.shouldUseDarkColors, true))
    createStartupScreen(window, restartColor, revealWindow, false)
    const restarted = startupScreens.get(window)
    restarted.navigated = true
    if (current?.painted || presented) restarted.paintReady()
  })
  contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
    if (isMainFrame && appRoute(url)?.split('?')[0] !== '#/systembackdropelement') desktopAcrylic?.clearRegion(window)
  })
  contents.on('did-navigate', () => desktopAcrylic?.clearRegion(window))
  const notificationContentsId = contents.id
  contents.once('destroyed', () => { notificationSurveys.delete(notificationContentsId); notificationActions.delete(notificationContentsId) })
  if (smoke) {
    contents.on('preload-error', (_, filename, error) => console.error(filename, error))
    contents.on('console-message', event => { if (event.level === 'error') console.error(event.message) })
    contents.on('did-fail-load', (_, code, description, url) => console.error(code, description, url))
  }
  contents.on('will-attach-webview', event => event.preventDefault())
  contents.on('will-frame-navigate', event => {
    if (event.isMainFrame && !trust(event.url)) { event.preventDefault(); openExternal(event.url) }
  })
  contents.on('did-create-window', (child, details) => watchSampleWindow(child, samplePopup(contents.getURL(), details.url, 'popup=yes'), window))
  contents.setWindowOpenHandler(({ url, features }) => {
    if (lifecycle.quitting || window.isDestroyed()) return { action: 'deny' }
    const kind = samplePopup(contents.getURL(), url, features)
    if (kind) return allowSampleWindow(kind, contents.getURL())
    if (trust(url)) {
      const other = createWindow()
      void other.loadURL(url).catch(error => { console.error(error); other.close() })
    } else openExternal(url)
    return { action: 'deny' }
  })
  return window
}
// Electron must create the popup itself: the adapters use the returned WindowProxy
// and the same-origin opener to complete mounting and tab transfer.
function allowSampleWindow(kind, source) {
  const standard = standardSampleCaption(source, kind)
  return { action: 'allow', overrideBrowserWindowOptions: {
    icon: iconPath, show: false,
    ...(standard ? galleryCaptionWindowOptions() : { frame: !(kind === 'backdrop' && desktopAcrylicHost.transparentWindows()),
      titleBarStyle: usesWebCaption ? 'hidden' : 'default', titleBarOverlay: false }),
    ...(kind === 'backdrop' && desktopAcrylicHost.transparentWindows() ? { transparent: true } : {}),
    ...(kind === 'tab' && usesWebCaption ? { minWidth: 360 } : {}),
    autoHideMenuBar: true, backgroundColor: nativeMica && kind === 'backdrop' ? '#00000000' : startupBackground(nativeTheme.shouldUseDarkColors),
    ...(smoke && usesWebCaption ? { opacity: 0, focusable: false } : {}),
    webPreferences: {
      preload: usesWebCaption || kind === 'backdrop' ? path.join(__dirname, 'preload.cjs') : undefined,
      additionalArguments: usesWebCaption ? ['--gallery-sample-caption', ...(setNativeSnapRect ? ['--gallery-native-snap'] : [])] : [],
      sandbox: true,
      contextIsolation: true, nodeIntegration: false, webviewTag: false, spellcheck: false,
      backgroundThrottling: !smoke },
  } }
}
function watchSampleWindow(child, kind, opener) {
  if (!kind || lifecycle.quitting) { child.destroy(); return }
  closeUnpresentedPopupWithOwner(opener, child)
  if (child.isDestroyed()) return
  syncWindowsScale(child, screen, readWindowsDpi)
  if (usesWebCaption || kind === 'backdrop') sampleCaptionWindows.set(child, kind)
  if (usesWebCaption) connectWindowCaption(child, url => sampleDocument(url) === kind)
  const contents = child.webContents
  const check = (event, url) => { if (sampleDocument(url) !== kind) event.preventDefault() }
  contents.on('will-attach-webview', event => event.preventDefault())
  contents.on('will-frame-navigate', event => { if (event.isMainFrame) check(event, event.url) })
  contents.on('will-redirect', event => { if (event.isMainFrame) check(event, event.url) })
  if (smoke) contents.on('console-message', event => { if (event.level === 'error') console.error('Sample console:', event.message) })
  contents.on('did-finish-load', () => {
    if (!smoke && !child.isDestroyed() && sampleDocument(contents.getURL()) === kind) child.show()
  })
  contents.on('did-create-window', (other, details) => watchSampleWindow(other, samplePopup(contents.getURL(), details.url, 'popup=yes'), child))
  contents.setWindowOpenHandler(({ url, features }) => {
    if (lifecycle.quitting || child.isDestroyed()) return { action: 'deny' }
    const popupKind = samplePopup(contents.getURL(), url, features)
    if (popupKind) return allowSampleWindow(popupKind, contents.getURL())
    if (sampleDocument(contents.getURL()) === kind) openExternal(url)
    return { action: 'deny' }
  })
}

function inspectWindowsBackdrop(win) {
  const get = require('koffi').load('dwmapi.dll').func('int __stdcall DwmGetWindowAttribute(void *hwnd, int attr, void *value, int size)')
  const hwnd = win.getNativeWindowHandle()
  const value = Buffer.alloc(4)
  const result = get(hwnd.length === 8 ? hwnd.readBigUInt64LE() : BigInt(hwnd.readUInt32LE()), 38, value, 4)
  if (result !== 0) throw new Error('DWM backdrop read failed: ' + result)
  return value.readInt32LE()
}
async function verifyInlineBackdrop(win, wait) {
  win.setSize(1080, 800)
  await win.loadURL(APP_URL + '#/systembackdropelement')
  await wait(() => win.webContents.executeJavaScript('Boolean(document.querySelector(".backdrop-element-example"))'), 'Inline backdrop did not mount')
  await win.webContents.executeJavaScript('document.querySelector(".content-dialog-close")?.click(); dispatchEvent(new Event("focus"))')
  const inspect = () => win.webContents.executeJavaScript(`(() => {
    const el = document.querySelector('.backdrop-element-example .win-system-backdrop-element')
    const button = document.querySelector('.backdrop-element-example button')
    const point = button?.getBoundingClientRect()
    return { state: el?.dataset.systemBackdropState, region: el?.dataset.galleryNativeSystemRegion,
      apertures: [...document.querySelectorAll('[data-gallery-native-region-hole]')].map(layer => getComputedStyle(layer,'::before').clipPath),
      preview: el?.dataset.galleryBackdropPreview, mask: !!document.querySelector('.gallery-native-backdrop-mask'),
      noise: el && el.querySelector('.win-acrylic-noise')?.style.backgroundImage.startsWith('url("data:image/png'),
      clickThrough: !!point && button.contains(document.elementFromPoint(point.x+point.width/2, point.y+point.height/2)) }
  })()`)
  let last
  await wait(async () => {
    last = await inspect()
    return last.state === 'Active' && last.region === 'acrylic' && last.apertures.length === 3
      && last.apertures.every(path => path.startsWith('path(')) && !last.preview && !last.mask && last.noise
      && last.clickThrough && desktopAcrylic?.hasRegion(win) && inspectWindowsBackdrop(win) === 2
  }, 'Inline backdrop did not attach as an independent native layer').catch(error => {
    throw new Error(error.message + ': ' + JSON.stringify(last) + ', DWM=' + inspectWindowsBackdrop(win))
  })
  const regions = await win.webContents.executeJavaScript(`(async () => {
    const bridge = window.winUIOnWebBackdrop
    const bounds = [40,180,120,70,10,0,0,0,0]
    const thin = await bridge.ApplyRegion(0,bounds,{tint:0xf3f3f3,tintAlpha:0,luminosityColor:0xf3f3f3,luminosity:115})
    const canMica = await bridge.SupportsRegion('mica')
    const mica = canMica && await bridge.ApplyRegion(1,bounds,{tint:0xf3f3f3,tintAlpha:204,luminosityColor:0,luminosity:0})
    const micaAlt = canMica && await bridge.ApplyRegion(2,bounds,{tint:0xdadada,tintAlpha:188,luminosityColor:0,luminosity:0})
    return {thin,canMica,mica,micaAlt}
  })()`)
  if (!regions.thin || regions.canMica && (!regions.mica || !regions.micaAlt) || inspectWindowsBackdrop(win) !== 2) {
    throw new Error('Native regions did not switch independently: ' + JSON.stringify(regions))
  }
  console.log('Independent native Acrylic/Thin/Mica regions:', JSON.stringify(regions))
  await win.loadURL(APP_URL + '#/systembackdrops')
  await wait(async () => !desktopAcrylic?.hasRegion(win) && inspectWindowsBackdrop(win) === 2 &&
    !(await win.webContents.executeJavaScript('!!document.querySelector("[data-gallery-native-region-hole]")')), 'Inline system backdrop region was not released')
}
async function verifySampleWindows(window) {
  const results = []
  const cases = [
    ['titlebar', ['TitleBarDragRegions', 'TitleBarEndToEnd'], '.titlebar-sample-window'],
    ['systembackdrops', ['SystemBackdrops', 'SystemBackdrops', 'SystemBackdrops'], '.system-backdrop-window'],
    ['createmultiplewindows', ['CreateMultipleWindows'], '.multiple-windows-sample-window'],
    ['tabview', ['tab'], '.win-tab-view-pwa-window-content [role=tab]'],
  ]
  const wait = async (fn, label) => {
    for (let n = 0; n < 160; n++) {
      const value = await fn()
      if (value) return value
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    throw new Error(label)
  }
  if (nativeMica) await verifyInlineBackdrop(window, wait)
  for (const [route, variants, selector] of cases) {
    await window.loadURL(APP_URL + '#/' + route)
    const contents = window.webContents
    const selectorByRoute = {
      titlebar: '.control-example-root .example-display button',
      systembackdrops: '.control-example-root .example-display button',
      createmultiplewindows: '.control-example-root .example-display button',
      tabview: '.control-example-root .example-display button',
    }
    const matches = route === 'titlebar' || route === 'systembackdrops' ? /^(show window|显示窗口|打开窗口)$/i
      : route === 'createmultiplewindows' ? /^(create new window|创建新窗口|新建窗口)$/i
      : /launch the sample|启动示例|打开示例|运行示例/i
    for (let index = 0; index < variants.length; index++) {
      const buttonScript = 'Array.from(document.querySelectorAll(' + JSON.stringify(selectorByRoute[route]) + ')).filter(b => ' + matches + '.test(b.textContent.trim()))'
      const button = '(' + buttonScript + ')[' + index + ']'
      await wait(() => contents.executeJavaScript(buttonScript + '.length === ' + variants.length + ' && Boolean(' + button + ' && !' + button + '.disabled)'), 'Missing launch button: ' + route + ' #' + index)
      const before = new Set(BrowserWindow.getAllWindows())
      await contents.executeJavaScript(button + '.click()', true)
      const child = await wait(() => BrowserWindow.getAllWindows().find(item => !before.has(item)), 'No sample window: ' + route + ' #' + index)
      try {
        const variant = variants[index]
        await wait(async () => {
          const url = child.webContents.getURL()
          if (variant === 'tab' ? sampleDocument(url) !== 'tab' : new URL(url || 'about:blank').searchParams.get('systemBackdropSampleKind') !== variant) return false
          return child.webContents.executeJavaScript('Boolean(window.opener && document.querySelector(' + JSON.stringify(selector) + '))')
        }, 'Sample content did not mount: ' + route + ' #' + index)
        if (variant !== 'tab') {
          await wait(() => child.webContents.executeJavaScript(`(() => {
            const icon = document.querySelector('.win-titlebar-icon img')
            const projectIcon = document.querySelector('link[rel="icon"]')
            return Boolean(icon?.complete && icon.naturalWidth > 0 && projectIcon && icon.currentSrc === projectIcon.href)
          })()`), 'Sample title bar did not load the packaged Gallery icon: ' + route + ' #' + index)
        }
        if (route === 'systembackdrops' && nativeMica) {
          const expected = index === 2 ? 3 : 2
          await wait(async () => inspectWindowsBackdrop(child) === expected && (await child.webContents.executeJavaScript('document.getElementById("app").dataset.systemBackdropState === "Active"')), 'Window did not receive the native backdrop #' + index)
          const clear = await child.webContents.executeJavaScript('[document.documentElement, document.body, document.getElementById("app"), document.querySelector(".system-backdrop-window")].every(el => getComputedStyle(el).backgroundColor === "rgba(0, 0, 0, 0)")')
          if (!clear) throw new Error('Opaque content covered the native sample window backdrop')
          if (index === 1) {
            const initialBacking = child.getBackgroundColor().toLowerCase()
            for (const [theme, expectedColor] of [['Light', '#f3f3f3'], ['Dark', '#202020']]) {
              const cleared = await child.webContents.executeJavaScript('window.winUIOnWebBackdrop.Apply(null, "none", ' + JSON.stringify(theme) + ', true)')
              if (!cleared || child.getBackgroundColor().toLowerCase() !== expectedColor) throw new Error('Default background mismatch: ' + child.getBackgroundColor())
            }
            await child.webContents.executeJavaScript('window.winUIOnWebBackdrop.Apply(null, "mica", "Light", true)')
            if (inspectWindowsBackdrop(child) !== 2 || child.getBackgroundColor().toLowerCase() !== initialBacking) throw new Error('Material did not restore a transparent background')
            console.log('WinUI unmaterialed Light/Dark base color and restored native Mica PASS')
          }
          if (index === 2) {
            await wait(() => child.webContents.executeJavaScript('(() => {const el=document.querySelector("#app[data-gallery-window-acrylic=Base]");const layer=el?.querySelector(":scope > .win-acrylic-visual"); const noise=layer?.querySelector(".win-acrylic-noise"); return !!layer && noise?.style.backgroundImage.startsWith("url(") && getComputedStyle(noise).opacity === "0.02" && getComputedStyle(layer).backdropFilter === "none" && getComputedStyle(el).backdropFilter === "none"})()'), 'Native Acrylic must have a separate texture layer')
            const switches = await child.webContents.executeJavaScript(`(async () => {
              const bridge = window.winUIOnWebBackdrop
              return await bridge.SupportsThin() && await bridge.Apply(null, "acrylic-thin", "Light", true)
            })()`)
            if (!switches || inspectWindowsBackdrop(child) !== 3) throw new Error('Thin Acrylic did not preserve the native DWM root')
            await child.webContents.executeJavaScript('window.winUIOnWebBackdrop.Apply(null, "mica", "Light", true)')
            if (inspectWindowsBackdrop(child) !== 2) throw new Error('Mica was not restored after Acrylic')
          }
        } else if (await child.webContents.executeJavaScript('typeof window.winUIOnWebBackdrop !== "undefined"')) {
          throw new Error('Unrelated sample received the native backdrop bridge')
        }
        if (await child.webContents.executeJavaScript('typeof require') !== 'undefined') throw new Error('Sample window leaked Node')
        if (usesWebCaption) {
          const inspect = () => child.webContents.executeJavaScript(`(() => {
            const bar = document.querySelector('.win-titlebar')
            const buttons = [...document.querySelectorAll('[data-titlebar-caption-button]')]
            const region = el => getComputedStyle(el).getPropertyValue('app-region') || getComputedStyle(el).getPropertyValue('-webkit-app-region');
            return { bridge: typeof window.electronAPI?.windowControls?.ToggleMaximize === 'function',
              isolated: typeof window.winUIOnWebDesktop === 'undefined',
              overlay: navigator.windowControlsOverlay?.visible === true,
              count: buttons.length, top: bar?.getBoundingClientRect().top,
              drag: bar && region(bar),
              noDrag: buttons.every(button => region(button) === 'no-drag') }
          })()`)
          await verifyWindowsDpi(child)
          const chrome = await wait(async () => { const state = await inspect(); return state.count === 3 && state }, 'Missing custom child caption')
          if (!chrome.bridge || !chrome.isolated || chrome.overlay || chrome.top !== 0 || chrome.drag !== 'drag' || !chrome.noDrag) {
            throw new Error('Child title bar is not integrated: ' + JSON.stringify(chrome))
          }
          if (variant === 'tab') await verifyTabCaptionLayout(child, wait)
          await verifyWebCaptionClicks(child)
          const closed = new Promise(resolve => child.once('closed', resolve))
          void child.webContents.executeJavaScript(`document.querySelector('[data-titlebar-caption-button="close"]').click()`).catch(() => {})
          await wait(() => child.isDestroyed(), 'Child custom close button did not close its window')
          await closed
        }
        results.push(route + '#' + index)
      } catch (error) { if (!child.isDestroyed()) console.error('Sample state:', child.webContents.getURL(), await child.webContents.executeJavaScript('JSON.stringify({ origin: window.location.origin, opener: !!window.opener, body: document.body?.innerText?.slice(0,450), bridge: !!window.__winuiTabViewPwaBridgeV1 })')); throw error } finally { if (!child.isDestroyed()) child.close() }
    }
  }
  return results
}

async function verifyTabCaptionLayout(window, wait) {
  const contents = window.webContents
  const layout = () => contents.executeJavaScript(`(() => {
    const strip = document.querySelector('[data-part="TabContainerGrid"]')
    const tabs = strip.querySelector('[data-part="ScrollViewer"]')
    const panel = document.querySelector('[data-part="TabContentPresenter"]')
    const buttons = [...document.querySelectorAll('[data-titlebar-caption-button]')]
    const box = el => el.getBoundingClientRect()
    const band = box(strip), scroll = box(tabs)
    const add = box(strip.querySelector('[data-part="AddButton"]'))
    const lastRight = Math.max(scroll.right, add.right)
    return { top: band.top, height: band.height, panelTop: box(panel).top,
      count: strip.querySelectorAll('[role=tab]').length,
      overflow: Boolean(strip.querySelector('[data-part="ScrollIncreaseButton"]')),
      valid: buttons.length === 3 && buttons.every(button => {
        const r = box(button), h = document.elementFromPoint(r.left + r.width/2, r.top + r.height/2)
        return r.top >= band.top - 1 && r.bottom <= band.bottom + 1 && r.left >= lastRight - 1 && button.contains(h)
      }) && Math.abs(box(buttons.at(-1)).right - innerWidth) < 2 }
  })()`)
  const check = async (label, overflow = false) => {
    let state
    await wait(async () => {
      state = await layout()
      return state.valid && Math.abs(state.top) < 1 && Math.abs(state.panelTop - state.height) < 2 &&
        state.height <= 48 && (!overflow || (state.overflow && state.count >= 12))
    }, 'TabView must share one caption row at ' + label).catch(error => { throw new Error(error.message + ': ' + JSON.stringify(state)) })
  }
  const original = window.getSize()
  await check('initial width')
  await contents.executeJavaScript(`(() => { for (let n = 0; n < 10; n++) document.querySelector('[data-part="AddButton"]').click() })()`)
  window.setSize(390, original[1])
  await check('narrow width with overflowing tabs', true)
  window.setSize(...original)
  await contents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))))')
  await check('restored width')
}
async function verifyWindowsDpi(window) {
  const nativeDpi = readWindowsDpi?.(window)
  if (!nativeDpi) throw new Error('Cannot verify native Window DPI')
  const rendererDpr = await window.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => resolve(devicePixelRatio)))')
  const monitorDpr = nativeDpi / 96
  const electronDpr = screen.getDisplayMatching(window.getBounds()).scaleFactor
  if (Math.abs(rendererDpr - monitorDpr) > 0.005) {
    throw new Error('Gallery renderer does not match native DPI: ' + JSON.stringify({ rendererDpr, monitorDpr, electronDpr }))
  }
  console.log('Gallery Windows DPI:', JSON.stringify({ monitorDpr, rendererDpr, electronDpr }))
}

async function verifyMainTitleBarSearch(window) {
  const contents = window.webContents
  const minSize = window.getMinimumSize()
  const bounds = window.getBounds()
  const wait = async (expression) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await contents.executeJavaScript(expression)) return
      await new Promise(resolve => setTimeout(resolve, 30))
    }
    throw new Error('Main title-bar search: ' + expression)
  }
  try {
    window.setMinimumSize(360, minSize[1])
    window.setSize(360, bounds.height)
    await wait(`(() => {
      const button = document.querySelector('.gallery-titlebar-search-button')
      const field = document.querySelector('.gallery-titlebar-search')
      const caption = document.querySelector('[data-titlebar-caption-button=minimize]')
      if (!button || field || !caption) return false
      const box = button.getBoundingClientRect()
      return box.width >= 24 && box.right < caption.getBoundingClientRect().left &&
        getComputedStyle(button).getPropertyValue('app-region') === 'no-drag'
    })()`)
    await contents.executeJavaScript("document.querySelector('.gallery-titlebar-search-button').click()")
    await wait("!!document.querySelector('.gallery-compact-search-popup input')")
    window.setSize(850, bounds.height)
    await wait("!!document.querySelector('.gallery-titlebar-search input') && !document.querySelector('.gallery-compact-search-popup, .win-asb-popup')")
  } finally {
    window.setMinimumSize(...minSize)
    window.setBounds(bounds)
  }
  console.log('Gallery main title-bar search: narrow button, caption hit-test clearance, and popup teardown passed.')
}

async function verifyWebCaptionClicks(window) {
  const contents = window.webContents
  const notificationContentsId = contents.id
  contents.once('destroyed', () => notificationSurveys.delete(notificationContentsId))
  const cdp = contents.debugger
  const wait = async (check, message) => {
    for (let count = 0; count < 100; count++) {
      if (await check()) return
      await new Promise(resolve => setTimeout(resolve, 30))
    }
    throw new Error(message)
  }
  const current = () => contents.executeJavaScript(`document.querySelector('[data-titlebar-caption-button="maximize"]').getAttribute('aria-pressed')`)
  const verifyFluentGlyph = async code => {
    if (process.platform !== 'win32') return
    const expected = code.toString(16).toUpperCase()
    await wait(() => contents.executeJavaScript(`(() => {
      const button = document.querySelector('[data-titlebar-caption-button="maximize"]')
      const glyph = button?.querySelector('svg')
      if (!glyph) return null
      const box = glyph.getBoundingClientRect()
      const style = getComputedStyle(glyph)
      const rect = glyph.querySelector('rect')
      return {
        code: glyph.getAttribute('data-caption-glyph'),
        structure: Array.from(glyph.children).map(child => child.localName).join(','),
        group: Array.from(glyph.querySelector('g')?.children || []).map(child => child.localName).join(','),
        rectWidth: Number(rect?.getAttribute('width')),
        rectHeight: Number(rect?.getAttribute('height')),
        radius: Number(rect?.getAttribute('rx')),
        viewBox: glyph.getAttribute('viewBox'),
        stroke: glyph.getAttribute('stroke'),
        strokeWidth: Number(glyph.getAttribute('stroke-width')),
        fill: glyph.getAttribute('fill'),
        overflow: style.overflow,
        width: box.width, height: box.height, dpr: devicePixelRatio
      }
    })()`).then(a => {
      if (!a) return false
      const maximized = code === 0xE923
      const size = Math.floor(10 * a.dpr) / a.dpr
      return a.code === expected &&
        a.structure === (maximized ? 'g' : 'rect') &&
        a.group === (maximized ? 'path,rect' : '') &&
        a.rectWidth === (maximized ? 7 : 9) && a.rectHeight === a.rectWidth &&
        a.radius === .975 && a.viewBox === '0 0 10 10' &&
        a.stroke === 'currentColor' && a.strokeWidth === 1 && a.fill === 'none' &&
        a.overflow === 'visible' &&
        Math.abs(a.width - size) < .03 && Math.abs(a.height - size) < .03
    }), 'Wrong native Fluent caption glyph: ' + expected)
  }
  const clickCaption = async () => {
    const x = await contents.executeJavaScript(`(() => {
      const button = document.querySelector('[data-titlebar-caption-button="maximize"]');
      const r = button.getBoundingClientRect();
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return { x: r.x + r.width / 2, y: r.y + r.height / 2, hit: hit === button || button.contains(hit) };
    })()`)
    if (!x.hit) throw new Error('The maximize/restore button is covered.')
    await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x.x, y: x.y })
    await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, x: x.x, y: x.y })
    await cdp.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, x: x.x, y: x.y })
  }
  cdp.attach('1.3')
  try {
    await contents.executeJavaScript(`window.galleryTrustedCaptionClicks = 0;
      document.addEventListener('click', event => {
        if (event.isTrusted && event.target.closest('[data-titlebar-caption-button="maximize"]')) {
          window.galleryTrustedCaptionClicks++;
        }
      }, true);`)
    await verifyFluentGlyph(0xE922)
    await clickCaption()
    await wait(async () => window.isMaximized() && await current() === 'true', 'Caption click did not maximize the window.').catch(async error => { throw new Error(error.message + ' native=' + window.isMaximized() + ' state=' + await current() + ' clicks=' + await contents.executeJavaScript('window.galleryTrustedCaptionClicks')) })
    await verifyFluentGlyph(0xE923)
    await clickCaption()
    await wait(async () => !window.isMaximized() && await current() === 'false', 'Caption click did not restore the window.')
    const clicks = await contents.executeJavaScript('window.galleryTrustedCaptionClicks')
    if (clicks !== 2) throw new Error('Expected two trusted caption clicks, got ' + clicks)
    await verifyFluentGlyph(0xE922)
    console.log('Gallery caption click regression: maximize -> restore, native state and glyph synchronized.')
  } finally { cdp.detach() }
}

function openExternal(raw) {
  let url
  try { url = new URL(raw) } catch { return }
  if (url.protocol === 'https:' && !url.username && !url.password) void shell.openExternal(url.href).catch(console.error)
}
async function present(route) {
  if (lifecycle.quitting) return null
  if (!app.isReady()) { currentRoute = route; await app.whenReady() }
  if (lifecycle.quitting) return null
  const focused = BrowserWindow.getFocusedWindow()
  let window = focused && windows.has(focused) && !focused.isDestroyed() ? focused : [...windows].find(candidate => !candidate.isDestroyed())
  const loadRoute = async (target, next) => {
    try { await target.loadURL(APP_URL + next) }
    catch (error) {
      if (error.code !== 'ERR_ABORTED' || target.isDestroyed() || !trust(target.webContents.getURL())) throw error
    }
  }
  if (!window) {
    window = createWindow()
    await loadRoute(window, route ?? '')
  } else {
    if (route) await loadRoute(window, route)
    if (!smoke && !lifecycle.quitting && !window.isDestroyed()) {
      if (window.isMinimized()) window.restore()
      window.show()
      window.focus()
    }
  }
  return window
}
function senderIsTrusted(event) {
  return [...windows].some(window => !window.isDestroyed() && window.webContents === event.sender) &&
    event.senderFrame && event.senderFrame === event.sender.mainFrame && trust(event.senderFrame.url)
}
// A sample may only use caption IPC for its own window, never Gallery system APIs.
function captionSenderIsTrusted(event) {
  if (senderIsTrusted(event)) return true
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) return false
  const kind = sampleCaptionWindows.get(BrowserWindow.fromWebContents(event.sender))
  return !!kind && sampleDocument(event.senderFrame.url) === kind
}
function register(channel, fn) {
  ipcMain.handle(channel, (event, ...args) => senderIsTrusted(event) ? fn(...args) : false)
}
function setBackdropTheme(win, theme) {
  if (!setDarkBackdropMode) return true
  const hwnd = win.getNativeWindowHandle()
  const value = Buffer.alloc(4)
  value.writeInt32LE(theme === 'Dark' ? 1 : 0)
  return setDarkBackdropMode(hwnd.length === 8 ? hwnd.readBigUInt64LE() : BigInt(hwnd.readUInt32LE()), 20, value, 4) === 0
}
function backdropSender(event, scope) {
  if (!nativeMica || !event.senderFrame || event.senderFrame !== event.sender.mainFrame) return null
  const win = BrowserWindow.fromWebContents(event.sender)
  if (!win || win.isDestroyed()) return null
  const url = event.senderFrame.url
  if (scope === 'window') {
    return sampleCaptionWindows.get(win) === 'backdrop' && sampleDocument(url) === 'backdrop' &&
      new URL(url).searchParams.get('systemBackdropSampleKind') === 'SystemBackdrops' ? win : null
  }
  return scope === 'application' && senderIsTrusted(event) ? win : null
}
function registerBackdropIpc() {
  const wallpaperWindows = new WeakMap()
  const wallpaperInvalidators = new Set()
  const stopWallpaperWatch = readMicaWallpaper.Watch(() => {
    for (const invalidate of wallpaperInvalidators) invalidate()
  })
  app.once('will-quit', stopWallpaperWatch)
  const materialHostWindow = event => {
    if (!['darwin', 'linux'].includes(process.platform) || !event.senderFrame || event.senderFrame !== event.sender.mainFrame) return null
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || win.isDestroyed()) return null
    const url = event.senderFrame.url
    return senderIsTrusted(event) || sampleCaptionWindows.get(win) === 'backdrop' && sampleDocument(url) === 'backdrop' &&
      new URL(url).searchParams.get('systemBackdropSampleKind') === 'SystemBackdrops' ? win : null
  }
  ipcMain.handle('gallery:desktop-acrylic-supported', event => {
    const win = materialHostWindow(event)
    return !!win && desktopAcrylicHost.supports(win)
  })
  ipcMain.handle('gallery:desktop-acrylic-apply', (event, kind, theme, active) => {
    const win = materialHostWindow(event)
    if (!win || !['none', 'Base', 'Thin'].includes(kind) || !['Light', 'Dark'].includes(theme) || typeof active !== 'boolean') return false
    return desktopAcrylicHost.apply(win, kind !== 'none' && active, theme, kind)
  })
  ipcMain.on('gallery:mica-position-applied', (event, ticket) => {
    const win=materialHostWindow(event)
    if (win && process.platform === 'linux' && Number.isSafeInteger(ticket)) wallpaperWindows.get(win)?.positions.ack(ticket)
  })
  ipcMain.handle('gallery:mica-wallpaper', async (event, theme, revision) => {
    if (!['darwin', 'linux'].includes(process.platform) || (theme !== 'Dark' && theme !== 'Light') ||
        (revision !== undefined && (typeof revision !== 'string' || !/^\d{1,20}$/.test(revision))) ||
        !event.senderFrame || event.senderFrame !== event.sender.mainFrame) return null
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || win.isDestroyed()) return null
    const url = event.senderFrame.url
    const ownSample = sampleCaptionWindows.get(win) === 'backdrop' && sampleDocument(url) === 'backdrop' &&
      new URL(url).searchParams.get('systemBackdropSampleKind') === 'SystemBackdrops'
    if (!senderIsTrusted(event) && !ownSample) return null
    if (!wallpaperWindows.has(win)) {
      const invalidate = () => { if (!win.isDestroyed()) win.webContents.send('gallery:mica-geometry') }
      let lastGeometry
      const positions = createWallpaperPlacementMailbox((geometry,ticket) => {
        if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('gallery:mica-position', geometry, ticket)
      })
      const resetPositions = (_event, _url, sameDocument, mainFrame) => { if (mainFrame && !sameDocument) { positions.reset(); lastGeometry=undefined } }
      win.webContents.on('did-start-navigation', resetPositions)
      const publishGeometry = (geometry, fromRead = false) => {
        if (!geometry) return
        const displayKey = JSON.stringify([geometry.Display, geometry.ZoomFactor, geometry.Origin])
        const fullKey = JSON.stringify(geometry)
        if (lastGeometry?.fullKey === fullKey) return
        const displayChanged = lastGeometry && lastGeometry.displayKey !== displayKey
        lastGeometry = { fullKey, displayKey }
        if (fromRead) return
        if (displayChanged) invalidate()
        if (process.platform === 'linux') positions.offer(geometry)
        else win.webContents.send('gallery:mica-position', geometry)
      }
      const fastLinuxMotion = process.platform === 'linux' && wallpaperOrigin(process.platform, process.env, app.commandLine.getSwitchValue('ozone-platform')) === 'Known'
      const motion = observeWallpaperGeometry(win, () => publishGeometry(readMicaWallpaper.Geometry(win)), {
        poll: fastLinuxMotion,
        immediate: fastLinuxMotion,
        pollInterval: fastLinuxMotion ? 8 : 16,
        delay: 16,
      })
      wallpaperWindows.set(win, { publish: publishGeometry, positions })
      wallpaperInvalidators.add(invalidate)
      screen.on('display-metrics-changed', invalidate); screen.on('display-added', invalidate); screen.on('display-removed', invalidate)
      win.once('closed', () => { motion.close(); positions.reset(); wallpaperInvalidators.delete(invalidate); screen.off('display-metrics-changed', invalidate); screen.off('display-added', invalidate); screen.off('display-removed', invalidate) })
    }
    const frame = event.senderFrame
    const result = await readMicaWallpaper(win, theme, revision)
    if (event.senderFrame !== frame || frame !== event.sender.mainFrame || frame.url !== url) return null
    wallpaperWindows.get(win)?.publish(result?.Geometry, true)
    return result
  })
  const validBrushProfile = profile => profile && ['tint', 'tintAlpha', 'luminosityColor', 'luminosity'].every(key =>
    Number.isInteger(profile[key]) && profile[key] >= 0 && profile[key] <=
      (key === 'tint' || key === 'luminosityColor' ? 0xffffff : 255))
  const regionWindow = event => {
    const win = backdropSender(event, 'application')
    return win && appRoute(event.senderFrame.url)?.split('?')[0] === '#/systembackdropelement' ? win : null
  }
  ipcMain.handle('gallery:backdrop-region-capabilities', (event, mode) =>
    !!regionWindow(event) && (mode === 'acrylic' || mode === 'mica') && desktopAcrylic?.supportsRegion(mode === 'mica') === true)
  ipcMain.handle('gallery:set-backdrop-region', (event, kind, shape, profile) => {
    const win = regionWindow(event)
    if (!win || ![0, 1, 2].includes(kind) || !Array.isArray(shape) || shape.length !== 9 ||
      !shape.every((n, i) => Number.isInteger(n) && n >= (i < 2 ? -16384 : 0) && n <= 16384) ||
      !validBrushProfile(profile)) return false
    return desktopAcrylic?.applyRegion(win, kind, shape, profile) === true
  })
  ipcMain.handle('gallery:clear-backdrop-region', event => {
    const win = backdropSender(event, 'application')
    if (!win) return false
    desktopAcrylic?.clearRegion(win)
    return true
  })
  ipcMain.handle('gallery:backdrop-capabilities', (event, scope) => !!backdropSender(event, scope))
  ipcMain.handle('gallery:thin-backdrop-capabilities', (event, scope) => !!backdropSender(event, scope))
  ipcMain.handle('gallery:set-backdrop', (event, scope, id, material, theme, active = true) => {
    const win = backdropSender(event, scope)
    if (!win || id !== null || typeof active !== 'boolean' ||
      !['none', 'mica', 'tabbed', 'acrylic', 'acrylic-thin'].includes(material) || !['Light', 'Dark'].includes(theme)) return false
    try {
      if (!setBackdropTheme(win, theme)) throw new Error('Could not apply the backdrop theme')
      // DWMSBT_TRANSIENTWINDOW is the OS-provided Desktop Acrylic root.
      // The Gallery paints the reduced AcrylicBrush overlay without blur.
      const backdrop = material === 'acrylic-thin' || material === 'acrylic' ? (active ? 'acrylic' : 'none') : material
      const startup = startupScreens.get(win)
      if (startup && !startup.backingReady) {
        startup.material = backdrop
        if (backdrop === 'none') startup.finalColor = startupBackground(theme === 'Dark')
      } else {
        // A cleared system backdrop exposes the actual unmaterialed WinUI
        // window base. Keep DWM-owned materials fully transparent.
        // Electron resets the background to white when setting material=none.
        if (backdrop === 'none') { win.setBackgroundMaterial('none'); win.setBackgroundColor(startupBackground(theme === 'Dark')) }
        else { win.setBackgroundColor('#00000000'); win.setBackgroundMaterial(backdrop) }
      }
      return true
    } catch (error) {
      console.warn('Windows backdrop unavailable:', error.message)
      return false
    }
  })
}
function registerIpc() {
  ipcMain.on('gallery:ink-pen-begin', (event, stroke, tool) => {
    if (!inkPen || !senderIsTrusted(event) || new URL(event.senderFrame.url).hash !== '#/inkcanvas') return
    inkPen.begin(BrowserWindow.fromWebContents(event.sender), stroke, tool)
  })
  ipcMain.on('gallery:ink-pen-end', (event, stroke) => {
    if (inkPen && senderIsTrusted(event)) inkPen.end(BrowserWindow.fromWebContents(event.sender), stroke)
  })
  ipcMain.on('gallery:startup-system-theme', (event, dark) => {
    if (!supportsColoredOverlay || typeof dark !== 'boolean' || !senderIsTrusted(event)) return
    startupScreens.get(BrowserWindow.fromWebContents(event.sender))?.updateAppearance(dark)
  })
  ipcMain.on('gallery:startup-viewport', (event, viewport) => {
    if (!supportsColoredOverlay || !senderIsTrusted(event)) return
    const state = startupScreens.get(BrowserWindow.fromWebContents(event.sender))
    if (!state || !viewport) return
    const { Width, Height, Dpr, ScreenX, ScreenY, Caption } = viewport
    if (![Width, Height, Dpr, ScreenX, ScreenY].every(Number.isFinite) ||
        Width < 1 || Width > 65536 || Height < 1 || Height > 65536 || Dpr < 0.1 || Dpr > 20 ||
        Math.abs(ScreenX) > 262144 || Math.abs(ScreenY) > 262144 ||
        (Caption !== null && (!Array.isArray(Caption) || Caption.length !== 4 || !Caption.every(Number.isFinite)))) return
    state.viewport = { Width, Height, Dpr, ScreenX, ScreenY, Caption }
  })
  ipcMain.handle('gallery:startup-center', async (event, viewport) => {
    if (!senderIsTrusted(event)) return null
    const win = BrowserWindow.fromWebContents(event.sender)
    const state = startupScreens.get(win)
    if (!win || win.isDestroyed() || !state) return null
    if (!supportsColoredOverlay) return startupCenterOffset(win.getBounds(), win.getContentBounds(), win.webContents.getZoomFactor() || 1, true, viewport)
    const frame = await state.waitForLogoRelease()
    if (!frame || win.isDestroyed() || !win.isVisible() && !smoke || startupScreens.get(win) !== state) return null
    const originKnown = wallpaperOrigin(process.platform, process.env, app.commandLine.getSwitchValue('ozone-platform')) === 'Known'
    // The renderer probe can time out during initialization even though the
    // native window is visible. Native bounds still define the center, and
    // the preload can take viewport measurements locally in this case.
    const outer = frame?.Outer ?? win.getBounds()
    const content = frame?.Content ?? win.getContentBounds()
    const zoom = frame?.Zoom ?? (win.webContents.getZoomFactor() || 1)
    const center = originKnown ? { X: outer.x + outer.width / 2 - content.x, Y: outer.y + outer.height / 2 - content.y } : null
    return { ...startupCenterOffset(outer, content, zoom, originKnown, frame?.Viewport), Viewport: frame?.Viewport, Zoom: zoom, OriginKnown: originKnown, CenterInContent: center, Shown: true }
  })
  ipcMain.on('gallery:startup-materials-ready', event => {
    if (!supportsColoredOverlay || !senderIsTrusted(event)) return
    startupScreens.get(BrowserWindow.fromWebContents(event.sender))?.completeMaterials()
  })
  ipcMain.on('gallery:startup-ready', event => {
    if (!senderIsTrusted(event)) return
    startupScreens.get(BrowserWindow.fromWebContents(event.sender))?.ready()
  })
  register('gallery:capabilities', async () => ({
    Notifications: Notification.isSupported(),
    NotificationFeatures: await getNotificationFeatures(),
    Badges: process.platform === 'win32' ? Boolean(windowsBadge) : commonPlatforms.has(process.platform),
    BadgeDot: process.platform === 'darwin',
    BadgeGlyphs: Boolean(windowsBadge),
    JumpList: Boolean(taskMenuKind(process.platform,app)),
    JumpListKind: taskMenuKind(process.platform,app),
  }))
  if (usesWebCaption) {
    const user32 = require('koffi').load('user32.dll')
    const systemMenu = user32.func('void * __stdcall GetSystemMenu(void *hwnd, int revert)')
    const trackMenu = user32.func('uint32_t __stdcall TrackPopupMenuEx(void *menu, uint32_t flags, int x, int y, void *hwnd, void *params)')
    const enableItem = user32.func('uint32_t __stdcall EnableMenuItem(void *menu, uint32_t item, uint32_t flags)')
    const systemMetrics = user32.func('int __stdcall GetSystemMetrics(int index)')
    const postMessage = user32.func('bool __stdcall PostMessageW(void *hwnd, uint32_t msg, uintptr_t wParam, intptr_t lParam)')
    ipcMain.handle('gallery:window-system-menu', (event, icon) => {
      if (!captionSenderIsTrusted(event)) return false
      const win = BrowserWindow.fromWebContents(event.sender)
      if (!win || win.isDestroyed() || !win.isFocused() || win.isFullScreen()) return false
      const zoom = win.webContents.getZoomFactor()
      const bounds = win.getContentBounds()
      if (!icon || ![icon.X, icon.Y, icon.Width, icon.Height].every(Number.isFinite)
        || icon.Width <= 0 || icon.Height <= 0 || icon.Width > 128 || icon.Height > 128) return false
      const x = Math.round(icon.X * zoom)
      const y = Math.round((icon.Y + icon.Height) * zoom)
      if (x < 0 || x >= bounds.width || icon.Y < 0 || y > 128) return false
      const point = screen.dipToScreenPoint({ x: bounds.x + x, y: bounds.y + y })
      const raw = win.getNativeWindowHandle()
      const hwnd = raw.length === 8 ? raw.readBigUInt64LE() : BigInt(raw.readUInt32LE())
      const menu = systemMenu(hwnd, 0)
      if (!menu) return false
      // Chromium's hidden non-client caption may ignore SC_MOUSEMENU. Track
      // the HWND's own menu explicitly and route the chosen system command.
      const maximized = win.isMaximized()
      for (const [id, enabled] of [
        [0xf120, maximized], // Restore
        [0xf010, !maximized && win.isMovable()],
        [0xf000, !maximized && win.isResizable()],
        [0xf020, win.isMinimizable()],
        [0xf030, !maximized && win.isMaximizable()],
        [0xf060, win.isClosable()],
      ]) enableItem(menu, id, enabled ? 0 : 1) // MF_BYCOMMAND with MF_ENABLED/MF_GRAYED
      // Keep menu tracking on the native owner thread; TPM_RETURNCMD avoids
      // receiving a WM_COMMAND for an item that expects WM_SYSCOMMAND.
      const horizontalAlignment = systemMetrics(40) ? 0x0008 : 0 // SM_MENUDROPALIGNMENT
      const command = trackMenu(menu, 0x0100 | 0x0080 | 0x0002 | horizontalAlignment, point.x, point.y, hwnd, null)
      if (command && !win.isDestroyed()) postMessage(hwnd, 0x0112, command, 0)
      return true
    })
  }
  ipcMain.handle('gallery:caption-theme', (event, dark) => {
    if (typeof dark !== 'boolean') return false
    const trustedApp = senderIsTrusted(event)
    const contents = event.sender
    const isStandardSample = event.senderFrame && event.senderFrame === contents.mainFrame &&
      sampleCaptionWindows.get(BrowserWindow.fromWebContents(contents)) === 'backdrop' &&
      sampleDocument(event.senderFrame.url) === 'backdrop' &&
      ['SystemBackdrops','CreateMultipleWindows'].includes(new URL(event.senderFrame.url).searchParams.get('systemBackdropSampleKind'))
    if (!trustedApp && !isStandardSample) return false
    if (supportsColoredOverlay) {
      const window = BrowserWindow.fromWebContents(event.sender)
      const startup = startupScreens.get(window)
      if (startup) startup.captionDark = dark
      else if (window) window.setTitleBarOverlay(captionOverlay(dark))
    }
    return true
  })
  ipcMain.handle('gallery:snap-caption-mode', (event, mode) => {
    if (!setNativeSnapRect || !captionSenderIsTrusted(event) || (mode !== 'Web' && mode !== 'NativeSnap')) return false
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window) return false
    activeSnap.set(window, mode === 'NativeSnap')
    if (mode === 'Web') { setNativeSnapRect(window); const startup = startupScreens.get(window); if (startup) startup.snapRect = null }
    return true
  })
  ipcMain.on('gallery:snap-caption-rect', (event, values) => {
    if (!setNativeSnapRect || !captionSenderIsTrusted(event) || !Array.isArray(values) || values.length !== 4 ||
        values.some(value => !Number.isInteger(value) || value < 0 || value > 512)) return
    const window = BrowserWindow.fromWebContents(event.sender)
    if (window && activeSnap.get(window) === true) {
      const startup = startupScreens.get(window)
      if (startup) startup.snapRect = values
      else setNativeSnapRect(window, values)
    }
  })
  // Only a trusted Gallery frame may act on its own BrowserWindow.
  ipcMain.handle('gallery:window-control', (event, operation) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    const linuxStartup = supportsColoredOverlay && startupScreens.has(window) && senderIsTrusted(event)
    if ((!usesWebCaption || !captionSenderIsTrusted(event)) && !linuxStartup) return false
    if (!window || window.isDestroyed()) return false
    switch (operation) {
      case 'is-maximized': return window.isMaximized()
      case 'minimize': window.minimize(); return true
      case 'toggle-maximize':
        if (window.isMaximized()) window.unmaximize()
        else window.maximize()
        return true
      case 'close': setImmediate(() => { if (!window.isDestroyed()) window.close() }); return true
      default: return false
    }
  })
  register('gallery:notification', showNotification)
  ipcMain.handle('gallery:notification-survey-take', event => {
    if (!senderIsTrusted(event) || new URL(event.senderFrame.url).hash !== '#/appnotification') return null
    const survey = notificationSurveys.get(event.sender.id) ?? null
    notificationSurveys.delete(event.sender.id)
    return survey
  })
  ipcMain.handle('gallery:notification-action-take', event => {
    if (!senderIsTrusted(event)) return null
    const route = appRoute(event.senderFrame.url)
    const queue = notificationActions.get(event.sender.id)
    const index = queue?.findIndex(item => item.Route === route) ?? -1
    if (index < 0) return null
    const [item] = queue.splice(index,1)
    if (!queue.length) notificationActions.delete(event.sender.id)
    return item.Action
  })
  register('gallery:set-badge', count => setBadge(count === undefined ? -1 : count))
  register('gallery:set-badge-glyph', setBadgeGlyph)
  register('gallery:clear-badge', () => setBadge(0))
  register('gallery:jump-list', setJumpList)
  const fileClipboard={clipboard,ClipboardItem,dialog}
  const clipboardOwner=(event,requireFocus=true)=>{
    if(!senderIsTrusted(event)||new URL(event.senderFrame.url).hash!=='#/clipboard')return null
    const owner=BrowserWindow.fromWebContents(event.sender)
    return owner&&!owner.isDestroyed()&&(!requireFocus||owner.isFocused())?owner:null
  }
  ipcMain.handle('gallery:clipboard-file-capability',event=>!!clipboardOwner(event,false)&&isNativeFileClipboardSupported(fileClipboard))
  ipcMain.handle('gallery:clipboard-copy-selected-files',async event=>{
    const owner=clipboardOwner(event)
    if(!owner)return null
    return copySelectedFileReferences(fileClipboard,owner,()=>!owner.isDestroyed()&&senderIsTrusted(event)&&new URL(event.senderFrame.url).hash==='#/clipboard')
  })
  ipcMain.handle('gallery:clipboard-read-file-names',event=>clipboardOwner(event)?readFileReferenceNames(fileClipboard):null)
  ipcMain.handle('gallery:clipboard-monitor-capability',event=>!!clipboardOwner(event,false)&&Boolean(clipboardMonitor))
  ipcMain.handle('gallery:clipboard-monitor-enable',(event,enabled)=>{
    const owner=clipboardOwner(event,enabled===true)
    if(!owner||!clipboardMonitor||typeof enabled!=='boolean')return false
    if(enabled)return clipboardMonitor.start(owner)
    clipboardMonitor.stop(owner);return true
  })
  ipcMain.handle('gallery:clipboard-options-capability',event=>!!clipboardOwner(event,false)&&Boolean(clipboardOptions))
  ipcMain.handle('gallery:clipboard-copy-options',(event,value,history,roaming)=>!!clipboardOwner(event)&&Boolean(clipboardOptions?.copy(value,history,roaming)))
}
function supportsInteractiveNotification() {
  return process.platform === 'win32' && Notification.isSupported() && typeof Notification.handleActivation === 'function'
}

async function getNotificationFeatures() {
  return notificationFeatures(process.platform, Notification.isSupported(), supportsInteractiveNotification(), await linuxNotificationHost?.capabilities())
}

function deliverNotificationActivation(activation) {
  if (!activation) return
  void present(activation.Route).then(window => {
    if (!window || window.isDestroyed()) return
    const contents = window.webContents
    if (activation.Survey) {
      notificationSurveys.set(contents.id,activation.Survey)
      contents.send('gallery:notification-survey-ready')
    }
    if (activation.Action) {
      const queue = notificationActions.get(contents.id) ?? []
      if (queue.length >= 32) queue.shift()
      queue.push({ Route:activation.Route, Action:activation.Action })
      notificationActions.set(contents.id,queue)
      contents.send('gallery:notification-action-ready')
    }
  }).catch(error => console.error('Notification activation failed:', error))
}

function updateOwnNotificationShortcut() {
  if (!app.isPackaged || windowsBadge || smoke) return
  const shortcut = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', product + '.lnk')
  try {
    if (!fs.existsSync(shortcut)) return
    const details = shell.readShortcutLink(shortcut)
    if (fs.realpathSync(details.target).toLowerCase() !== fs.realpathSync(process.execPath).toLowerCase()) return
    if (details.appUserModelId === appId && details.toastActivatorClsid?.toLowerCase() === app.toastActivatorCLSID.toLowerCase()) return
    shell.writeShortcutLink(shortcut, 'update', { appUserModelId: appId, toastActivatorClsid: app.toastActivatorCLSID })
  } catch (error) { console.warn('Unable to update Gallery notification shortcut:', error.message) }
}

function showNotification(input) {
  const data = notificationPayload(input)
  if (!data) return false
  if (!data.Tag) return showNotificationNow(data)
  // Serialize only replacements of the same Tag. A different notification is
  // never delayed by a preview replacement or by Linux's async native close.
  const task = (notificationTagTails.get(data.Tag) ?? Promise.resolve()).then(() => showNotificationNow(data))
  const settled = task.catch(error => { console.error('Notification failed:',error); return false })
  notificationTagTails.set(data.Tag,settled)
  void settled.finally(() => { if (notificationTagTails.get(data.Tag) === settled) notificationTagTails.delete(data.Tag) })
  return settled
}

async function showNotificationNow(data) {
  const features = await getNotificationFeatures()
  if (!Notification.isSupported() ||
      (data.Survey && !features.Controls) || (data.Progress && !features.Progress) ||
      (data.Sound && !features.Sound) || (data.Image && !features.HeroImage) ||
      !notificationControlsSupported(data, features, process.platform)) return false
  const key = data.Tag || Symbol()
  const replaceActive = async () => {
    const previous = active.get(key)
    if (previous) {active.delete(key); await previous.close()}
    if (active.size >= 32) {
      const oldest = active.keys().next().value, item=active.get(oldest)
      active.delete(oldest);await item?.close()
    }
  }
  if (process.platform === 'linux' && data.Progress) {
    await replaceActive()
    const notification = await linuxNotificationHost.showProgress(data)
    if (!notification) return false
    active.set(key, notification)
    return true
  }
  const iconFile = notificationImageFile(renderer, data.Icon)
  const imageFile = notificationImageFile(renderer, data.Image)
  const readImage = file => {
    if (!file) return undefined
    const result = nativeImage.createFromPath(file)
    return result.isEmpty() ? undefined : result
  }
  const icon = readImage(iconFile), image = readImage(imageFile)
  if ((data.Icon && !icon) || (data.Image && !image)) return false
  // Use an ordinary user-owned path outside AppData's MSIX virtualization,
  // package installation directories and ASAR. The shell runs outside our
  // package context and can read these local files directly. Only bundled,
  // validated notification assets are stored here, by their content hash.
  const notificationCache = path.join(app.getPath('home'), '.winuionwebgallery', 'notification-images')
  const actionIcons = new Map()
  if (process.platform === 'win32') for (const action of data.Actions ?? []) {
    if (!action.Icon) continue
    const file = notificationImageFile(renderer,action.Icon)
    if (!readImage(file)) return false
    const uri = windowsToastImageUri(file,notificationCache)
    if (!uri) return false
    actionIcons.set(action.Id,uri)
  }
  const options = nativeNotificationOptions(data, {
    platform: process.platform, icon, image,
    logoUri: process.platform === 'win32' ? windowsToastImageUri(iconFile, notificationCache) : undefined,
    heroUri: process.platform === 'win32' ? windowsToastImageUri(imageFile, notificationCache) : undefined,
    actionIcons,
  })
  if (!options) return false
  const notification = new Notification(options)
  await replaceActive()
  active.set(key, notification)
  const remove = () => { if (active.get(key) === notification) active.delete(key) }
  if (process.platform !== 'win32') notification.once('close', remove)
  notification.once('failed', (_, error) => { console.error('Notification failed:', error); remove() })
  notification.once('click', () => {
    remove()
    if (!supportsInteractiveNotification()) void present(data.Route).catch(console.error)
  })
  if (process.platform !== 'win32' && data.Actions?.length) {
    notification.on('action', (event, legacyIndex) => {
      const index = event?.actionIndex ?? legacyIndex
      if (!Number.isInteger(index)) return
      deliverNotificationActivation(localNotificationAction(data,data.Actions[index]))
    })
    if (process.platform === 'darwin' && options.hasReply) notification.on('reply', (event, legacyReply) => {
      const reply = event?.reply ?? legacyReply
      if (typeof reply !== 'string') return
      deliverNotificationActivation(localNotificationAction(data,data.Actions[0],{ [data.Inputs[0].Id]:reply }))
    })
  }
  return new Promise(resolve => {
    const timeout = setTimeout(() => complete(false), 4000)
    function complete(result) {
      clearTimeout(timeout)
      notification.off('show', shown)
      notification.off('failed', failed)
      resolve(result)
    }
    const shown = () => complete(true)
    const failed = () => complete(false)
    notification.once('show', shown)
    notification.once('failed', failed)
    try { notification.show() } catch { remove(); complete(false) }
  })
}

function setBadgeGlyph(glyph) {
  return windowsBadge?.SetBadgeAsGlyph(glyph) ?? false
}
function setBadge(count) {
  if (!Number.isSafeInteger(count) || count < -1) return false
  if (process.platform === 'win32') return windowsBadge?.SetBadgeAsCount(count) ?? false
  if (process.platform === 'darwin') return count < 0 ? app.setBadgeCount() : app.setBadgeCount(count)
  return process.platform === 'linux' && count >= 0 && app.setBadgeCount(count)
}
function setJumpList(input) {
  return setNativeTaskMenu({platform:process.platform,app,Menu,executable:process.execPath,present},input)
}

const { supportedAppWindowModes, parseSample, buildWindowOptions, updateLiveWindow, loadFrameAdapter, isTitleBarSample, getTitleBarPresentation } = require('./app-window.cjs')
const sampleFrame = loadFrameAdapter()
const appWindowSampleUrl = APP_URL + '?appWindowSample=1'
const appWindowSamples = new Map()
const getOwnAppWindow = event => {
  if (event.senderFrame !== event.sender.mainFrame || event.senderFrame?.url.split('#', 1)[0] !== appWindowSampleUrl) return null
  const child = BrowserWindow.fromWebContents(event.sender)
  return appWindowSamples.has(child) && !child.isDestroyed() ? child : null
}
const sampleTitleBar = child => {
  const sample = appWindowSamples.get(child)?.sample
  if (!sample || !isTitleBarSample(sample)) return undefined
  return getTitleBarPresentation(sample, child.isFocused(), nativeTheme.shouldUseDarkColors)
}
const updateSampleTitleBar = child => {
  if (child.isDestroyed()) return
  const titleBar = sampleTitleBar(child)
  if (!titleBar) return
  child.setTitleBarOverlay(titleBar.Caption)
  if (child.sampleCaptionHeight !== titleBar.Caption.height) {
    child.sampleCaptionHeight = titleBar.Caption.height
    // Electron on Windows recalculates the overlay geometry on bounds updates.
    if (!child.isMaximized() && !child.isMinimized()) child.setBounds(child.getBounds())
  }
  sendAppWindowState(child)
}
const windowState = child => ({
  TitleBar: sampleTitleBar(child),
  Maximizable: child.isMaximizable(),
  Minimizable: child.isMinimizable(),
  IsMaximized: child.isMaximized(),
})
const sendAppWindowState = child => {
  if (!child.isDestroyed() && child.webContents.getURL().split('#',1)[0] === appWindowSampleUrl) {
    child.webContents.send('gallery:app-window-state', windowState(child))
  }
}
const getAppWindowOwner = (event, sample) => {
  if (!sample || !supportedAppWindowModes().includes(sample.Mode) || event.senderFrame !== event.sender.mainFrame ||
      appRoute(event.senderFrame?.url)?.split('?')[0] !== (sample && isTitleBarSample(sample) ? '#/appwindowtitlebar' : '#/appwindow')) return null
  const parent = BrowserWindow.fromWebContents(event.sender)
  return parent && windows.has(parent) ? parent : null
}
ipcMain.handle('gallery:app-window-capabilities', event => {
  if (event.senderFrame !== event.sender.mainFrame || appRoute(event.senderFrame?.url)?.split('?')[0] !== '#/appwindow') return []
  const parent = BrowserWindow.fromWebContents(event.sender)
  return parent && windows.has(parent) ? supportedAppWindowModes().filter(mode => !mode.startsWith('titlebar-')) : []
})
ipcMain.handle('gallery:update-app-windows', (event, input) => {
  const sample = parseSample(input)
  const owner = getAppWindowOwner(event, sample)
  if (!owner || !sample) return false
  let success = true
  for (const [child, entry] of appWindowSamples) {
    if (entry.owner !== owner || entry.sample.Mode !== sample.Mode || child.isDestroyed()) continue
    const area = screen.getDisplayMatching(owner.getBounds()).workArea
    if (!updateLiveWindow(child, entry.sample, sample, area, sampleFrame)) { success = false; continue }
    entry.sample = sample
    if (isTitleBarSample(sample)) updateSampleTitleBar(child)
    else sendAppWindowState(child)
  }
  return success
})
ipcMain.handle('gallery:read-app-window', event => {
  const child = getOwnAppWindow(event)
  const data = appWindowSamples.get(child)?.sample
  if (!data) return null
  const { Title, Mode, Body, Close, Locale } = data
  return { Title, Mode, Body, Close, Locale, Mica: nativeMica, ...windowState(child) }
})
ipcMain.on('gallery:app-window-action', (event, action) => {
  const child = getOwnAppWindow(event)
  const entry = appWindowSamples.get(child)
  if (!entry) return
  const {Mode} = entry.sample
  const presenter = Mode === 'overlapped' || Mode === 'limits'
  const after = callback => {
    clearTimeout(entry.timer)
    entry.timer = setTimeout(() => { if (!child.isDestroyed()) callback() }, 3000)
  }
  if (action === 'close') child.close()
  else if (Mode === 'custom' && (action === 'hide' || action === 'show')) {
    clearTimeout(entry.timer)
    child.hide()
    if (action === 'show') after(() => { child.show(); child.focus() })
  } else if (presenter && action === 'maximize') {
    if (child.isMaximized()) child.unmaximize()
    else if (child.isMaximizable()) child.maximize()
    sendAppWindowState(child)
  }
  else if (presenter && child.isMinimizable() && (action === 'minimize' || action === 'restore')) {
    clearTimeout(entry.timer)
    child.minimize()
    if (action === 'restore') after(() => { child.restore(); child.focus() })
  }
})
ipcMain.handle('gallery:app-window', async (event, input) => {
  const sample = parseSample(input)
  const parent = getAppWindowOwner(event, sample)
  if (!parent || !windows.has(parent) || !sample || appWindowSamples.size >= 10) return false
  if (sample.Mode === 'modal' && [...appWindowSamples.values()].some(entry => entry.modalOwner === parent)) return false
  const monitor = screen.getDisplayMatching(parent.getBounds())
  if (sample.Mode === 'custom' && !smoke) {
    for (const [existing, entry] of appWindowSamples) {
      if (entry.owner === parent && entry.sample.Mode === 'custom' && !existing.isDestroyed() && !existing.isVisible()) {
        clearTimeout(entry.timer)
        existing.show()
        existing.focus()
        return true
      }
    }
  }
  const titleBarSample = isTitleBarSample(sample)
  if (titleBarSample) {
    for (const [existing, entry] of appWindowSamples) {
      if (entry.owner === parent && entry.sample.Mode === sample.Mode && !existing.isDestroyed()) {
        entry.sample = sample
        existing.focus()
        updateSampleTitleBar(existing)
        return true
      }
    }
  }
  const options = buildWindowOptions(sample, monitor.workArea, parent, iconPath, smoke)
  if (titleBarSample) {
    options.titleBarStyle = 'hidden'
    options.titleBarOverlay = getTitleBarPresentation(sample, false, nativeTheme.shouldUseDarkColors).Caption
  }
  if (nativeMica) options.backgroundColor = '#00000000'
  options.webPreferences.preload = path.join(__dirname,'app-window-preload.cjs')
  const child = new BrowserWindow(options)
  if (titleBarSample) child.sampleCaptionHeight = options.titleBarOverlay.height
  if (nativeMica) child.setBackgroundMaterial('mica')
  if (sample.Mode === 'overlapped') sampleFrame?.apply(child, sample.Border, sample.TitleBar)
  for (const name of ['maximize','unmaximize','minimize','restore']) child.on(name, () => sendAppWindowState(child))
  const entry = { sample, owner: parent, modalOwner: sample.Mode === 'modal' ? parent : null, timer: undefined }
  appWindowSamples.set(child, entry)
  const onSampleAppearanceChanged = () => updateSampleTitleBar(child)
  if (titleBarSample) {
    child.on('focus', onSampleAppearanceChanged)
    child.on('blur', onSampleAppearanceChanged)
    nativeTheme.on('updated', onSampleAppearanceChanged)
  }
  if (smoke) {
    child.webContents.on('preload-error', (_, file, error) => console.error(file, error))
    child.webContents.on('console-message', event => { if (event.level === 'error') console.error(event.message) })
  }
  if (process.platform !== 'darwin') child.setMenu(null)
  const closeWithParent = () => { if (!child.isDestroyed()) child.destroy() }
  syncWindowsScale(child, screen, readWindowsDpi)
  parent.once('closed', closeWithParent)
  child.once('closed', () => {
    clearTimeout(entry.timer)
    appWindowSamples.delete(child)
    parent.removeListener('closed', closeWithParent)
    if (titleBarSample) {
      nativeTheme.removeListener('updated', onSampleAppearanceChanged)
      if (!parent.isDestroyed() && appRoute(parent.webContents.getURL())?.split('?')[0] === '#/appwindowtitlebar')
        parent.webContents.send('gallery:app-window-closed', sample.Mode)
    }
  })
  child.webContents.setWindowOpenHandler(() => ({action:'deny'}))
  child.webContents.on('will-navigate',(event, url) => {
    event.preventDefault()

  })
  child.webContents.on('before-input-event',(event,inputEvent) => {
    if(inputEvent.type === 'keyDown' && inputEvent.key === 'Escape') {event.preventDefault(); child.close()}
  })
  try {
    await child.loadURL(appWindowSampleUrl)
    if (child.isDestroyed()) return false
    if (sample.Mode !== 'fullscreen') {
      const { x, y, width, height } = options
      if(process.platform==='linux'&&process.env.XDG_SESSION_TYPE!=='x11') child.setSize(width,height)
      else child.setBounds({x,y,width,height})
    }
    child.setTitle(sample.Title)
    if (!smoke) child.show()
    return true
  } catch {
    closeWithParent()
    return false
  }
})
async function verifyAppWindowTitleBar(owner) {
  const assert = require('node:assert/strict')
  const contents = owner.webContents
  const invoke = (method, options) => contents.executeJavaScript('window.winUIOnWebDesktop.' + method + '(' + JSON.stringify(options) + ')')
  const common = { Title:'AppWindowTitleBar smoke', Body:'Official window body', Close:'Close', Locale:'en-US' }
  const themed = {...common, Mode:'titlebar-theme', PreferredTheme:'Dark'}
  assert.equal(await invoke('ShowAppWindow', themed), false, 'IPC must reject unrelated routes')
  await owner.loadURL(APP_URL + '#/appwindowtitlebar')
  const wait = (target, selector) => target.executeJavaScript('new Promise((resolve,reject)=>{let n=0;const t=setInterval(()=>{if(document.querySelector('+JSON.stringify(selector)+')){clearInterval(t);resolve()}else if(++n>220){clearInterval(t);reject(Error("Missing sample control"))}},25)})')
  await wait(contents, '.app-window-title-bar-page')
  assert.equal(await contents.executeJavaScript('document.querySelectorAll("[data-titlebar-example]").length'),3)
  assert.equal(await invoke('ShowAppWindow', {...common, Mode:'center'}), false, 'other samples remain route-scoped')
  const modes = [
    {...common, Mode:'titlebar-colors', Colors:{
      BackgroundColor:'#F2F6FA', ForegroundColor:'#1E2933', ButtonBackgroundColor:'#3B82F6', ButtonForegroundColor:'#FFFFFF',
      ButtonHoverBackgroundColor:'#2563EB', ButtonHoverForegroundColor:'#FFFFFF', InactiveBackgroundColor:'#E5EAF0',
      InactiveForegroundColor:'#6B7280', ButtonInactiveBackgroundColor:'#CBD5E1', ButtonInactiveForegroundColor:'#475569',
      ButtonPressedBackgroundColor:'#1D4ED8', ButtonPressedForegroundColor:'#FFFFFF',
    }},
    {...common, Mode:'titlebar-extend', ExtendsContentIntoTitleBar:true, PreferredHeightOption:'Tall'},
    themed,
  ]
  for (const sample of modes) {
    assert.equal(await invoke('ShowAppWindow', sample),true)
    const child = [...appWindowSamples].find(([,entry]) => entry.sample.Mode === sample.Mode)?.[0]
    try {
      assert.ok(child)
      await wait(child.webContents,'.sample-titlebar-drag')
      const childRead = () => child.webContents.executeJavaScript('window.winUIOnWebAppWindowSample.GetContent()')
      assert.equal((await childRead()).Body,common.Body)
      assert.equal(await child.webContents.executeJavaScript('document.querySelector(".sample-titlebar-window").textContent.includes("Official window body")'),true)
      if (nativeMica) assert.equal(inspectWindowsBackdrop(child),2)
      child.showInactive()
      const overlayGeometry = () => child.webContents.executeJavaScript('navigator.windowControlsOverlay.getTitlebarAreaRect().height')
      const originalOverlayHeight = sample.Mode === 'titlebar-extend' ? await overlayGeometry() : 0
      let updated
      switch (sample.Mode) {
        case 'titlebar-colors':
          updated = {...sample, Colors:{...sample.Colors, ButtonBackgroundColor:'#112233'}}
          break
        case 'titlebar-extend':
          assert.equal((await childRead()).TitleBar.Caption.height,48)
          assert.equal((await childRead()).TitleBar.ContentInset,0)
          updated = {...sample, ExtendsContentIntoTitleBar:false}
          break
        default:
          assert.equal((await childRead()).TitleBar.Caption.color,'#202020')
          updated = {...sample, PreferredTheme:'Light'}
      }
      assert.equal(await invoke('UpdateAppWindows',updated),true)
      const {TitleBar} = await childRead()
      if (sample.Mode === 'titlebar-colors') assert.equal(TitleBar.Caption.color,'#112233')
      if (sample.Mode === 'titlebar-extend') {
        assert.equal(TitleBar.ContentInset,32)
        await new Promise(resolve => setTimeout(resolve,250))
        const actualHeight = await overlayGeometry()
        // CSS pixels differ from native DIPs when the host normalizes Windows text scaling.
        assert.ok(Math.abs(actualHeight * 1.5 - originalOverlayHeight) <= 3,
          'native caption height changes from Tall to Standard: ' + originalOverlayHeight + ' -> ' + actualHeight)
      }
      if (sample.Mode === 'titlebar-theme') assert.equal(TitleBar.Caption.color,'#F3F3F3')
      const closed = contents.executeJavaScript('new Promise((resolve,reject)=>{const timer=setTimeout(()=>{stop();reject(Error("No caption sample close event"))},3000);const stop=window.winUIOnWebDesktop.SubscribeAppWindowClosed(mode=>{clearTimeout(timer);stop();resolve(mode)})})')
      await contents.executeJavaScript('true')
      child.close()
      assert.equal(await closed,sample.Mode)
    } finally {
      if (child && !child.isDestroyed()) child.destroy()
    }
  }
  console.log('AppWindowTitleBar: scoped IPC, three real windows, live updates, Mica and close signals verified.')
}

async function verifyAppWindow(owner) {
  const contents=owner.webContents
  const common={Title:'AppWindow <test>',Body:'Local sample',Close:'Close',Locale:'en-US'}
  const payload=(mode,options)=>({ ...common, Mode:mode, ...options })
  const invoke=(p)=>contents.executeJavaScript('window.winUIOnWebDesktop.ShowAppWindow('+JSON.stringify(p)+')')
  const center=payload('center')
  if (await invoke(center)) throw new Error('AppWindow call accepted outside AppWindow route')
  await owner.loadURL(APP_URL + '#/appwindow')
  await contents.executeJavaScript('new Promise((resolve,reject)=>{let n=0;const i=setInterval(()=>{if(document.querySelector(".app-window-page")){clearInterval(i);resolve()}else if(++n>200){clearInterval(i);reject(Error("AppWindow page missing"))}},40)})')
  if (await invoke(payload('overlapped',{AlwaysOnTop:true,Maximizable:false,Minimizable:false,Resizable:false,Border:false,TitleBar:true}))) throw new Error('Invalid AppWindow options accepted')
  const work=screen.getDisplayMatching(owner.getBounds()).workArea
  const modes=[
    [payload('custom',{Width:500,Height:300,X:70,Y:55}), child => {const b=child.getBounds();return Math.abs(b.width-500)<=2&&Math.abs(b.height-300)<=2&&Math.abs(b.x-work.x-70)<=2&&Math.abs(b.y-work.y-55)<=2}],
    [center,child=>{const b=child.getBounds();return Math.abs(b.x-(work.x+(work.width-b.width)/2))<=2&&Math.abs(b.y-(work.y+(work.height-b.height)/2))<=2}],
    [payload('overlapped',{AlwaysOnTop:true,Maximizable:false,Minimizable:false,Resizable:false,Border:true,TitleBar:false}),child=>child.isAlwaysOnTop()&&!child.isMaximizable()&&!child.isMinimizable()&&!child.isResizable()],
    [payload('limits',{MinWidth:400,MinHeight:340,MaxWidth:550,MaxHeight:400}), child=>child.getMinimumSize().join() === '400,340'&&child.getMaximumSize().join()==='550,400'&&!child.isMaximizable()],
    [payload('modal'),child=>child.getParentWindow()===owner&&child.isModal()],
    [payload('fullscreen'),child=>{child.setFullScreen(true);return child.isFullScreen()}],
    [payload('compact',{Size:'Small'}),child=>child.isAlwaysOnTop()&&!child.isMaximizable()&&child.getBounds().width<work.width],
  ]
  for(const [p, check] of modes){
    const before=new Set(BrowserWindow.getAllWindows())
    if(!await invoke(p)) throw new Error('AppWindow rejected mode '+p.Mode)
    const child=BrowserWindow.getAllWindows().find(w=>!before.has(w))
    try{
      // Compact overlay flags can settle after the native window has been shown.
      if (child && p.Mode === 'compact') {
        const deadline = Date.now() + 2000
        while (!child.isDestroyed() && !check(child) && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 40))
        }
      }
      if (!child || child.isDestroyed() || !check(child)) {
        const actual = child && !child.isDestroyed() ? {
          bounds: child.getBounds(), topmost: child.isAlwaysOnTop(), maximizable: child.isMaximizable(), work
        } : {missing:true}
        throw new Error('Native behavior did not match '+p.Mode+': '+JSON.stringify(actual))
      }
      const count = {custom:3,center:0,overlapped:4,limits:4,modal:2,fullscreen:1,compact:0}[p.Mode]
      const info = await child.webContents.executeJavaScript('new Promise((resolve,reject)=>{let n=0; const i=setInterval(()=>{const root=document.querySelector(".appwindow-sample-root"); if(root){clearInterval(i); resolve({buttons:root.querySelectorAll("button.win-btn").length,title:root.querySelector(".appwindow-sample-title")?.textContent,bg:getComputedStyle(root).backgroundColor,isolated:typeof require === "undefined"})}else if(++n>150){clearInterval(i);reject(Error("Library sample controls did not mount"))}},25)})')
      if(child.getTitle()!==common.Title || !info.isolated || info.buttons!==count ||
        (['center','modal','fullscreen','compact'].includes(p.Mode) && !info.title)) throw new Error('AppWindow template mismatch: '+p.Mode+' '+JSON.stringify(info))
      if(nativeMica && (inspectWindowsBackdrop(child)!==2 || info.bg!=='rgba(0, 0, 0, 0)')) throw new Error('AppWindow Mica missing: '+p.Mode+' '+JSON.stringify(info))
      const update = opts => contents.executeJavaScript('window.winUIOnWebDesktop.UpdateAppWindows('+JSON.stringify({...p,...opts})+')')
      const evalChild = code => child.webContents.executeJavaScript(code)
      const waitForButton = async label => {
        for(let tries=0; tries<100; tries++) {
          if ((await evalChild('document.querySelector("[data-window-action=maximize]")?.textContent.trim()')) === label) return
          await new Promise(r=>setTimeout(r,30))
        }
        throw new Error('Maximize label did not update: '+label)
      }
      if(p.Mode==='custom') {
        if(!await update({Title:'Live title',Width:540,Height:320,X:85,Y:75})) throw new Error('Live custom settings rejected')
        const live=child.getBounds()
        if(child.getTitle()!=='Live title'|| Math.abs(live.width-540)>2 || Math.abs(live.height-320)>2 ||
          Math.abs(live.x-work.x-85)>2 || Math.abs(live.y-work.y-75)>2) throw new Error('Live title/bounds incorrect: '+JSON.stringify(live))
      }
      if(p.Mode==='overlapped') {
        if(!await update({AlwaysOnTop:false,Maximizable:true,Minimizable:true,Resizable:true,Border:true,TitleBar:true})) throw new Error('Live presenter settings rejected')
        if(child.isAlwaysOnTop() || !child.isMaximizable() || !child.isMinimizable() || !child.isResizable() ||
          sampleFrame?.get(child)!==0x00c00000) throw new Error('Live native presenter flags incorrect')
        const maximize = 'document.querySelector("[data-window-action=maximize]").click()'
        await waitForButton('Maximize')
        await evalChild(maximize)
        await waitForButton('Restore')
        if(!child.isMaximized()) throw new Error('Live button did not maximize')
        await evalChild(maximize)
        await waitForButton('Maximize')
        if(child.isMaximized()) throw new Error('Live button did not restore')
        if(!await update({AlwaysOnTop:false,Maximizable:true,Minimizable:true,Resizable:true,Border:false,TitleBar:false}) ||
          sampleFrame?.get(child)!==0) throw new Error('Live frame did not remove the title bar/border')
      }
      if(p.Mode==='limits') {
        if(!await update({MinWidth:420,MinHeight:330,MaxWidth:530,MaxHeight:390}) ||
          child.getMinimumSize().join()!=='420,330' || child.getMaximumSize().join()!=='530,390') throw new Error('Live sizing constraints incorrect')
      }
      if(p.Mode==='compact') {
        const initial=child.getBounds().width
        if(!await update({Size:'Large'}) || child.getBounds().width<=initial) throw new Error('Live compact size did not grow')
      }
      const closed = new Promise((resolve,reject)=>{ const timer=setTimeout(()=>reject(new Error('AppWindow close action timeout: '+p.Mode)),4000); child.once('closed',()=>{clearTimeout(timer);resolve()}) })
      void child.webContents.executeJavaScript('document.querySelector("[data-close]") ? document.querySelector("[data-close]").click() : window.winUIOnWebAppWindowSample.Action("close")').catch(()=>{})
      await closed
    } catch (error) { if (child && !child.isDestroyed()) console.error('AppWindow renderer:', await child.webContents.executeJavaScript('({url: location.href, bridge: typeof window.winUIOnWebAppWindowSample, text: document.body.innerText.slice(0,140), button: document.querySelector("[data-close]")?.outerHTML})')); throw error
    } finally { if(child && !child.isDestroyed())child.destroy() }
  }
  console.log('AppWindow: seven real windows, bounds, modal parent, fullscreen, topmost, host scoping, and close verified.')
}
