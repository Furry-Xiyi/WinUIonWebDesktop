const path = require('node:path')
const APP_URL = 'gallery://app/WinUIonWeb/'
const ROOT = '/WinUIonWeb/'
const isRecord = x => typeof x === 'object' && x !== null && !Array.isArray(x)
const isText = (x, max) => typeof x === 'string' && x.length <= max
const isSameHost = url => url.protocol === 'gallery:' && url.host === 'app' && !url.username && !url.password
const parse = x => { try { return new URL(x, APP_URL) } catch { return null } }

function appRoute(input) {
  if (!isText(input, 600)) return null
  const url = parse(input)
  if (!url || !isSameHost(url) || url.pathname !== ROOT || url.search || !/^#\/[A-Za-z0-9/_-]*(?:\?[^#\r\n]*)?$/.test(url.hash)) return null
  return url.hash
}

const sampleKinds = new Set(['SystemBackdrops', 'TitleBarDragRegions', 'TitleBarEndToEnd', 'CreateMultipleWindows'])
const windowSamples = new Set(['#/titlebar', '#/systembackdrops', '#/createmultiplewindows'])
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
function sampleDocument(raw) {
  const url = parse(raw)
  if (!url || !isSameHost(url) || url.pathname !== ROOT || (url.hash && url.hash !== '#/') || url.href.length > 800) return null
  const params = url.searchParams
  for (const key of params.keys()) if (params.getAll(key).length !== 1) return null
  const backdropId = params.get('systemBackdropSample')
  if (uuid.test(backdropId ?? '')) {
    const valid = new Set(['systemBackdropSample', 'systemBackdropSampleKind', 'systemBackdropSampleBackdrops', 'systemBackdropSampleLocale'])
    const materials = params.get('systemBackdropSampleBackdrops')
    if ([...params.keys()].every(key => valid.has(key)) && sampleKinds.has(params.get('systemBackdropSampleKind')) &&
        (materials === '' || materials?.split(',').every(value => ['None','Mica','MicaAlt','Acrylic','AcrylicThin'].includes(value))) &&
        ['en-US', 'zh-CN'].includes(params.get('systemBackdropSampleLocale'))) return 'backdrop'
  }
  if (uuid.test(params.get('winui-tabview-window') ?? '')) {
    const valid = new Set(['winui-tabview-window', 'tabview-app-scope', 'tabview-locale', 'tabview-theme'])
    if ([...params.keys()].every(key => valid.has(key)) && params.get('tabview-app-scope') === ROOT &&
        ['en-US', 'zh-CN'].includes(params.get('tabview-locale')) && ['Default','Light','Dark'].includes(params.get('tabview-theme'))) return 'tab'
  }
  return null
}
function samplePopup(source, target, features) {
  const sourceRoute = appRoute(source)?.split('?')[0]
  if (!/(?:^|,)\s*popup(?:=yes)?(?:,|$)/.test(features ?? '')) return null
  if (target === 'about:blank' && windowSamples.has(sourceRoute)) return 'backdrop'
  if (sampleDocument(target) === 'tab' && (sourceRoute === '#/tabview' || sampleDocument(source) === 'tab')) return 'tab'
  return null
}

function standardSampleCaption(source, kind) {
  const route = appRoute(source)?.split('?')[0]
  return kind === 'backdrop' && (route === '#/systembackdrops' || route === '#/createmultiplewindows')
}

/** Offset the web client midpoint to the visible native window midpoint, in CSS px.
 * On Wayland absolute origins are unavailable; a hidden WCO is already included
 * in the content rectangle, so do not infer an offset from a fabricated origin. */
function startupCenterOffset(bounds, content, zoom, originKnown = true, viewport) {
  if (!originKnown || !Number.isFinite(zoom) || zoom <= 0) return { X: 0, Y: 0 }
  if (![bounds, content].every(rect => rect && [rect.x,rect.y,rect.width,rect.height].every(Number.isFinite) && rect.width > 0 && rect.height > 0)) return { X: 0, Y: 0 }
  const axis = (outerStart, clientStart, outerSize, clientSize, cssSize) => {
    const measured = clientSize / zoom
    const viewportSize = Number.isFinite(cssSize) && Math.abs(cssSize - measured) <= 4 ? cssSize : measured
    return (outerStart - clientStart + outerSize / 2) / zoom - viewportSize / 2
  }
  const X = axis(bounds.x, content.x, bounds.width, content.width, viewport?.Width)
  const Y = axis(bounds.y, content.y, bounds.height, content.height, viewport?.Height)
  return Math.abs(X) <= 120 && Math.abs(Y) <= 120 ? { X, Y } : { X: 0, Y: 0 }
}

/** Wait for an actual shown frame and for the WM + renderer geometry to agree.
 * No amount of stable metrics in an off-screen webContents is sufficient. */
async function waitForStartupFrame({ shown, sample, stopped, now = Date.now, pause = ms => new Promise(resolve => setTimeout(resolve, ms)) },
  { minShown = 720, stableFor = 480, maxShown = 2700, maxWait = 36500, tick = 55 } = {}) {
  const began = now()
  let shownAt, stableAt, previous, latest
  while (!stopped() && now() - began < maxWait) {
    if (shown()) {
      shownAt ??= now()
      latest = await sample()
      if (stopped()) break
      if (!shown()) { shownAt = stableAt = previous = undefined; latest = null }
      else {
        const current = latest && JSON.stringify(latest)
        if (current !== previous || !current) stableAt = now()
        previous = current
        if (current && now() - shownAt >= minShown && now() - (stableAt ?? now()) >= stableFor) return latest
        if (now() - shownAt >= maxShown) return latest
      }
    } else {
      shownAt = stableAt = previous = undefined
    }
    await pause(tick)
  }
  return null
}

function assetPath(directory, absolute) {
  const url = parse(absolute)
  if (!url || !isSameHost(url) || !url.pathname.startsWith(ROOT)) return null
  let pathname
  try { pathname = decodeURIComponent(url.pathname.slice(ROOT.length)) } catch { return null }
  const parts = pathname ? pathname.split('/') : ['index.html']
  if (parts.some(part => !part || part === '.' || part === '..' || /[\\:\u0000]/.test(part))) return null
  const target = path.resolve(directory, ...parts)
  return target.startsWith(path.resolve(directory) + path.sep) ? target : null
}

function notificationPayload(input) {
  if (!isRecord(input) || !isText(input.Title, 180) || !input.Title.trim()) return null
  for (const [key, limit] of [['Body', 4000], ['Icon', 1200], ['Image', 1200], ['Tag', 160], ['LaunchUrl', 600]]) {
    if (input[key] !== undefined && !isText(input[key], limit)) return null
  }
  if (input.LaunchUrl !== undefined && !appRoute(input.LaunchUrl)) return null
  if (input.Sound !== undefined && (typeof input.Sound !== 'string' || !Object.hasOwn(notificationSounds, input.Sound))) return null
  if (input.CircularLogo !== undefined && typeof input.CircularLogo !== 'boolean') return null
  if (input.Attribution !== undefined && !isText(input.Attribution, 180)) return null
  if (input.Survey !== undefined && input.Progress !== undefined) return null
  let survey, progress
  if (input.Survey !== undefined) {
    const item = input.Survey
    if (!isRecord(item) || !isText(item.Placeholder, 180) || !isText(item.Submit, 100) || !item.Submit.trim() ||
        !Array.isArray(item.Ratings) || item.Ratings.length !== 5 ||
        item.Ratings.some(label => !isText(label, 100) || !label.trim()) ||
        appRoute(input.LaunchUrl) !== '#/appnotification') return null
    survey = { Placeholder: item.Placeholder, Submit: item.Submit, Ratings: [...item.Ratings] }
  }
  if (input.Progress !== undefined) {
    const item = input.Progress
    if (!isRecord(item) || !isText(item.Title, 180) || !isText(item.Status, 180) ||
        !item.Status.trim() || !Number.isFinite(item.Value) || item.Value < 0 || item.Value > 1 ||
        (item.ValueText !== undefined && !isText(item.ValueText, 100))) return null
    progress = { Title: item.Title, Value: item.Value, Status: item.Status, ValueText: item.ValueText }
  }
  return { Title: input.Title, Body: input.Body, Icon: input.Icon, Image: input.Image, Tag: input.Tag,
    Route: input.LaunchUrl ? appRoute(input.LaunchUrl) : null, Sound: input.Sound, CircularLogo: input.CircularLogo,
    Attribution: input.Attribution, Survey: survey, Progress: progress }
}

function jumpItems(input) {
  if (!Array.isArray(input) || input.length > 12) return null
  const result = []
  for (const entry of input) {
    if (!isRecord(entry) || !isText(entry.Title, 100) || !entry.Title.trim() ||
        (entry.Description !== undefined && !isText(entry.Description, 200))) return null
    const route = appRoute(entry.Route)
    if (!route || !/^#\/[A-Za-z0-9/_-]+$/.test(route)) return null
    result.push({ Title: entry.Title, Description: entry.Description, Route: route })
  }
  return result
}

const escapeXml = input => String(input ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
  .replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c])

const notificationSounds = Object.freeze({
  Default: 'Default', IM: 'IM', Reminder: 'Reminder', SMS: 'SMS', Alarm: 'Looping.Alarm', Call: 'Looping.Call',
})

function buildNotificationXml(data, { logo, hero } = {}) {
  const source = data.Route ? 'galleryRoute=' + encodeURIComponent(data.Route) : ''
  const title = `<text>${escapeXml(data.Title)}</text>`
  const body = data.Body ? `<text>${escapeXml(data.Body)}</text>` : ''
  const logoImage = logo ? `<image placement="appLogoOverride"${data.CircularLogo ? ' hint-crop="circle"' : ''} src="${escapeXml(logo)}"/>` : ''
  const heroImage = hero ? `<image placement="hero" src="${escapeXml(hero)}"/>` : ''
  const attribution = data.Attribution ? `<text placement="attribution">${escapeXml(data.Attribution)}</text>` : ''
  const progress = data.Progress ? `<progress title="${escapeXml(data.Progress.Title)}" value="${data.Progress.Value}" status="${escapeXml(data.Progress.Status)}"${data.Progress.ValueText !== undefined ? ` valueStringOverride="${escapeXml(data.Progress.ValueText)}"` : ''}/>` : ''
  const actions = data.Survey ? `<actions><input id="satisfaction" type="selection" defaultInput="3">${data.Survey.Ratings.map((label, i) => `<selection id="${i + 1}" content="${escapeXml(label)}"/>`).join('')}</input><input id="comment" type="text" placeHolderContent="${escapeXml(data.Survey.Placeholder)}"/><action content="${escapeXml(data.Survey.Submit)}" arguments="galleryAction=submit-survey" activationType="foreground"/></actions>` : ''
  const audio = data.Sound ? `<audio src="ms-winsoundevent:Notification.${notificationSounds[data.Sound]}"/>` : ''
  return `<toast${source ? ` launch="${escapeXml(source)}"` : ''}><visual><binding template="ToastGeneric">${title}${body}${logoImage}${heroImage}${attribution}${progress}</binding></visual>${actions}${audio}</toast>`
}

function parseNotificationActivation(details) {
  if (!isRecord(details) || !isText(details.arguments, 800)) return null
  const args = new URLSearchParams(details.arguments)
  if (args.get('galleryAction') === 'submit-survey') {
    const rating = details.userInputs?.satisfaction
    if (!isText(rating, 1) || !/^[1-5]$/.test(rating)) return null
    const comment = typeof details.userInputs?.comment === 'string'
      ? details.userInputs.comment.slice(0, 500) : ''
    return { Route: '#/appnotification', Survey: { Rating: Number(rating), Comment: comment } }
  }
  const route = appRoute(args.get('galleryRoute'))
  return route ? { Route: route } : null
}

module.exports = { APP_URL, appRoute, sampleDocument, samplePopup, standardSampleCaption, startupCenterOffset, waitForStartupFrame, assetPath, notificationPayload, buildNotificationXml, parseNotificationActivation, jumpItems, escapeXml }
