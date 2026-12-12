const path = require('node:path')
const fs = require('node:fs')

function loadWindowsSnap() {
  if (process.platform !== 'win32') return null
  const materialBuild = Number(require('node:os').release().split('.')[2])
  if (materialBuild < 22000) return null
  const nativeRoot = path.extname(__dirname) === '.asar'
    ? path.join(process.resourcesPath, 'native-snap')
    : path.join(__dirname, 'native', 'bin')
  const nativeFile = path.join(nativeRoot, 'win32-' + process.arch, 'snap-caption.dll')
  if (!fs.existsSync(nativeFile)) return null
  try {
    const library = require('koffi').load(nativeFile)
    const set = library.func('bool __stdcall SetSnapRect(void *hwnd, int right, int top, int width, int height)')
    return (window, values = [0,0,0,0]) => {
      if (window.isDestroyed()) return false
      const raw = window.getNativeWindowHandle()
      return set(raw.length === 8 ? raw.readBigUInt64LE() : BigInt(raw.readUInt32LE()), ...values)
    }
  } catch (error) {
    console.error('Could not start native Windows Snap; retaining web caption clicks:', error.message)
    return null
  }
}

module.exports = { loadWindowsSnap }
