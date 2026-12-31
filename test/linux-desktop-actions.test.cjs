const {test}=require('node:test')
const assert=require('node:assert/strict')
const pkg=require('../package.json')
const {LinuxTargetHelper}=require('app-builder-lib/out/targets/LinuxTargetHelper.js')
test('DEB launcher exposes fixed app-relative native Desktop Actions using actual builder executable path',async()=>{
 const product=pkg.build.productName,exe=pkg.name.toLowerCase()
 const helper=new LinuxTargetHelper({appInfo:{sanitizedProductName:product,productName:product,description:pkg.description},executableName:exe,info:{metadata:{desktopName:exe+'.desktop'}},fileAssociations:[],config:pkg.build,platformSpecificBuildOptions:pkg.build.linux})
 const desktop=await helper.computeDesktopEntry({...pkg.build.linux,...pkg.build.deb},null,{})
 const launch=desktop.match(/^Exec=(.+) %U$/m)?.[1]
 assert.equal(launch,'"/opt/'+product+'/'+exe+'"')
 assert.match(desktop,/Actions=Home;Clipboard;Notifications;/)
 for(const [id,route] of [['Home','home'],['Clipboard','clipboard'],['Notifications','appnotification']]){
  assert.ok(desktop.includes('[Desktop Action '+id+']'))
  assert.ok(desktop.includes('Exec='+launch+' "--gallery-route=#/'+route+'"'))
 }
 assert.equal(pkg.build.linux.desktop,undefined,'movable AppImage must not use DEB absolute path')
})
