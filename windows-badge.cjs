const path = require('node:path')
const { BADGE_GLYPHS } = require('./badge-glyphs.cjs')

function loadWindowsBadge() {
  if (process.platform !== 'win32') return null
  const nativeRoot = path.extname(__dirname) === '.asar'
    ? path.join(process.resourcesPath, 'native-snap')
    : path.join(__dirname, 'native', 'bin')
  try {
    const library = require('koffi').load(path.join(nativeRoot, 'win32-' + process.arch, 'taskbar-badge.dll'))
    const getId = library.func('long __stdcall GetBadgeApplicationId(void *output, uint32_t capacity)')
    const update = library.func('long __stdcall SetNativeTaskbarBadge(uint32_t count, uint32_t glyph)')
    const output = Buffer.alloc(260)
    if (getId(output, 130) !== 0) return null
    const appUserModelId = output.toString('utf16le').split('\0')[0]
    if (!appUserModelId) return null
    function submit(count, glyph) {
      const result = update(count, glyph)
      if (result < 0) console.error('Windows taskbar badge failed:', '0x' + (result >>> 0).toString(16))
      return result >= 0
    }
    return {
      appUserModelId,
      SetBadgeAsCount: count => Number.isInteger(count) && count >= 0 && count <= 0xffffffff && submit(count, 0),
      SetBadgeAsGlyph: glyph => {
        const index = BADGE_GLYPHS.indexOf(glyph)
        return index >= 0 && submit(0, index)
      },
    }
  } catch (error) {
    console.warn('Windows badge API unavailable:', error.message)
    return null
  }
}
module.exports = { loadWindowsBadge }
