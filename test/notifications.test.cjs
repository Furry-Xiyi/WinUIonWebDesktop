const { test } = require('node:test')
const assert = require('node:assert/strict')
const { notificationPayload, buildNotificationXml, parseNotificationActivation, notificationImageFile, windowsToastImageUri, notificationFeatures, notificationControlsSupported, nativeNotificationOptions, localNotificationAction } = require('../contract.cjs')
const { createLinuxNotifications } = require('../linux-notifications.cjs')

const base = { Title: 'Fish & Chips <demo>', Body: 'A "preview" & quote', LaunchUrl: '#/appnotification' }
const survey = { Ratings: ['Poor', 'Fair', 'Neutral', 'Good', 'Great'], Placeholder: 'Type & comment', Submit: 'Submit' }
const progress = { Title: 'File progress', Status: 'Working…', Value: 0.6, ValueText: '60%' }

test('trusted typed input produces native ToastGeneric markup, not arbitrary renderer XML', () => {
  const xml = buildNotificationXml(notificationPayload({ ...base, Survey: survey }))
  assert.match(xml, /Fish &amp; Chips &lt;demo&gt;/)
  assert.match(xml, /id="satisfaction" type="selection" defaultInput="3"/)
  assert.match(xml, /id="comment" type="text" placeHolderContent="Type &amp; comment"/)
  assert.match(xml, /arguments="galleryAction=submit-survey" activationType="foreground"/)
  assert.equal((xml.match(/<selection /g) || []).length, 5)
  assert.match(buildNotificationXml(notificationPayload({ ...base, Progress: progress })), /<progress title="File progress" value="0.6" status="Working…" valueStringOverride="60%"\/>/)
  assert.match(buildNotificationXml(notificationPayload({ ...base, CircularLogo: true, Sound: 'Reminder' }), {logo:'file:///a%20b.png', hero:'file:///hero.jpg'}), /placement="appLogoOverride" hint-crop="circle"/)
  assert.match(buildNotificationXml(notificationPayload({ ...base, Sound: 'Reminder' })), /src="ms-winsoundevent:Notification.Reminder"/)
  assert.equal(notificationPayload({ ...base, Sound: 'file:///unexpected.wav' }), null)
  assert.equal(notificationPayload({ ...base, Progress: { ...progress, Value: 2 } }), null)
  assert.equal(notificationPayload({ ...base, Progress: progress, Survey: survey }), null)
  assert.equal(notificationPayload({ ...base, Survey: survey, LaunchUrl: '#/home' }), null)
  assert.equal(notificationPayload({ ...base, Survey: { ...survey, Ratings: ['one'] } }), null)
})

test('activation is route-confined and only returns validated survey input', () => {
  assert.deepEqual(parseNotificationActivation({ arguments: 'galleryRoute=%23%2Fappnotification' }), { Route: '#/appnotification' })
  assert.equal(parseNotificationActivation({ arguments: 'galleryRoute=https%3A%2F%2Fexample.invalid' }), null)
  assert.deepEqual(parseNotificationActivation({ arguments: 'galleryAction=submit-survey', userInputs: { satisfaction: '4', comment: '<keep plain text>' } }), {
    Route: '#/appnotification', Survey: { Rating: 4, Comment: '<keep plain text>' },
  })
  assert.equal(parseNotificationActivation({ arguments: 'galleryAction=submit-survey', userInputs: { satisfaction: '9' } }), null)
  assert.equal(parseNotificationActivation({ arguments: 'galleryAction=submit-survey', userInputs: { satisfaction: '3', comment: 'x'.repeat(800) } }).Survey.Comment.length, 500)
})

