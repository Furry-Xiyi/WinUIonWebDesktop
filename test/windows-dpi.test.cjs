const test = require('node:test')
const assert = require('node:assert/strict')
const { zoomForDisplay } = require('../windows-dpi.cjs')

test('removes only the additional Windows text scaling from Electron geometry', () => {
  for (const dpi of [96, 120, 144, 168, 192]) {
    for (const text of [1, 1.1, 1.25, 1.5, 2.25]) {
      const native = dpi / 96
      const electron = native * text
      assert.ok(Math.abs(zoomForDisplay(dpi, electron) * electron - native) < 1e-9)
    }
  }
})

test('unknown or incompatible scale does not invent a correction', () => {
  assert.equal(zoomForDisplay(0, 1.25), null)
  assert.equal(zoomForDisplay(120, NaN), null)
  assert.equal(zoomForDisplay(144, 1.25), null)
  assert.equal(zoomForDisplay(96, 4), null)
})
