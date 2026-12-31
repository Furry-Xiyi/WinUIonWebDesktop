const {test}=require('node:test');const assert=require('node:assert/strict');const {EventEmitter}=require('node:events')
const {createWindowsClipboardMonitor,WM_CLIPBOARDUPDATE}=require('../windows-clipboard-monitor.cjs')
test('clipboard notification opt-in, cleanup and no background payload reads',()=>{
 let added=0,removed=0,events=0,hook,url='gallery://app/WinUIonWeb/#/clipboard'
 const w=new EventEmitter();w.isDestroyed=()=>false;w.webContents=new EventEmitter();w.webContents.getURL=()=>url
 w.getNativeWindowHandle=()=>Buffer.from([1,0,0,0,0,0,0,0])
 w.hookWindowMessage=(id,fn)=>{assert.equal(id,WM_CLIPBOARDUPDATE);hook=fn}
 w.unhookWindowMessage=id=>{assert.equal(id,WM_CLIPBOARDUPDATE);hook=undefined}
 const host=createWindowsClipboardMonitor({platform:'win32',notify:()=>events++,load:()=>({func:s=>s.includes('AddClipboard')?()=>{added++;return true}:()=>{removed++;return true}})})
 assert.equal(host.start(w),true);assert.equal(host.start(w),true);assert.equal(added,1)
 hook();assert.equal(events,1)
 url='gallery://app/WinUIonWeb/#/home';w.webContents.emit('did-navigate-in-page',{},url,true)
 assert.equal(removed,1);assert.equal(hook,undefined)
 assert.equal(createWindowsClipboardMonitor({platform:'linux'}),null)
})
