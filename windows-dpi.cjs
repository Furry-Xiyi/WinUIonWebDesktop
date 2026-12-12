/* Windows accessibility text sizing is included in Chromium's screen DPR.
 * Match WinUI geometry to the real per-window monitor DPI in the desktop host.
 * Do not force Chromium's process-wide device scale or alter Windows settings. */
function zoomForDisplay(nativeDpi, electronScale) {
  if (!(nativeDpi > 0) || !Number.isFinite(electronScale) || electronScale <= 0) return null
  const ratio = nativeDpi / 96 / electronScale
  if (Math.abs(ratio - 1) < 0.001) return 1
  // Ignore stale bounds/monitor data that cannot represent a valid Windows text multiplier.
  return ratio >= 1 / 2.25 - 0.001 && ratio < 1 ? ratio : null
}

function loadWindowsDpi() {
  if (process.platform !== 'win32') return null
  try {
    const library = require('koffi').load('user32.dll')
    const getDpi = library.func('unsigned int __stdcall GetDpiForWindow(void *hwnd)')
    return window => {
      const handle = window.getNativeWindowHandle()
      return getDpi(handle.length === 8 ? handle.readBigUInt64LE() : BigInt(handle.readUInt32LE()))
    }
  } catch {
    return null
  }
}

function syncWindowsScale(window, screen, readDpi) {
  if (!readDpi) return
  const contents = window.webContents
  const apply = () => {
    if (window.isDestroyed() || contents.isDestroyed()) return
    const zoom = zoomForDisplay(readDpi(window), screen.getDisplayMatching(window.getBounds()).scaleFactor)
    if (zoom !== null && Math.abs(contents.getZoomFactor() - zoom) > 0.0001) contents.setZoomFactor(zoom)
  }
  let timer
  const refresh = () => {
    clearTimeout(timer)
    timer = setTimeout(apply, 120)
  }
  apply()
  contents.on('did-finish-load', apply) // Chromium can reset page zoom after navigation.
  window.on('move', refresh)
  window.on('resize', refresh)
  screen.on('display-metrics-changed', refresh)
  window.once('closed', () => {
    clearTimeout(timer)
    screen.removeListener('display-metrics-changed', refresh)
  })
}

module.exports = { zoomForDisplay, loadWindowsDpi, syncWindowsScale }
