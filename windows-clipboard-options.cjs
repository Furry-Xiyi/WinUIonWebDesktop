const path=require('node:path')
const fs=require('node:fs')
function loadWindowsClipboardOptions(){
  if(process.platform!=='win32')return null
  const root=path.extname(__dirname)==='.asar'?path.join(process.resourcesPath,'native-snap'):path.join(__dirname,'native','bin')
  const file=path.join(root,'win32-'+process.arch,'clipboard-options.dll')
  if(!fs.existsSync(file))return null
  try{
    const library=require('koffi').load(file)
    const supports=library.func('bool __stdcall SupportsClipboardContentOptions()')
    const copy=library.func('bool __stdcall SetClipboardTextOptions(str16 value, bool allowHistory, bool allowRoaming)')
    if(!supports())return null
    return {copy(value,allowHistory,allowRoaming){
      return typeof value==='string'&&value.length>0&&value.length<=65536&&!value.includes('\0')&&typeof allowHistory==='boolean'&&typeof allowRoaming==='boolean'&&copy(value,allowHistory,allowRoaming)
    }}
  }catch(error){console.warn('Clipboard content options are unavailable:',error.message);return null}
}
module.exports={loadWindowsClipboardOptions}