test('packaged notification images are copied by content hash to a real shell-readable file', () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
  const { fileURLToPath } = require('node:url')
  const { createHash } = require('node:crypto')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gallery-notification-'))
  try {
    // Model a renderer image embedded in ASAR; no app.asar.unpacked file is required.
    const virtual = path.join(dir, 'resources', 'app.asar', 'renderer', 'assets', 'hero image.jpg')
    const cache = path.join(dir, 'ordinary local cache')
    fs.mkdirSync(path.dirname(virtual), { recursive:true }); fs.writeFileSync(virtual, 'fixture')
    assert.equal(notificationImageFile(path.dirname(path.dirname(virtual)), 'gallery://app/WinUIonWeb/assets/hero%20image.jpg'), virtual)
    const uri = windowsToastImageUri(virtual, cache), file = fileURLToPath(uri)
    assert.ok(uri.startsWith('file:///')); assert.equal(path.dirname(file), cache)
    assert.equal(path.basename(file), createHash('sha256').update('fixture').digest('hex') + '.jpg')
    assert.equal(fs.readFileSync(file,'utf8'), 'fixture')
    assert.equal(windowsToastImageUri(virtual,cache), uri)
    assert.equal(fs.readdirSync(cache).length, 1)
    fs.writeFileSync(file,'corrupt'); assert.equal(windowsToastImageUri(virtual,cache),uri); assert.equal(fs.readFileSync(file,'utf8'),'fixture')
    fs.writeFileSync(virtual,'updated'); assert.notEqual(windowsToastImageUri(virtual,cache),uri)
    assert.equal(notificationImageFile(dir, 'https://example.invalid/image.jpg'), undefined)
    assert.equal(notificationImageFile(dir, 'gallery://app/WinUIonWeb/../../secret.jpg'), undefined)
    fs.unlinkSync(virtual); assert.equal(windowsToastImageUri(virtual,cache),undefined)
  } finally { fs.rmSync(dir, { recursive:true, force:true }) }
})
test('desktop notification image and capability mappings preserve the platform-native contract', () => {
  const data = notificationPayload({ ...base, Icon:'gallery://app/WinUIonWeb/logo.png', Image:'gallery://app/WinUIonWeb/hero.jpg', CircularLogo:true, Attribution:'Gallery', Sound:'IM', Tag:'sample' })
  const resources = { icon:'native logo', image:'native hero', logoUri:'ms-appx:///resources/logo.png', heroUri:'ms-appx:///resources/hero.jpg', fallbackIcon:'app icon' }
  const win = nativeNotificationOptions(data, { ...resources, platform:'win32' })
  assert.match(win.toastXml, /placement="appLogoOverride" hint-crop="circle" src="ms-appx:\/\/\/resources\/logo.png"/)
  assert.match(win.toastXml, /placement="hero" src="ms-appx:\/\/\/resources\/hero.jpg"/)
  assert.equal(nativeNotificationOptions(data, { ...resources, platform:'win32', logoUri:undefined }), null)
  const mac = nativeNotificationOptions(data, { ...resources, platform:'darwin' })
  assert.deepEqual(mac, {title:base.Title,body:base.Body,icon:'native hero',id:'sample',subtitle:'Gallery',sound:'Ping'})
  const macLogo = nativeNotificationOptions({...data, Image:undefined, Sound:'Default'}, { ...resources, platform:'darwin', image:undefined })
  assert.equal(macLogo.icon, 'native logo'); assert.equal(macLogo.sound, undefined)
  assert.deepEqual(nativeNotificationOptions(data, { ...resources, platform:'linux' }), {title:base.Title,body:base.Body+'\nGallery',icon:'native hero'})
  assert.deepEqual(notificationFeatures('win32',true,true), {HeroImage:true,Sound:true,Progress:true,Controls:true, Actions:true,TextInput:true,SelectionInput:true,ContextMenu:true,IndeterminateProgress:true,MaxActions:5})
  assert.deepEqual(notificationFeatures('darwin',true,true), {HeroImage:true,Sound:true,Progress:false,Controls:false, Actions:true,TextInput:true,SelectionInput:false,ContextMenu:false,IndeterminateProgress:false,MaxActions:4})
  assert.deepEqual(notificationFeatures('linux',true,true), {HeroImage:true,Sound:false,Progress:false,Controls:false, Actions:false,TextInput:false,SelectionInput:false,ContextMenu:false,IndeterminateProgress:false,MaxActions:0})
  assert.deepEqual(notificationFeatures('linux',false,true), {HeroImage:false,Sound:false,Progress:false,Controls:false, Actions:false,TextInput:false,SelectionInput:false,ContextMenu:false,IndeterminateProgress:false,MaxActions:0})
  assert.equal(nativeNotificationOptions(data, {...resources,platform:'linux',image:undefined}),null)
})

test('plain notifications never attach the app icon a second time', () => {
  const data=notificationPayload(base)
  for (const platform of ['win32','darwin','linux']) {
    const options=nativeNotificationOptions(data,{platform,fallbackIcon:'unused app icon'})
    assert.equal(Object.hasOwn(options,'icon'),false)
    if(platform==='win32')assert.doesNotMatch(options.toastXml,/placement="appLogoOverride"/)
  }
})

