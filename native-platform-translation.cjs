const path = require('node:path')
const { pathToFileURL, fileURLToPath } = require('node:url')
const { jumpItems } = require('./contract.cjs')

function taskMenuKind(platform, app) {
  if (platform === 'win32' && app.isPackaged && typeof app.setUserTasks === 'function') return 'WindowsJumpList'
  if (platform === 'darwin' && typeof app.dock?.setMenu === 'function') return 'MacDockMenu'
  return undefined
}
function setNativeTaskMenu({ platform, app, Menu, executable, present }, input) {
  const items=jumpItems(input),kind=taskMenuKind(platform,app)
  if(!items||!kind)return false
  if(kind==='WindowsJumpList')return app.setUserTasks(items.map(item=>({
    program:executable,arguments:'--gallery-route='+item.Route,title:item.Title,
    description:item.Description??'',iconPath:executable,iconIndex:0,
  })))
  try {
    app.dock.setMenu(Menu.buildFromTemplate(items.map(item=>({
      label:item.Title, toolTip:item.Description,click:()=>{void Promise.resolve(present(item.Route)).catch(console.error)}
    }))))
    return true
  } catch { return false }
}

// Read only file-reference MIME data, not arbitrary clipboard text or raw OS formats.
// Renderer gets display names, never native absolute paths.
const isNativeFileClipboardSupported=({clipboard,ClipboardItem,dialog})=>
  typeof clipboard?.write==='function'&&typeof clipboard?.read==='function'&&typeof ClipboardItem==='function'&&typeof dialog?.showOpenDialog==='function'
async function copySelectedFileReferences({clipboard,ClipboardItem,dialog},owner,stillTrusted=()=>true) {
  if(!isNativeFileClipboardSupported({clipboard,ClipboardItem,dialog}))return null
  const selection=await dialog.showOpenDialog(owner,{properties:['openFile','multiSelections']})
  if(selection.canceled||!selection.filePaths?.length||selection.filePaths.length>128||!stillTrusted())return null
  const files=selection.filePaths
  if(files.some(p=>typeof p!=='string'||!path.isAbsolute(p)))return null
  await clipboard.write([new ClipboardItem({'text/uri-list':files.map(p=>pathToFileURL(p).href).join('\r\n')})])
  return files.map(p=>path.basename(p))
}
async function readFileReferenceNames({clipboard}) {
  if(typeof clipboard?.read!=='function')return null
  if(typeof clipboard.has==='function'&&!await clipboard.has('text/uri-list'))return []
  const entries=await clipboard.read(), names=[]
  for(const entry of entries){
    if(!entry.types.includes('text/uri-list'))continue
    const mime=await entry.getType('text/uri-list')
    const text=await mime.text()
    if(text.length>1024*1024)continue
    for(const line of text.split(/\r?\n/)){
      if(!line.startsWith('file:')||names.length>=128)continue
      try { const url=new URL(line); if(url.protocol==='file:')names.push(path.basename(fileURLToPath(url))) } catch {}
    }
  }
  return names
}
module.exports={taskMenuKind,setNativeTaskMenu,isNativeFileClipboardSupported,copySelectedFileReferences,readFileReferenceNames}
