const path = require('node:path')
const fs = require('node:fs')

const names = [
  'AccentColor', 'AccentColorLight1', 'AccentColorLight2', 'AccentColorLight3',
  'AccentColorDark1', 'AccentColorDark2', 'AccentColorDark3',
]

function loadWindowsAccent() {
  if (process.platform !== 'win32') return null
  const root = path.extname(__dirname) === '.asar'
    ? path.join(process.resourcesPath, 'native-snap')
    : path.join(__dirname, 'native', 'bin')
  const file = path.join(root, 'win32-' + process.arch, 'system-accent.dll')
  if (!fs.existsSync(file)) return null
  try {
    const library = require('koffi').load(file)
    const read = library.func('bool __stdcall ReadSystemAccentPalette(uint32_t *values)')
    const values = new Uint32Array(names.length)
    return () => {
      if (!read(values)) return null
      const palette = Object.fromEntries(names.map((name, i) => [name, '#' + values[i].toString(16).padStart(6, '0')]))
      return {
        ...palette,
        LightThemeAccentColor: palette.AccentColorDark1,
        DarkThemeAccentColor: palette.AccentColorLight2,
      }
    }
  } catch (error) {
    console.warn('Windows system accent is unavailable:', error.message)
    return null
  }
}

module.exports = { loadWindowsAccent }
