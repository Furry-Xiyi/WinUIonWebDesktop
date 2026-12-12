const assert = require('node:assert/strict')
const { spawn, spawnSync } = require('node:child_process')
const { once } = require('node:events')
const { readFile } = require('node:fs/promises')
const { resolve } = require('node:path')
const { pathToFileURL } = require('node:url')
const { release } = require('node:os')

const port = 9234
const root = resolve(__dirname, '..')
async function check() {
  if (process.platform !== 'win32' || Number(release().split('.')[2]) < 22621) {
    console.log('Native Mica is Windows 11 22H2+ only.')
    return
  }
  const line = (await readFile(resolve(root, 'main.cjs'), 'utf8')).split('\n')
    .findIndex(line => line.trim() === 'if (nativeMica) {')
  assert.ok(line >= 0)
  const child = spawn(require('electron'), ['--inspect-brk=127.0.0.1:' + port, '.', '--gallery-smoke'], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  })
  const finished = once(child, 'exit')
  let output = ''
  child.stdout.on('data', chunk => { output += chunk })
  child.stderr.on('data', chunk => { output += chunk })
  let socket
  const timeout = setTimeout(() => { if (socket?.readyState === WebSocket.OPEN) socket.close(); child.kill() }, 24000)
  try {
    let target
    for (let tries = 0; tries < 100 && !target; tries++) {
      try { target = (await (await fetch('http://127.0.0.1:' + port + '/json/list')).json())[0] } catch {}
      if (!target) await new Promise(resolve => setTimeout(resolve, 60))
    }
    assert.ok(target, 'Main inspector did not open')
    socket = new WebSocket(target.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once:true })
      socket.addEventListener('error', reject, { once:true })
    })
    let id = 0
    const pending = new Map()
    const invoke = (method, params) => new Promise((resolve, reject) => {
      pending.set(++id, { resolve, reject })
      socket.send(JSON.stringify({ id, method, params }))
    })
    let stop
    const paused = new Promise((resolve, reject) => { stop = { resolve, reject } })
    socket.addEventListener('close', () => {
      for (const p of pending.values()) p.reject(new Error('Debugger closed before receiving the response'))
    })
    let handleBreakpoint
    socket.addEventListener('message', event => {
      const message = JSON.parse(event.data)
      if (message.id) {
        const callback = pending.get(message.id)
        pending.delete(message.id)
        if (message.error) callback?.reject(new Error(message.error.message))
        else callback?.resolve(message.result)
      }
      if (message.method !== 'Debugger.paused') return
      if (message.params.hitBreakpoints.includes(handleBreakpoint)) stop.resolve(message.params.callFrames[0].callFrameId)
      else void invoke('Debugger.resume').catch(stop.reject)
    })
    await invoke('Debugger.enable')
    handleBreakpoint = (await invoke('Debugger.setBreakpointByUrl', {
      lineNumber: line, url: pathToFileURL(resolve(root, 'main.cjs')).href,
    })).breakpointId
    await invoke('Runtime.runIfWaitingForDebugger')
    const callFrameId = await Promise.race([paused, finished.then(() => { throw new Error('App exited before native Mica check') })])
    const hwnd = (await invoke('Debugger.evaluateOnCallFrame', {
      callFrameId,
      expression: 'win.getNativeWindowHandle().readBigUInt64LE().toString()',
      returnByValue: true,
    })).result.value
    assert.match(hwnd, /^\d+$/)
    const probe = spawnSync('powershell.exe', ['-NoProfile', '-Command', `
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class GalleryDwm {
    [DllImport("dwmapi.dll")]
    public static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out int value, int size);
}
'@
$value = 0
$hr = [GalleryDwm]::DwmGetWindowAttribute([IntPtr]([long]${hwnd}), 38, [ref]$value, 4)
if ($hr -ne 0) { throw "DWM backdrop query failed: $hr" }
Write-Output $value
`], { encoding: 'utf8', windowsHide: true, timeout: 8000 })
    assert.equal(probe.status, 0, probe.stderr || String(probe.error))
    assert.equal(probe.stdout.trim(), '2', 'Expected native DWM main-window backdrop (Mica)')
    await invoke('Debugger.resume')
    socket.close()
    const [status] = await finished
    assert.equal(status, 0, output)
    assert.match(output, /Gallery Mica layers:/)
    console.log('Native DWM backdrop is Mica (attribute 38 = 2), and Electron renderer layers are transparent.')
  } catch (error) {
    console.error(output)
    throw error
  } finally {
    clearTimeout(timeout)
    if (socket?.readyState === WebSocket.OPEN) socket.close()
    if (child.exitCode === null) child.kill()
  }
}

check().catch(error => { console.error(error); process.exitCode = 1 })
