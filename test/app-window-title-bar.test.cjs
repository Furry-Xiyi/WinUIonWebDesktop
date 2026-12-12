const test = require('node:test')
const assert = require('node:assert/strict')
const {parseSample, isTitleBarSample, getTitleBarPresentation} = require('../app-window.cjs')
const common = {Title:'Sample', Body:'AppWindowTitleBar sample', Close:'Close', Locale:'en-US'}
const Colors = {
  BackgroundColor:'#F2F6FA', ForegroundColor:'#1E2933', ButtonBackgroundColor:'#3B82F6',
  ButtonForegroundColor:'#FFFFFF', ButtonHoverBackgroundColor:'#2563EB', ButtonHoverForegroundColor:'#FFFFFF',
  InactiveBackgroundColor:'#E5EAF0', InactiveForegroundColor:'#6B7280', ButtonInactiveBackgroundColor:'#CBD5E1',
  ButtonInactiveForegroundColor:'#475569', ButtonPressedBackgroundColor:'#1D4ED8', ButtonPressedForegroundColor:'#FFFFFF',
}
test('AppWindowTitleBar validates and adopts only known values', () => {
  const base = {...common, Mode:'titlebar-colors'}
  assert.equal(parseSample({...base, Colors:{}}),null)
  assert.equal(parseSample({...base, Colors:{...Colors, BackgroundColor:'red'}}),null)
  assert.equal(parseSample({...common, Mode:'titlebar-theme', PreferredTheme:'Default'}),null)
  assert.equal(parseSample({...common, Mode:'titlebar-extend', ExtendsContentIntoTitleBar:'true', PreferredHeightOption:'Tall'}),null)
  assert.equal(isTitleBarSample(parseSample({...base, Colors:{...Colors, Extra:'anything'}})),true)
  assert.deepEqual(parseSample({...base, Colors:{...Colors, Extra:'anything'}}).Colors,Colors)
  assert.equal(isTitleBarSample(parseSample({...common, Mode:'center'})),false)
})
test('AppWindowTitleBar captions and title surface update independently', () => {
  const sample = parseSample({...common, Mode:'titlebar-colors', Colors})
  const active = getTitleBarPresentation(sample,true,false)
  const inactive = getTitleBarPresentation(sample,false,false)
  assert.deepEqual(active.Caption,{height:32, color:'#3B82F6',symbolColor:'#FFFFFF'})
  assert.equal(active.BarBackground,'#F2F6FA')
  assert.equal(inactive.BarBackground,'#E5EAF0')
  assert.equal(inactive.BarForeground,'#6B7280')
})
test('AppWindowTitleBar applies Tall only when extended and never hides all native caption controls', () => {
  const sample = parseSample({...common, Mode:'titlebar-extend', ExtendsContentIntoTitleBar:true, PreferredHeightOption:'Tall'})
  assert.equal(getTitleBarPresentation(sample,true,false).Caption.height,48)
  assert.equal(getTitleBarPresentation(sample,true,false).ContentInset,0)
  const unextended = getTitleBarPresentation({...sample,ExtendsContentIntoTitleBar:false},true,false)
  assert.equal(unextended.Caption.height,32)
  assert.equal(unextended.ContentInset,32)
  assert.equal(getTitleBarPresentation({...sample,PreferredHeightOption:'Collapsed'},true,false).Caption.height,32)
})
test('AppWindowTitleBar theme honors forced light, dark and follows system mode', () => {
  const colors = (PreferredTheme, dark) => getTitleBarPresentation(parseSample({...common,Mode:'titlebar-theme',PreferredTheme}),true,dark).Caption
  assert.equal(colors('Dark',false).color,'#202020')
  assert.equal(colors('Light',true).symbolColor,'#1A1A1A')
  assert.equal(colors('UseDefaultAppMode',true).color,'#202020')
})
