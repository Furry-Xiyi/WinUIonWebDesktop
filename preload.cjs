const { contextBridge, ipcRenderer } = require('electron')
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
  if (process.platform === 'win32' && location.protocol === 'gallery:' &&
      location.host === 'app' && location.pathname === '/WinUIonWeb/' && !location.search && !window.opener) {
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
  if (!process.argv.includes('--gallery-sample-caption') && !window.opener && location.protocol === 'gallery:' &&
      location.host === 'app' && location.pathname === '/WinUIonWeb/' && !location.search) {
    contextBridge.exposeInMainWorld('galleryDesktopStartup', Object.freeze({
      Ready: () => ipcRenderer.send('gallery:startup-ready'),
    }))
  }
  if (process.platform === 'win32') {
    const nativeSnap = process.argv.includes('--gallery-native-snap')
    const listen = (channel, callback) => {
      const listener = (_event, value) => callback(value)
      ipcRenderer.on(channel, listener)
      return () => { ipcRenderer.removeListener(channel, listener) }
    }
    const titleBarIconSelector = '.win-titlebar .win-titlebar-icon'
    function wireSystemMenuIcons() {
      for (const icon of document.querySelectorAll(titleBarIconSelector)) {
        if (icon.hasAttribute('data-native-system-menu')) continue
        icon.setAttribute('data-native-system-menu', '')
        icon.setAttribute('aria-haspopup', 'menu')
        icon.style.setProperty('-webkit-app-region', 'no-drag')
        const open = event => {
          if (!event.isTrusted) return
          event.preventDefault()
          event.stopPropagation()
          const { left, bottom } = icon.getBoundingClientRect()
          ipcRenderer.send('gallery:window-system-menu', { x: left, y: bottom })
        }
        icon.addEventListener('click', open)
        icon.addEventListener('contextmenu', open)
      }
    }
    document.addEventListener('DOMContentLoaded', () => {
      wireSystemMenuIcons()
      new MutationObserver(wireSystemMenuIcons).observe(document.body, { childList: true, subtree: true })
    }, { once: true })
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
        ...(nativeSnap ? {
          SetCaptionButtonHitTestMode: async mode => {
            const accepted = await ipcRenderer.invoke('gallery:snap-caption-mode', mode)
            captionEnabled = accepted && mode === 'NativeSnap'
            lastRect = ''
            if (captionEnabled) scheduleRect()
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
    ...(process.platform === 'win32' ? { ShowAppWindow: options => ipcRenderer.invoke('gallery:app-window', options), UpdateAppWindows: options => ipcRenderer.invoke('gallery:update-app-windows', options),
      SubscribeAppWindowClosed: callback => {
        const listener = (_event, mode) => callback(mode)
        ipcRenderer.on('gallery:app-window-closed', listener)
        return () => ipcRenderer.removeListener('gallery:app-window-closed', listener)
      },
    } : {}),
    GetCapabilities: () => ipcRenderer.invoke('gallery:capabilities'),
    SetTitleBarTheme: dark => ipcRenderer.invoke('gallery:caption-theme', dark),
    ShowNotification: options => ipcRenderer.invoke('gallery:notification', options),
    TakeNotificationSurvey: () => ipcRenderer.invoke('gallery:notification-survey-take'),
    SubscribeNotificationSurvey(callback) {
      const listener = () => callback()
      ipcRenderer.on('gallery:notification-survey-ready', listener)
      return () => ipcRenderer.removeListener('gallery:notification-survey-ready', listener)
    },
    SetBadge: count => ipcRenderer.invoke('gallery:set-badge', count),
    ClearBadge: () => ipcRenderer.invoke('gallery:clear-badge'),
    SetBadgeGlyph: glyph => ipcRenderer.invoke('gallery:set-badge-glyph', glyph),
    SetJumpList: items => ipcRenderer.invoke('gallery:jump-list', items),
  }))
}
