const { contextBridge, ipcRenderer } = require('electron')
if (process.isMainFrame && (process.platform === 'darwin' || process.platform === 'linux') &&
    location.protocol === 'gallery:' && location.host === 'app' && location.pathname === '/WinUIonWeb/') {
  const isSample = new URLSearchParams(location.search).get('systemBackdropSampleKind') === 'SystemBackdrops'
  const motionListeners = new Set()
  if (isSample || !location.search && !window.opener) {
  ipcRenderer.on('gallery:mica-position', (_event, geometry, ticket) => {
    try { for (const callback of [...motionListeners]) callback(geometry) }
    finally { if (Number.isSafeInteger(ticket)) ipcRenderer.send('gallery:mica-position-applied', ticket) }
  })
  contextBridge.exposeInMainWorld('winUIOnWebMicaWallpaper', Object.freeze({
    CompositorMotion: process.platform === 'linux',
    Read: (theme, revision) => ipcRenderer.invoke('gallery:mica-wallpaper', theme, revision),
    SupportsAcrylic: () => ipcRenderer.invoke('gallery:desktop-acrylic-supported'),
    ApplyAcrylic: (kind, theme, active) => ipcRenderer.invoke('gallery:desktop-acrylic-apply', kind, theme, active),
    SubscribeGeometry(callback) {
      motionListeners.add(callback)
      return () => motionListeners.delete(callback)
    },
    Subscribe(callback) {
      const listener = () => callback()
      ipcRenderer.on('gallery:mica-geometry', listener)
      return () => ipcRenderer.removeListener('gallery:mica-geometry', listener)
    },
  }))
  }
}
if (process.isMainFrame && process.platform === 'win32' && location.protocol === 'gallery:' &&
    location.host === 'app' && location.pathname === '/WinUIonWeb/') {
  if (!location.search && !window.opener) contextBridge.exposeInMainWorld('winUIOnWebInkPen', Object.freeze({
    Begin: (stroke, tool) => ipcRenderer.send('gallery:ink-pen-begin', stroke, tool),
    End: stroke => ipcRenderer.send('gallery:ink-pen-end', stroke),
  }))
  contextBridge.exposeInMainWorld('winUIOnWebSystemAccent', Object.freeze({
    Subscribe(callback) {
      const listener = (_event, color) => callback(color)
      ipcRenderer.on('gallery:system-accent-changed', listener)
      return () => ipcRenderer.removeListener('gallery:system-accent-changed', listener)
    }
  }))
}