test('general controls build native Windows text/selection, styled buttons and context menu', () => {
  const input={...base,Tag:'preview',Inputs:[
    {Id:'note',Type:'Text',Title:'Note & More',Placeholder:'Text <test>',DefaultValue:'initial'},
    {Id:'rating',Type:'Selection',Items:[{Id:'good',Text:'Good & OK'},{Id:'poor',Text:'Poor'}],DefaultValue:'good'},
  ],Actions:[{Id:'send',Text:'Send',InputId:'note',Style:'Success',Icon:'gallery://app/WinUIonWeb/send.png'},
    {Id:'cancel',Text:'Dismiss',Style:'Critical'},{Id:'menu',Text:'More',Placement:'ContextMenu'}]}
  const data=notificationPayload(input), features=notificationFeatures('win32',true,true)
  assert.ok(data);assert.ok(notificationControlsSupported(data,features,'win32'))
  const xml=buildNotificationXml(data,{actionIcons:new Map([['send','file:///send.png']])})
  assert.match(xml,/useButtonStyle="true"/);assert.match(xml,/id="note" type="text" title="Note &amp; More" defaultInput="initial" placeHolderContent="Text &lt;test&gt;"/)
  assert.match(xml,/id="rating" type="selection" defaultInput="good"/);assert.match(xml,/<selection id="good" content="Good &amp; OK"/)
  assert.match(xml,/hint-inputId="note" hint-buttonStyle="Success" imageUri="file:\/\/\/send.png"/)
  assert.match(xml,/placement="contextMenu"/);assert.match(xml,/hint-buttonStyle="Critical"/)
  assert.equal(nativeNotificationOptions(data,{platform:'win32'}),null)
  assert.ok(nativeNotificationOptions(data,{platform:'win32',actionIcons:new Map([['send','file:///send.png']])}))
  const args=xml.match(/<action[^>]+arguments="([^"]+)"/)[1].replaceAll('&amp;','&')
  assert.deepEqual(parseNotificationActivation({arguments:args,userInputs:{note:'<text>',rating:'good',extra:'discarded'}}),{
    Route:'#/appnotification',Action:{ActionId:'send',Inputs:{note:'<text>',rating:'good'},Tag:'preview'}
  })
  assert.equal(parseNotificationActivation({arguments:args,userInputs:{rating:'forged'}}),null)
  assert.equal(parseNotificationActivation({arguments:args+'&galleryActionId=forged',userInputs:{}}),null)
  assert.equal(parseNotificationActivation({arguments:args.replace('galleryRoute=%23%2Fappnotification','galleryRoute=https%3A%2F%2Fforged.invalid')}),null)
  assert.equal(localNotificationAction(data,data.Actions[0],{note:'x'.repeat(900)}).Action.Inputs.note.length,500)
  assert.equal(notificationPayload({...input,Actions:[{Id:'send',Text:'x',InputId:'unknown'}]}),null)
  assert.equal(notificationPayload({...input,Inputs:[{Id:'constructor',Type:'Text'}]}),null)
  assert.equal(notificationPayload({...input,Inputs:[{...input.Inputs[1],DefaultValue:'bad'}]}),null)
  assert.equal(notificationPayload({...input,Inputs:[{...input.Inputs[1],Items:Array.from({length:6},(_,i)=>({Id:'item'+i,Text:'Choice'}))}]}),null)
  assert.equal(notificationPayload({...input,Actions:Array.from({length:6},(_,i)=>({Id:'action'+i,Text:'Action'}))}),null)
  assert.equal(notificationPayload({...input,Survey:survey}),null)
  assert.equal(notificationPayload({...input,Actions:[{Id:'menu',Text:'More',Placement:'ContextMenu',InputId:'note'}]}),null)
  const indeterminate=notificationPayload({...base,Progress:{...progress,Value:'Indeterminate'}})
  assert.match(buildNotificationXml(indeterminate),/value="indeterminate"/)
  assert.ok(notificationControlsSupported(indeterminate,features,'win32'))
})

