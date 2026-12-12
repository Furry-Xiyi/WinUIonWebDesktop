const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const { readFile } = require('node:fs/promises')
const { resolve } = require('node:path')
const { pathToFileURL } = require('node:url')

const root = resolve(__dirname, '..')
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
async function waitFor(check, message) {
  const end = Date.now() + 12000
  while (Date.now() < end) {
    const value = await check()
    if (value) return value
    await delay(35)
  }
  throw new Error(message)
}
async function targets(port) {
  try { return await (await fetch('http://127.0.0.1:' + port + '/json/list')).json() }
  catch { return [] }
}

async function run() {
  const line = (await readFile(resolve(root, 'main.cjs'), 'utf8')).split('\n').findIndex(line => line.startsWith('const debug ='))
  assert.ok(line >= 0, 'desktop debug mode exists')
  assert.ok(!(await targets(9229)).length && !(await targets(9222)).length, 'debug ports must be free')
  const env = { ...process.env, WINUI_GALLERY_DESKTOP_DEBUG: '1', ELECTRON_ENABLE_LOGGING: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(require('electron'), ['--inspect-brk=127.0.0.1:9229', '--remote-debugging-port=9222', '--remote-debugging-address=127.0.0.1', '.', '--gallery-smoke'], {
    cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  child.stdout.on('data', data => { output += data })
  child.stderr.on('data', data => { output += data })
  const finished = once(child, 'exit')
  let socket
  try {
    const target = await waitFor(async () => (await targets(9229))[0], 'main inspector did not start')
    socket = new WebSocket(target.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true })
      socket.addEventListener('error', reject, { once: true })
    })
    let nextId = 0
    const pending = new Map()
    let breakpointId
    let hit = false
    const send = (method, params) => new Promise((resolve, reject) => {
      const id = ++nextId
      pending.set(id, { resolve, reject })
      socket.send(JSON.stringify({ id, method, params }))
    })
    socket.addEventListener('message', event => {
      const data = JSON.parse(event.data)
      if (data.id) {
        const waiter = pending.get(data.id)
        pending.delete(data.id)
        if (data.error) waiter?.reject(new Error(data.error.message))
        else waiter?.resolve(data.result)
      }
      if (data.method === 'Debugger.paused') {
        if (data.params.hitBreakpoints.includes(breakpointId)) hit = true
        void send('Debugger.resume').catch(() => {})
      }
    })
    await send('Debugger.enable')
    const breakpoint = await send('Debugger.setBreakpointByUrl', {
      lineNumber: line, url: pathToFileURL(resolve(root, 'main.cjs')).href,
    })
    breakpointId = breakpoint.breakpointId
    await send('Runtime.runIfWaitingForDebugger')
    await waitFor(() => hit, 'main.cjs breakpoint was not hit')
    const page = await waitFor(async () => (await targets(9222)).find(target => target.type === 'page' &&
      target.url.startsWith('gallery://app/WinUIonWeb/')), 'Gallery renderer inspector did not start')
    assert.ok(page.webSocketDebuggerUrl)
    socket.close()
    const timeout = setTimeout(() => child.kill(), 15000)
    try {
      const [code] = await finished
      assert.equal(code, 0, output)
      assert.match(output, /Gallery smoke:/)
    } finally { clearTimeout(timeout) }
    console.log('Electron debug build: main.cjs breakpoint hit; Gallery renderer CDP target attached; hidden smoke passed.')
  } catch (error) {
    console.error(output)
    throw error
  } finally {
    if (socket?.readyState === WebSocket.OPEN) socket.close()
    if (child.exitCode === null) child.kill()
  }
}

run().catch(error => { console.error(error); process.exitCode = 1 })
