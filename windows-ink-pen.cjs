const path = require('node:path')
const fs = require('node:fs')
const brush = new Map([['BallpointPen', 0], ['FountainPen', 0], ['Pencil', 1], ['Highlighter', 2], ['Eraser', 3]])
const validStroke = stroke => Number.isInteger(stroke) && stroke > 0 && stroke <= 0xffffffff

function loadWindowsInkPen() {
  if (process.platform !== 'win32' || Number(require('node:os').release().split('.')[2]) < 22000) return null
  const root = path.extname(__dirname) === '.asar'
    ? path.join(process.resourcesPath, 'native-snap')
    : path.join(__dirname, 'native', 'bin')
  const file = path.join(root, 'win32-' + process.arch, 'ink-pen-haptics.dll')
  if (!fs.existsSync(file)) return null
  try {
    const library = require('koffi').load(file)
    const watch = library.func('bool __stdcall WatchInkPen(void *hwnd)')
    const unwatch = library.func('void __stdcall UnwatchInkPen(void *hwnd)')
    const begin = library.func('bool __stdcall BeginInkPen(void *hwnd, uint32_t stroke, uint32_t tool)')
    const end = library.func('void __stdcall EndInkPen(void *hwnd, uint32_t stroke)')
    const handles = new WeakMap()
    return {
      watch(window) {
        const bytes = window.getNativeWindowHandle()
        const handle = bytes.length === 8 ? bytes.readBigUInt64LE() : BigInt(bytes.readUInt32LE())
        if (!watch(handle)) return false
        handles.set(window, handle)
        window.on('blur', () => end(handle, 0))
        window.on('minimize', () => end(handle, 0))
        window.webContents.on('did-start-navigation', (_event, _url, _inPlace, mainFrame) => {
          if (mainFrame) end(handle, 0)
        })
        window.webContents.on('render-process-gone', () => end(handle, 0))
        window.once('closed', () => { unwatch(handle); handles.delete(window) })
        return true
      },
      isWatching: window => handles.has(window),
      begin(window, stroke, tool) {
        const handle = handles.get(window)
        const code = brush.get(tool)
        return handle !== undefined && validStroke(stroke) && code !== undefined && begin(handle, stroke, code)
      },
      end(window, stroke) {
        const handle = handles.get(window)
        if (handle !== undefined && validStroke(stroke)) end(handle, stroke)
      },
    }
  } catch (error) {
    console.warn('Windows ink pen haptics are unavailable:', error.message)
    return null
  }
}

module.exports = { loadWindowsInkPen }
