import assert from 'node:assert/strict'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
const {_electron}=await import(process.env.PLAYWRIGHT_MODULE??'playwright')
const exe=resolve(process.argv[2])
const profile=mkdtempSync(join(tmpdir(),'winuionweb-style-uri-'))
let app
try{
 app=await _electron.launch({executablePath:exe,args:[`--user-data-dir=${profile}`,'--gallery-route=xamlstyles'],timeout:45000})
 const actual=await app.evaluate(({app})=>app.getPath('userData'))
 assert.equal(actual.toLowerCase(),profile.toLowerCase(),'Isolated profile')
 const page=await app.firstWindow({timeout:45000})
 await page.waitForURL('gallery://app/WinUIonWeb/**',{timeout:45000}); await page.waitForFunction(()=>document.querySelector('.page-view.active')!==null,null,{timeout:45000}); await page.evaluate(()=>{location.hash='#/xamlstyles'})
 const intro=page.locator('.content-dialog-close[data-template-part=CloseButton]');if(await intro.isVisible())await intro.click()
 await page.locator('.style-uri-example .win-btn').first().waitFor({timeout:45000})
 await page.waitForFunction(()=>document.querySelector('.style-uri-example .win-btn')?.getBoundingClientRect().width===180,null,{timeout:10000})
 const info=await page.evaluate(async()=>{const r=await fetch('gallery://app/WinUIonWeb/DefaultStyleExample.xaml');return {status:r.status,body:(await r.text()).includes('ResourceDictionary'),actual:[...document.querySelectorAll('.style-uri-example .win-btn')].map(e=>[e.getBoundingClientRect().width,e.getBoundingClientRect().height])}})
 console.log('Actual packaged XAML file resource:',info);assert.equal(info.status,200);assert.equal(info.body,true);assert.deepEqual(info.actual,[[180,48],[140,48]])
}finally{if(app)await app.close()}
