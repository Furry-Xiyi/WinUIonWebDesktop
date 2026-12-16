const test = require('node:test')
const assert = require('node:assert/strict')
const { APP_URL, samplePopup, sampleDocument } = require('../contract.cjs')
const id = '118551b5-6fed-4a73-8e23-2ac4289b36a1'
const tab = APP_URL + '?winui-tabview-window=' + id + '&tabview-app-scope=%2FWinUIonWeb%2F&tabview-locale=zh-CN&tabview-theme=Dark'
const sample = APP_URL + '?systemBackdropSample=' + id + '&systemBackdropSampleKind=TitleBarEndToEnd&systemBackdropSampleBackdrops=&systemBackdropSampleLocale=en-US'
test('only supported same-app sample documents and launch sources are accepted', () => {
  assert.equal(sampleDocument(sample), 'backdrop')
  assert.equal(sampleDocument(tab), 'tab')
  assert.equal(samplePopup(APP_URL + '#/titlebar', 'about:blank', 'popup=yes,width=640,height=480'), 'backdrop')
  assert.equal(samplePopup(APP_URL + '#/tabview', tab, 'popup,width=1000,height=700'), 'tab')
  assert.equal(samplePopup(tab, tab, 'popup'), 'tab')
  assert.equal(samplePopup(APP_URL + '#/button', 'about:blank', 'popup=yes'), null)
  assert.equal(samplePopup(APP_URL + '#/titlebar', 'about:blank', ''), null)
  assert.equal(samplePopup(APP_URL + '#/titlebar', tab, 'popup'), null)
  for (const url of [tab.replace('gallery://app','https://outside.example'), tab + '&untrusted=1', tab + '&tabview-theme=Dark', tab + '#/tabview',
    sample.replace('TitleBarEndToEnd','Unknown'), sample.replace(id,'no-id'), tab.replace('%2FWinUIonWeb%2F','%2F')]) {
    assert.equal(sampleDocument(url), null, url)
  }
})

test('system backdrop and multiple-window samples alone share regular Gallery chrome', () => {
  const { standardSampleCaption } = require('../contract.cjs');
  for (const route of ['systembackdrops', 'createmultiplewindows'])
    assert.equal(standardSampleCaption('gallery://app/WinUIonWeb/#/'+route,'backdrop'),true);
  for (const route of ['titlebar','appwindow','tabview','home'])
    assert.equal(standardSampleCaption('gallery://app/WinUIonWeb/#/'+route,'backdrop'),false);
  assert.equal(standardSampleCaption('https://example.com/#/systembackdrops','backdrop'),false);
  assert.equal(standardSampleCaption('gallery://app/WinUIonWeb/#/systembackdrops','tab'),false);
});