if (process.isMainFrame) {
  if ((process.platform === 'win32' || process.platform === 'linux') && location.protocol === 'gallery:' &&
      location.host === 'app' && location.pathname === '/WinUIonWeb/' && !location.search && !window.opener) {
    if (process.platform === 'linux') {
      const appearance = matchMedia('(prefers-color-scheme: dark)')
      const syncAppearance = () => ipcRenderer.send('gallery:startup-system-theme', appearance.matches)
      syncAppearance()
      document.addEventListener('DOMContentLoaded', syncAppearance, { once: true })
      appearance.addEventListener('change', syncAppearance)
      const overlay = navigator.windowControlsOverlay
      const refreshStartup = () => {
        const html = document.documentElement
        if (!html) return
        html.toggleAttribute('data-gallery-startup-native-caption', overlay?.visible === true && overlay.getTitlebarAreaRect().height > 0)
      }
      if (document.documentElement) refreshStartup()
      else {
        const available = new MutationObserver(() => {
          if (document.documentElement) { available.disconnect(); refreshStartup() }
        })
        available.observe(document, { childList: true })
      }
      document.addEventListener('DOMContentLoaded', refreshStartup, { once: true })
      overlay?.addEventListener('geometrychange', refreshStartup)
    }
    if (process.platform === 'linux') {
    // Native readiness includes a visible BrowserWindow and a quiet WM
    // frame. Off-screen renderer layout is not sufficient to show the logo.
    const initSplashCenter = async () => {
      const cover = document.getElementById('gallery-startup')
      if (!cover || cover.hasAttribute('data-positioned')) return
      let requestId, lastTime = -Infinity, lastViewport
      const reportViewport = now => {
        if (!cover.isConnected || cover.hasAttribute('data-ready')) return
        if (now - lastTime >= 48) {
          lastTime = now
          const overlay = navigator.windowControlsOverlay
          const rect = overlay?.visible ? overlay.getTitlebarAreaRect() : null
          const viewport = { Width: innerWidth, Height: innerHeight, Dpr: devicePixelRatio, ScreenX: window.screenX, ScreenY: window.screenY, Caption: rect ? [rect.x, rect.y, rect.width, rect.height] : null }
          const key = JSON.stringify(viewport)
          if (lastViewport !== key) {
            lastViewport = key
            ipcRenderer.send('gallery:startup-viewport', viewport)
          }
        }
        requestId = requestAnimationFrame(reportViewport)
      }
      reportViewport(performance.now())
      const frame = await ipcRenderer.invoke('gallery:startup-center').catch(() => null)
      cancelAnimationFrame(requestId)
      if (!frame?.Shown || !cover.isConnected || cover.hasAttribute('data-ready')) return
      const receivedOffset = Number.isFinite(frame.X) && Number.isFinite(frame.Y)
      const viewport = frame.Viewport?.Dpr > 0 && frame.Viewport.Width > 0 && frame.Viewport.Height > 0 ? frame.Viewport : { Width: innerWidth, Height: innerHeight, Dpr: devicePixelRatio || 1, ScreenX: window.screenX, ScreenY: window.screenY }
      if (viewport?.Dpr > 0 && viewport.Width > 0 && viewport.Height > 0 && receivedOffset) {
        const initialDpr = viewport.Dpr
        const scale = initialDpr / (frame.Zoom || 1)
        const originKnown = frame.OriginKnown === true && Number.isFinite(viewport.ScreenX) && Number.isFinite(viewport.ScreenY)
        // Chromium reports global screen origin in display units, but CSS
        // positions inside the web contents also include browser zoom.
        const originX = originKnown ? viewport.ScreenX * scale : 0
        const originY = originKnown ? viewport.ScreenY * scale : 0
        const targetX = originX + (frame.CenterInContent ? frame.CenterInContent.X * scale : (viewport.Width / 2 + frame.X) * initialDpr)
        const targetY = originY + (frame.CenterInContent ? frame.CenterInContent.Y * scale : (viewport.Height / 2 + frame.Y) * initialDpr)
        let lastX, lastY
        const pin = () => {
          const dpr = devicePixelRatio || initialDpr
          const x = (targetX - (originKnown ? window.screenX * scale : 0)) / dpr
          const y = (targetY - (originKnown ? window.screenY * scale : 0)) / dpr
          if (x !== lastX) { lastX = x; cover.style.setProperty('--startup-anchor-x', x + 'px') }
          if (y !== lastY) { lastY = y; cover.style.setProperty('--startup-anchor-y', y + 'px') }
        }
        const follow = () => {
          if (!cover.isConnected) {
            window.removeEventListener('resize', pin)
            window.visualViewport?.removeEventListener('resize', pin)
            return
          }
          pin()
          requestAnimationFrame(follow)
        }
        window.addEventListener('resize', pin)
        window.visualViewport?.addEventListener('resize', pin)
        cover.dataset.startupAnchor = (originKnown ? 'screen' : 'client') + (viewport === frame.Viewport ? '-reported' : '-fallback')
        follow()
      } else if (receivedOffset) {
        cover.style.setProperty('--startup-center-x', frame.X + 'px')
        cover.style.setProperty('--startup-center-y', frame.Y + 'px')
      }
      cover.setAttribute('data-positioned', '')
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (cover.isConnected && !cover.hasAttribute('data-ready')) cover.dataset.logoPaintAt = String(performance.now())
      }))
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initSplashCenter, { once: true })
    else void initSplashCenter()
    } else {
    let splashOffset = { X: 0, Y: 0 }
    let splashGeneration = 0
    let splashFrame = 0
    const positionSplash = () => {
      splashFrame = 0
      const cover = document.getElementById('gallery-startup')
      if (!cover || cover.hasAttribute('data-ready')) return
      const viewport = window.visualViewport
      const visualX = viewport ? viewport.offsetLeft + (viewport.width - innerWidth) / 2 : 0
      const visualY = viewport ? viewport.offsetTop + (viewport.height - innerHeight) / 2 : 0
      cover.style.setProperty('--startup-center-x', (visualX + splashOffset.X) + 'px')
      cover.style.setProperty('--startup-center-y', (visualY + splashOffset.Y) + 'px')
    }
    const updateSplashCenter = () => {
      if (!document.getElementById('gallery-startup')) return
      if (!splashFrame) splashFrame = requestAnimationFrame(positionSplash)
      const generation = ++splashGeneration
      void ipcRenderer.invoke('gallery:startup-center', { Width: innerWidth, Height: innerHeight }).then(offset => {
        if (generation !== splashGeneration || !offset || !Number.isFinite(offset.X) || !Number.isFinite(offset.Y)) return
        splashOffset = offset
        if (!splashFrame) splashFrame = requestAnimationFrame(positionSplash)
      }).catch(() => {})
    }
    document.addEventListener('DOMContentLoaded', updateSplashCenter, { once: true })
    window.addEventListener('resize', updateSplashCenter)
    window.visualViewport?.addEventListener('resize', updateSplashCenter)
    window.visualViewport?.addEventListener('scroll', updateSplashCenter)
    navigator.windowControlsOverlay?.addEventListener('geometrychange', updateSplashCenter)
    }
    // The startup cover and the actual TitleBar use the same device-pixel
    // geometry. Electron may normalize Windows text-scale zoom after load.
    const syncStartupCaptionGeometry = () => {
      const cover = document.getElementById('gallery-startup')
      if (!cover) return
      const dpr = devicePixelRatio || 1
      cover.style.setProperty('--startup-caption-button-width', Math.round(48 * dpr) / dpr + 'px')
      cover.style.setProperty('--startup-caption-glyph-size', Math.floor(10 * dpr + .00001) / dpr + 'px')
      cover.style.setProperty('--startup-caption-glyph-offset', -1 / dpr + 'px')
    }
    document.addEventListener('DOMContentLoaded', syncStartupCaptionGeometry, { once: true })
    addEventListener('resize', syncStartupCaptionGeometry)
    let startupCaptionRevision = 0
    const applyStartupCaption = maximized => {
      const button = document.querySelector('#gallery-startup [data-caption="maximize"]')
      if (!button) return
      button.toggleAttribute('data-maximized', maximized === true)
      const label = maximized ? button.dataset.restore : button.dataset.maximize
      button.setAttribute('aria-label', label)
      button.title = label
    }
    ipcRenderer.on('gallery:startup-caption-state', (_event, maximized) => {
      ++startupCaptionRevision
      applyStartupCaption(maximized)
    })
    document.addEventListener('DOMContentLoaded', async () => {
      const revision = startupCaptionRevision
      const current = await ipcRenderer.invoke('gallery:window-control', 'is-maximized').catch(() => false)
      if (revision === startupCaptionRevision) applyStartupCaption(current)
    }, { once: true })
    document.addEventListener('click', async event => {
      const button = event.target.closest?.('#gallery-startup button[data-caption]')
      if (!button) return
      const action = button.dataset.caption === 'maximize' ? 'toggle-maximize' : button.dataset.caption
      const expected = !button.hasAttribute('data-maximized')
      const revision = ++startupCaptionRevision
      const accepted = await ipcRenderer.invoke('gallery:window-control', action).catch(() => false)
      if (!accepted || action !== 'toggle-maximize') return
      // Some Windows maximizations settle after IPC returns; the native event
      // wins, with a bounded check in case the window manager omits it.
      for (let i = 0; i < 24 && button.isConnected && revision === startupCaptionRevision; i++) {
        const value = await ipcRenderer.invoke('gallery:window-control', 'is-maximized').catch(() => undefined)
        if (revision !== startupCaptionRevision) break
        if (value === expected) { applyStartupCaption(value); break }
        await new Promise(resolve => setTimeout(resolve, 25))
      }
    })
  }
  if (location.protocol === 'gallery:' && location.host === 'app' && location.pathname === '/WinUIonWeb/' &&
      ['SystemBackdrops', 'CreateMultipleWindows'].includes(new URLSearchParams(location.search).get('systemBackdropSampleKind'))) {
    contextBridge.exposeInMainWorld('winUIOnWebGalleryCaption', Object.freeze({
      Platform: process.platform,
      SetTitleBarTheme: dark => ipcRenderer.invoke('gallery:caption-theme', dark),
    }))
  }
  if (!process.argv.includes('--gallery-sample-caption') && !window.opener && location.protocol === 'gallery:' &&
      location.host === 'app' && location.pathname === '/WinUIonWeb/' && !location.search) {
    contextBridge.exposeInMainWorld('galleryDesktopStartup', Object.freeze({
      Ready: () => ipcRenderer.send('gallery:startup-ready'),
      ...(process.platform === 'linux' ? { MaterialsReady: () => ipcRenderer.send('gallery:startup-materials-ready') } : {}),
    }))
  }
  if (process.platform === 'win32') {
    const nativeSnap = process.argv.includes('--gallery-native-snap')
    const listen = (channel, callback) => {
      const listener = (_event, value) => callback(value)
      ipcRenderer.on(channel, listener)
      return () => { ipcRenderer.removeListener(channel, listener) }
    }
    let captionEnabled = false
    let lastRect = ''
    let observedButton
    let frame = 0
    const observer = nativeSnap ? new ResizeObserver(scheduleRect) : null
    function scheduleRect() {
      if (!captionEnabled || frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        if (!captionEnabled) return
        const button = document.querySelector('[data-titlebar-caption-button="maximize"]')
        if (button !== observedButton) {
          if (observedButton) observer?.unobserve(observedButton)
          observedButton = button
          if (button) observer?.observe(button)
        }
        const rect = button?.getBoundingClientRect()
        const values = rect && rect.width > 0 && rect.height > 0
          ? [Math.max(0,innerWidth-rect.right),Math.max(0,rect.top),rect.width,rect.height]
              .map(value => Math.round(value * devicePixelRatio))
          : [0,0,0,0]
        const key = values.join(',')
        if (key !== lastRect) {
          lastRect = key
          ipcRenderer.send('gallery:snap-caption-rect', values)
        }
      })
    }
    if (nativeSnap) addEventListener('resize', scheduleRect)
    const action = (operation) => ipcRenderer.invoke('gallery:window-control', operation)
    contextBridge.exposeInMainWorld('electronAPI', Object.freeze({
      windowControls: Object.freeze({
        Minimize: async () => { await action('minimize') },
        ToggleMaximize: async () => { await action('toggle-maximize') },
        Close: async () => { await action('close') },
        IsMaximized: () => action('is-maximized'),
        ShowSystemMenu: icon => ipcRenderer.invoke('gallery:window-system-menu', icon),
        ...(nativeSnap ? {
          SetCaptionButtonHitTestMode: async mode => {
            const accepted = await ipcRenderer.invoke('gallery:snap-caption-mode', mode)
            captionEnabled = accepted && mode === 'NativeSnap'
            lastRect = ''
            if (captionEnabled) scheduleRect()
            return accepted === true
          },
          SubscribeCaptionButtonAction: callback => listen('gallery:snap-caption-action', callback),
          SubscribeCaptionButtonState: callback => listen('gallery:snap-caption-state', callback),
        } : {}),
        SubscribeStateChanged: (callback) => {
          const listener = () => callback()
          ipcRenderer.on('gallery:caption-state-changed', listener)
          return () => { ipcRenderer.removeListener('gallery:caption-state-changed', listener) }
        },
      }),
    }))
  }
  if (process.platform === 'win32' && location.protocol === 'gallery:' && location.host === 'app' &&
      location.pathname === '/WinUIonWeb/') {
    const isSample = new URLSearchParams(location.search).get('systemBackdropSampleKind') === 'SystemBackdrops'
    const isGallery = !process.argv.includes('--gallery-sample-caption') && !window.opener && !location.search
    if (isSample || isGallery) {
      const scope = isSample ? 'window' : 'application'
      contextBridge.exposeInMainWorld('winUIOnWebBackdrop', Object.freeze({
        IsSupported: () => ipcRenderer.invoke('gallery:backdrop-capabilities', scope),
        SupportsThin: () => ipcRenderer.invoke('gallery:thin-backdrop-capabilities', scope),
        ...(isGallery ? {
          SupportsRegion: mode => ipcRenderer.invoke('gallery:backdrop-region-capabilities', mode),
          ApplyRegion: (kind, shape, profile) => ipcRenderer.invoke('gallery:set-backdrop-region', kind, shape, profile),
          ClearRegion: () => ipcRenderer.invoke('gallery:clear-backdrop-region'),
        } : {}),
        Apply: (id, material, theme, active) => ipcRenderer.invoke('gallery:set-backdrop', scope, id, material, theme, active),
      }))
    }
  }
  if (!process.argv.includes('--gallery-sample-caption') && !window.opener && location.protocol === 'gallery:' && location.host === 'app' && location.pathname === '/WinUIonWeb/' && !location.search) contextBridge.exposeInMainWorld('winUIOnWebDesktop', Object.freeze({
    Platform: process.platform,
    ...(['win32','darwin','linux'].includes(process.platform) ? { GetAppWindowModes: () => ipcRenderer.invoke('gallery:app-window-capabilities'), ShowAppWindow: options => ipcRenderer.invoke('gallery:app-window', options), UpdateAppWindows: options => ipcRenderer.invoke('gallery:update-app-windows', options),
      SubscribeAppWindowClosed: callback => {
        const listener = (_event, mode) => callback(mode)
        ipcRenderer.on('gallery:app-window-closed', listener)
        return () => ipcRenderer.removeListener('gallery:app-window-closed', listener)
      },
    } : {}),
    GetCapabilities: () => ipcRenderer.invoke('gallery:capabilities'),
    SupportsClipboardMonitor: () => ipcRenderer.invoke('gallery:clipboard-monitor-capability'),
    SetClipboardMonitorEnabled: enabled => ipcRenderer.invoke('gallery:clipboard-monitor-enable',enabled),
    SubscribeClipboardMonitor: callback => {
      const listener = () => callback()
      ipcRenderer.on('gallery:clipboard-changed',listener)
      return () => ipcRenderer.removeListener('gallery:clipboard-changed',listener)
    },
    SupportsClipboardOptions: () => ipcRenderer.invoke('gallery:clipboard-options-capability'),
    CopyClipboardTextWithOptions: (text, history, roaming) => ipcRenderer.invoke('gallery:clipboard-copy-options',text,history,roaming),
    SupportsClipboardFiles: () => ipcRenderer.invoke('gallery:clipboard-file-capability'),
    CopySelectedFiles: () => ipcRenderer.invoke('gallery:clipboard-copy-selected-files'),
    ReadClipboardFileNames: () => ipcRenderer.invoke('gallery:clipboard-read-file-names'),
    SetTitleBarTheme: dark => ipcRenderer.invoke('gallery:caption-theme', dark),
    ShowNotification: options => ipcRenderer.invoke('gallery:notification', options),
    TakeNotificationSurvey: () => ipcRenderer.invoke('gallery:notification-survey-take'),
    SubscribeNotificationSurvey(callback) {
      const listener = () => callback()
      ipcRenderer.on('gallery:notification-survey-ready', listener)
      return () => ipcRenderer.removeListener('gallery:notification-survey-ready', listener)
    },
    TakeNotificationAction: () => ipcRenderer.invoke('gallery:notification-action-take'),
    SubscribeNotificationAction(callback) {
      const listener = () => callback()
      ipcRenderer.on('gallery:notification-action-ready',listener)
      return () => ipcRenderer.removeListener('gallery:notification-action-ready',listener)
    },
    SetBadge: count => ipcRenderer.invoke('gallery:set-badge', count),
    ClearBadge: () => ipcRenderer.invoke('gallery:clear-badge'),
    SetBadgeGlyph: glyph => ipcRenderer.invoke('gallery:set-badge-glyph', glyph),
    SetJumpList: items => ipcRenderer.invoke('gallery:jump-list', items),
  }))
}
