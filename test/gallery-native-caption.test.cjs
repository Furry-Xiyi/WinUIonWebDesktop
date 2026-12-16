'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const path = require('node:path')
const { standardSampleCaption } = require('../contract.cjs')
const main = fs.readFileSync(path.join(__dirname, '..', 'main.cjs'), 'utf8')
function captionNativeOptions(platform, dark) {
  const begin = main.indexOf('const captionHeight =')
  const firstFn = main.indexOf('const startupBackground =', begin)
  const lastFn = main.indexOf('const INDEX_CSP', firstFn)
  const beginChild = main.indexOf('function allowSampleWindow(')
  const endChild = main.indexOf('function watchSampleWindow(', beginChild)
  const world = {
    captionHeight: 46, nativeTheme: { shouldUseDarkColors: dark }, nativeMica: platform === 'win32', standardSampleCaption,
    usesWebCaption: platform === 'win32', supportsColoredOverlay: platform === 'linux',
    desktopAcrylicHost: { transparentWindows:()=>false },
    iconPath:'app.png', smoke:false, path, __dirname:path.join(__dirname,'..'), setNativeSnapRect: false,
  }
  return vm.runInNewContext(main.slice(firstFn,lastFn)+main.slice(beginChild,endChild)+ ';({galleryCaptionWindowOptions,allowSampleWindow})',world)
}
test('Linux standard popup uses the same native overlay as main window without changing custom demonstrations', () => {
  for(const dark of [false,true]){
    const f=captionNativeOptions('linux',dark)
    const main=f.galleryCaptionWindowOptions()
    for(const route of ['systembackdrops','createmultiplewindows']){
      const child=f.allowSampleWindow('backdrop','gallery://app/WinUIonWeb/#/'+route).overrideBrowserWindowOptions
      assert.equal(child.titleBarStyle,main.titleBarStyle)
      assert.deepEqual(child.titleBarOverlay,main.titleBarOverlay)
      assert.equal(child.titleBarOverlay.height,46)
      assert.equal(child.titleBarOverlay.symbolColor,dark?'#FFFFFF':'#000000')
    }
    const demo=f.allowSampleWindow('backdrop','gallery://app/WinUIonWeb/#/titlebar').overrideBrowserWindowOptions
    assert.equal(demo.titleBarStyle,'default')
    assert.equal(demo.titleBarOverlay,false)
  }
})
test('Windows samples preserve the native-snap/custom caption ownership policy', () => {
  const f=captionNativeOptions('win32',true)
  const child=f.allowSampleWindow('backdrop','gallery://app/WinUIonWeb/#/systembackdrops').overrideBrowserWindowOptions
  assert.equal(child.titleBarStyle,f.galleryCaptionWindowOptions().titleBarStyle)
  assert.equal(child.titleBarOverlay,undefined)
  assert.equal(child.webPreferences.additionalArguments.includes('--gallery-sample-caption'),true)
})
