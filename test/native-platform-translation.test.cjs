const { test }=require('node:test')
const assert=require('node:assert/strict')
const path=require('node:path')
const {taskMenuKind,setNativeTaskMenu,isNativeFileClipboardSupported,copySelectedFileReferences,readFileReferenceNames}=require('../native-platform-translation.cjs')
test('macOS Dock task menu dispatches only validated app-relative tasks; Windows maps to native task arguments',async()=>{
  let template,route,winTasks
  const app={isPackaged:true,setUserTasks:v=>(winTasks=v,true),dock:{setMenu:v=>template=v}}
  const Menu={buildFromTemplate:v=>v}
  const input=[{Title:'Home',Description:'Open Gallery',Route:'#/home'}]
  assert.equal(taskMenuKind('darwin',app),'MacDockMenu')
  assert.equal(taskMenuKind('linux',app),undefined)
  assert.equal(setNativeTaskMenu({platform:'darwin',app,Menu,present:v=>{route=v}},input),true)
  template[0].click();assert.equal(route,'#/home')
  assert.equal(setNativeTaskMenu({platform:'darwin',app,Menu,present:()=>{}},[{Title:'bad',Route:'https://evil.invalid'}]),false)
  assert.equal(setNativeTaskMenu({platform:'darwin',app,Menu,present:()=>{}},[]),true);assert.deepEqual(template,[])
  assert.equal(setNativeTaskMenu({platform:'win32',app,Menu,executable:'gallery.exe'},input),true)
  assert.equal(winTasks[0].arguments,'--gallery-route=#/home')
})
test('native file clipboard uses only chooser-approved paths and exposes names, not full paths',async()=>{
  let written=[],readCalls=0
  const files=[path.resolve('first file.txt'),path.resolve('\u4e2d\u6587 # second.png')]
  class ClipboardItem{constructor(value){this.value=value;this.types=Object.keys(value)}async getType(t){return new Blob([this.value[t]])}}
  const clipboard={write:async v=>{written=v},read:async()=>{readCalls++;return written},has:async t=>written.some(x=>x.types.includes(t))}
  const dialog={showOpenDialog:async()=>({canceled:false,filePaths:files})}
  const host={clipboard,ClipboardItem,dialog}
  assert.equal(isNativeFileClipboardSupported(host),true)
  assert.deepEqual(await readFileReferenceNames(host),[]);assert.equal(readCalls,0)
  assert.deepEqual(await copySelectedFileReferences(host,{}),['first file.txt','\u4e2d\u6587 # second.png'])
  assert.match(written[0].value['text/uri-list'],/^file:\/\//);assert.ok(written[0].value['text/uri-list'].includes('%23'));assert.ok(written[0].value['text/uri-list'].includes('%E4%B8%AD%E6%96%87'))
  assert.deepEqual(await readFileReferenceNames(host),['first file.txt','\u4e2d\u6587 # second.png'])
  assert.equal(await copySelectedFileReferences(host,{},()=>false),null)
  assert.equal(await copySelectedFileReferences({...host,dialog:{showOpenDialog:async()=>({canceled:true,filePaths:[]})}},{}),null)
})
