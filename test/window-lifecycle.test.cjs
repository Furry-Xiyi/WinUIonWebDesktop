const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { installWindowLifecycle, closeUnpresentedPopupWithOwner } = require('../window-lifecycle.cjs')
class Window extends EventEmitter {
  visible = false; minimized = false; destroyed = false
  isVisible() { return this.visible }
  isMinimized() { return this.minimized }
  isDestroyed() { return this.destroyed }
  show() { this.visible = true; this.emit('show') }
  destroy() { this.destroyed = true; this.emit('closed') }
}
test('Windows shutdown is latched once and no activation may reopen a window', () => {
  const app = new EventEmitter(); let count=0
  app.quit = () => { count++; app.emit('before-quit') }
  const life=installWindowLifecycle(app,'win32')
  assert.equal(life.quitting,false); app.emit('window-all-closed'); app.emit('window-all-closed')
  assert.equal(count,1); assert.equal(life.quitting,true)
})
test('macOS remains alive after its last window, except explicit quit', () => {
  const app=new EventEmitter(); app.quit=()=>assert.fail('unexpected macOS quit')
  const life=installWindowLifecycle(app,'darwin'); app.emit('window-all-closed'); assert.equal(life.quitting,false)
  app.emit('before-quit'); assert.equal(life.quitting,true)
})
test('unpresented popup is destroyed when its owner closes, releasing the hidden window', () => {
  const owner=new Window(), child=new Window(); closeUnpresentedPopupWithOwner(owner,child); owner.destroy()
  assert(child.destroyed); assert.equal(child.listenerCount('show'),0)
})
test('presented or minimized independent sample is preserved', () => {
  for(const state of ['show','minimized']) {
    const owner=new Window(), child=new Window(); closeUnpresentedPopupWithOwner(owner,child)
    if(state==='show'){child.show();child.visible=false}else child.minimized=true
    owner.destroy(); assert.equal(child.destroyed,false)
  }
})
test('child close detaches owner listener; closed opener immediately removes unpresented child', () => {
  const owner=new Window(), child=new Window(); closeUnpresentedPopupWithOwner(owner,child);child.destroy();assert.equal(owner.listenerCount('closed'),0)
  owner.destroy();const next=new Window();closeUnpresentedPopupWithOwner(owner,next);assert(next.destroyed)
})
