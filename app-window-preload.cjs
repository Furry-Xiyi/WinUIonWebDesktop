const { contextBridge, ipcRenderer } = require('electron')
if (process.isMainFrame && location.protocol === 'gallery:' && location.host === 'app' &&
    location.pathname === '/WinUIonWeb/' && location.search === '?appWindowSample=1') {
  contextBridge.exposeInMainWorld('winUIOnWebAppWindowSample', Object.freeze({
    GetContent: () => ipcRenderer.invoke('gallery:read-app-window'),
    SubscribeState(callback) {
      const listener = (_event, state) => callback(state)
      ipcRenderer.on('gallery:app-window-state', listener)
      return () => ipcRenderer.removeListener('gallery:app-window-state', listener)
    },
    Action: action => ipcRenderer.send('gallery:app-window-action', action),
  }))
}