test('macOS native reply and buttons map to typed activation; unsupported forms are not faked', () => {
  const reply=notificationPayload({...base,Inputs:[{Id:'message',Type:'Text',Placeholder:'Your reply'}],Actions:[{Id:'send',Text:'Reply',InputId:'message'}]})
  const caps=notificationFeatures('darwin',true)
  assert.ok(notificationControlsSupported(reply,caps,'darwin'))
  assert.deepEqual(nativeNotificationOptions(reply,{platform:'darwin'}),{title:base.Title,body:base.Body,hasReply:true,replyPlaceholder:'Your reply'})
  assert.deepEqual(localNotificationAction(reply,reply.Actions[0],{message:'hello'}),{Route:'#/appnotification',Action:{ActionId:'send',Inputs:{message:'hello'}}})
  assert.equal(notificationControlsSupported({...reply,Actions:[...reply.Actions,{Id:'other',Text:'Other',Style:'Default',Placement:'Button'}]},caps,'darwin'),false)
  assert.equal(notificationControlsSupported({...reply,Inputs:[{...reply.Inputs[0],DefaultValue:'Unrepresentable'}]},caps,'darwin'),false)
  const buttons=notificationPayload({...base,Actions:[{Id:'first',Text:'First'},{Id:'second',Text:'Second'}]})
  assert.deepEqual(nativeNotificationOptions(buttons,{platform:'darwin'}).actions,[{type:'button',text:'First'},{type:'button',text:'Second'}])
  assert.equal(notificationControlsSupported(buttons,notificationFeatures('linux',true,true),'linux'),false)
  assert.ok(notificationControlsSupported(buttons,notificationFeatures('linux',true,true,{actions:true}),'linux'))
  assert.deepEqual(nativeNotificationOptions(buttons,{platform:'linux'}).actions,[{type:'button',text:'First'},{type:'button',text:'Second'}])
  assert.equal(notificationControlsSupported(reply,notificationFeatures('linux',true,true,{actions:true}),'linux'),false)
})

test('Linux native server probe and known daemon progress use freedesktop, not simulated UI', async () => {
  const calls=[]
  const host=createLinuxNotifications({run:async args=>{
    calls.push(args)
    const method=args[args.indexOf('--method')+1]
    if(method.endsWith('GetCapabilities'))return "(['actions', 'body-markup'],)"
    if(method.endsWith('GetServerInformation'))return "('dunst', 'knopwob', '1.13', '1.2')"
    if(method.endsWith('.Notify'))return '(uint32 42,)'
    if(method.endsWith('CloseNotification'))return '()'
  },env:{}})
  const server=await host.capabilities()
  assert.deepEqual(server,{actions:true,progress:true,bodyMarkup:true})
  const caps=notificationFeatures('linux',true,false,server)
  assert.equal(caps.Progress,true);assert.equal(caps.IndeterminateProgress,false)
  const data=notificationPayload({...base,Progress:progress})
  assert.ok(notificationControlsSupported(data,caps,'linux'))
  const shown=await host.showProgress(data)
  assert.ok(shown);assert.equal(calls.length,3,'server probe cached')
  const args=calls[2];assert.equal(args[args.indexOf('--method')+1],'org.freedesktop.Notifications.Notify')
  assert.ok(args.some(arg=>arg.includes("'value': <int32 60>")))
  assert.ok(args.some(arg=>arg.includes('&amp;')),'markup-capable daemon receives escaped plain body')
  await shown.close();assert.ok(calls[3].includes('org.freedesktop.Notifications.CloseNotification'));assert.equal(calls[3].at(-1),'42')
  assert.equal(await host.showProgress({...data,Progress:{...progress,Value:'Indeterminate'}}),null)
  const other=createLinuxNotifications({run:async a=>a.join(' ').includes('GetCapabilities')?"(['actions'],)":"('GNOME Shell', 'GNOME', '45', '1.2')",env:{}})
  assert.deepEqual(await other.capabilities(),{actions:true,progress:false,bodyMarkup:false})
  assert.equal(await other.showProgress(data),null)
  for(const info of ["('mako', 'emersion', '0.0.0', '1.2')","('Xfce Notify Daemon', 'Xfce', '0.9', '1.2')"]){
    const daemon=createLinuxNotifications({run:async a=>a.join(' ').includes('GetCapabilities')?"(['actions'],)":info,env:{}})
    assert.equal((await daemon.capabilities()).progress,true)
  }
  const kde=createLinuxNotifications({run:async a=>a.join(' ').includes('GetCapabilities')?"(['actions', 'inline-reply'],)":"('Plasma', 'KDE', '6.6', '1.2')",env:{}})
  assert.deepEqual(await kde.capabilities(),{actions:true,progress:false,bodyMarkup:false})
})
