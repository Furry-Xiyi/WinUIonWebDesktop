const { test } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { APP_URL, appRoute, assetPath, notificationPayload, jumpItems, escapeXml } = require('../contract.cjs')

test('only Gallery hash navigation is available to desktop commands', () => {
  assert.equal(appRoute(APP_URL + '#/appnotification'), '#/appnotification')
  assert.equal(appRoute('#/home'), '#/home')
  for (const value of ['https://evil.invalid/#/home', 'gallery://else/WinUIonWeb/#/home', 'gallery://user@app/WinUIonWeb/#/home', '../#/home', '#javascript:', '#/home#fragment']) assert.equal(appRoute(value), null)
})
test('assets remain within the staged root', () => {
  const root = path.resolve('renderer')
  assert.equal(assetPath(root, APP_URL), path.join(root, 'index.html'))
  assert.equal(assetPath(root, APP_URL + 'assets/a.js'), path.join(root, 'assets', 'a.js'))
  for (const value of [APP_URL + 'assets/a%5c..%5c..%5csecret', APP_URL + 'assets/a%3Ab', APP_URL + 'assets/%00a', APP_URL + '%2F..%2Fsecret', APP_URL + '../secret', 'file:///secret']) assert.equal(assetPath(root, value), null)
})
test('bounded and validated IPC payloads; descriptions escape XML', () => {
  assert.equal(notificationPayload({ Title: 'Hello', LaunchUrl: '#/home' }).Route, '#/home')
  assert.equal(notificationPayload({ Title: 'Hello', LaunchUrl: 'https://evil.invalid/#/home' }), null)
  assert.equal(notificationPayload({ Title: '' }), null)
  assert.deepEqual(jumpItems([]), [])
  assert.deepEqual(jumpItems([{ Title: 'Home', Route: '#/home' }]), [{ Title: 'Home', Description: undefined, Route: '#/home' }])
  assert.equal(jumpItems([{ Title: 'Home', Route: '#/home?inject=args' }]), null)
  assert.equal(escapeXml('<" &>'), '&lt;&quot; &amp;&gt;')
})

test('startup center maps native outer frame into client viewport without guessing Wayland origin', () => {
  const { startupCenterOffset } = require('../contract.cjs');
  const outer={x:218,y:83,width:961,height:722}, client={x:219,y:83,width:960,height:720};
  assert.deepEqual(startupCenterOffset(outer,client,1,true,{Width:961,Height:722}),{X:-1,Y:0});
  assert.deepEqual(startupCenterOffset(outer,client,1,false,{Width:961,Height:722}),{X:0,Y:0});
  const normal={x:10,y:40,width:900,height:700};
  assert.deepEqual(startupCenterOffset(normal,normal,1.25,true,{Width:720,Height:560}),{X:0,Y:0});
});

test('startup frame cannot use a hidden viewport and waits for the final native/renderer resize', async () => {
  const { waitForStartupFrame } = require('../contract.cjs');
  let elapsed=0, samples=0;
  const geometry=await waitForStartupFrame({
    shown:()=>elapsed>=350, stopped:()=>false, now:()=>elapsed, pause:async ms=>{elapsed+=ms},
    sample:async()=>{samples++;return {width:elapsed<550?1280:elapsed<900?1472:1440,height:744}},
  },{minShown:720,stableFor:480,maxShown:2700,tick:50});
  assert.deepEqual(geometry,{width:1440,height:744});
  assert.equal(elapsed,1400);
  assert.equal(samples,22);
});
