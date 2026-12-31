const { execFile } = require('node:child_process')

// The freedesktop notification service is the actual native UI host. Query it
// rather than inferring support from XDG_CURRENT_DESKTOP; daemons can be swapped.
const service = 'org.freedesktop.Notifications'
const object = '/org/freedesktop/Notifications'
const command = (method, args = []) => ['call','--session','--dest',service,'--object-path',object,'--method',`${service}.${method}`,...args]
function runGdbus(argv) {
  return new Promise(resolve => execFile('gdbus', argv, { timeout:1800, maxBuffer:32768, windowsHide:true }, (error, stdout) => resolve(error ? null : stdout)))
}
const gvString = value => JSON.stringify(String(value ?? ''))
const plainBody = value => String(value ?? '').replace(/[&<>]/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;'})[char])

function createLinuxNotifications({run = runGdbus, now = Date.now, env = process.env} = {}) {
  let cached, checked = 0, pending
  async function capabilities() {
    if (cached && now()-checked < 30000) return cached
    if (!pending) pending = (async () => {
      const [caps, server] = await Promise.all([run(command('GetCapabilities')),run(command('GetServerInformation'))])
      // Dunst and Mako document the integer value hint; Xfce Notify Daemon
      // explicitly implements the same native gauge in its Notify handler.
      // 'value' is NOT a freedesktop standard capability; other daemons may
      // ignore it. Xfce may show just its gauge under the user's preferences.
      cached = {
        actions: typeof caps === 'string' && /(?:'|\")actions(?:'|\")/.test(caps) && !env.ELECTRON_USE_UBUNTU_NOTIFIER,
        progress: typeof caps === 'string' && typeof server === 'string' && /^\(\s*['\"](?:dunst|mako|Xfce Notify Daemon)['\"]\s*,/i.test(server),
        bodyMarkup: typeof caps === 'string' && /(?:'|\")body-markup(?:'|\")/.test(caps),
      }
      checked = now();return cached
    })().finally(() => { pending=undefined })
    return pending
  }
  async function showProgress(data) {
    const caps = await capabilities()
    if (!caps.progress || !data.Progress || !Number.isFinite(data.Progress.Value) || data.Progress.Value < 0 || data.Progress.Value > 1 ||
        data.Actions?.length || data.Inputs?.length || data.Image || data.Icon) return null
    const progress = data.Progress, value = Math.round(progress.Value*100)
    const body = [data.Body,progress.Title,progress.Status,progress.ValueText ?? `${value}%`,data.Attribution].filter(Boolean).join('\n')
    // No shell, markup or user-provided D-Bus method names. The known daemon consumes the
    // int32 value hint and paints its own bar; it is not an HTML facsimile.
    const hints = `{'value': <int32 ${value}>, 'desktop-entry': <'winuionweb-desktop'>}`
    const result = await run(command('Notify',[gvString('WinUI on Web Gallery'),'0',gvString('winuionweb-desktop'),gvString(data.Title),gvString(caps.bodyMarkup ? plainBody(body) : body),'[]',hints,'int32 -1']))
    const id = /^\(uint32\s+(\d+),\s*\)\s*$/.exec(result ?? '')?.[1]
    if (!id || !Number(id)) return null
    return { close: () => run(command('CloseNotification',[id])) }
  }
  return { capabilities, showProgress }
}

module.exports = { createLinuxNotifications }
