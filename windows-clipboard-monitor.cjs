const WM_CLIPBOARDUPDATE=0x031D
function createWindowsClipboardMonitor({notify,load=()=>require('koffi').load('user32.dll'),platform=process.platform}={}){
  if(platform!=='win32')return null
  try{
    const library=load()
    const add=library.func('int32_t __stdcall AddClipboardFormatListener(void *hwnd)')
    const remove=library.func('int32_t __stdcall RemoveClipboardFormatListener(void *hwnd)')
    const watches=new WeakMap()
    function stop(window){
      const entry=watches.get(window);if(!entry)return
      watches.delete(window)
      remove(entry.handle)
      if(!window.isDestroyed())window.unhookWindowMessage(WM_CLIPBOARDUPDATE)
      window.removeListener('closed',entry.cleanup)
      entry.contents?.removeListener('did-navigate-in-page',entry.navigation)
      entry.contents?.removeListener('did-start-navigation',entry.startNavigation)
      entry.contents?.removeListener('render-process-gone',entry.cleanup)
    }
    return {isSupported:true,stop,start(window){
      if(watches.has(window))return true
      if(window.isDestroyed()||typeof window.hookWindowMessage!=='function')return false
      const bytes=window.getNativeWindowHandle();const handle=bytes.length===8?bytes.readBigUInt64LE():BigInt(bytes.readUInt32LE())
      if(!add(handle))return false
      const cleanup=()=>stop(window)
      const navigation=(_event,url,isMainFrame)=>{if(isMainFrame&&new URL(url).hash!=='#/clipboard')stop(window)}
      const startNavigation=(_event,_url,isInPlace,isMainFrame)=>{if(isMainFrame&&!isInPlace)stop(window)}
      try{
        window.hookWindowMessage(WM_CLIPBOARDUPDATE,()=>{
          // Signal only. Never read or forward clipboard contents or formats.
          if(watches.has(window)&&!window.isDestroyed()&&new URL(window.webContents.getURL()).hash==='#/clipboard')notify(window)
        })
        watches.set(window,{handle,cleanup,navigation,startNavigation,contents:window.webContents})
        window.once('closed',cleanup)
        window.webContents.on('did-navigate-in-page',navigation)
        window.webContents.on('did-start-navigation',startNavigation)
        window.webContents.once('render-process-gone',cleanup)
        return true
      }catch{remove(handle);return false}
    }}
  }catch{return null}
}
module.exports={createWindowsClipboardMonitor,WM_CLIPBOARDUPDATE}
