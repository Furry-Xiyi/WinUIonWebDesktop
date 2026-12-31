const path = require('node:path')
const fs = require('node:fs')
const { createHash } = require('node:crypto')
const { pathToFileURL } = require('node:url')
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

const notificationIdentifier = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(value) &&
  !['__proto__', 'constructor', 'prototype'].includes(value)
function notificationControls(input) {
  if (input.Actions === undefined && input.Inputs === undefined) return {}
  // Keep the existing typed survey mutually exclusive with the general controls.
  if (input.Survey !== undefined || !Array.isArray(input.Actions) || input.Actions.length < 1 || input.Actions.length > 5 ||
      (input.Inputs !== undefined && (!Array.isArray(input.Inputs) || input.Inputs.length > 5))) return null
  const inputs = [], actions = [], inputIds = new Set(), actionIds = new Set()
  for (const item of input.Inputs ?? []) {
    if (!isRecord(item) || !notificationIdentifier(item.Id) || inputIds.has(item.Id) ||
        (item.Title !== undefined && !isText(item.Title, 100))) return null
    inputIds.add(item.Id)
    if (item.Type === 'Text') {
      if ((item.Placeholder !== undefined && !isText(item.Placeholder, 180)) ||
          (item.DefaultValue !== undefined && !isText(item.DefaultValue, 500))) return null
      inputs.push({ Id:item.Id, Type:item.Type, Title:item.Title, Placeholder:item.Placeholder, DefaultValue:item.DefaultValue })
    } else if (item.Type === 'Selection') {
      if (!Array.isArray(item.Items) || item.Items.length < 1 || item.Items.length > 5) return null
      const ids = new Set(), items = []
      for (const choice of item.Items) {
        if (!isRecord(choice) || !notificationIdentifier(choice.Id) || ids.has(choice.Id) || !isText(choice.Text, 100) || !choice.Text.trim()) return null
        ids.add(choice.Id); items.push({ Id:choice.Id, Text:choice.Text })
      }
      if (item.DefaultValue !== undefined && !ids.has(item.DefaultValue)) return null
      inputs.push({ Id:item.Id, Type:item.Type, Title:item.Title, Items:items, DefaultValue:item.DefaultValue })
    } else return null
  }
  for (const item of input.Actions) {
    if (!isRecord(item) || !notificationIdentifier(item.Id) || actionIds.has(item.Id) || !isText(item.Text, 100) || !item.Text.trim() ||
        (item.Placement !== undefined && !['Button','ContextMenu'].includes(item.Placement)) ||
        (item.Style !== undefined && !['Default','Success','Critical'].includes(item.Style)) ||
        (item.InputId !== undefined && !inputIds.has(item.InputId)) ||
        (item.Icon !== undefined && !isText(item.Icon, 1200)) ||
        (item.Placement === 'ContextMenu' && (item.InputId !== undefined || item.Icon !== undefined || (item.Style !== undefined && item.Style !== 'Default')))) return null
    actionIds.add(item.Id)
    actions.push({ Id:item.Id, Text:item.Text, Placement:item.Placement ?? 'Button', Style:item.Style ?? 'Default', InputId:item.InputId, Icon:item.Icon })
  }
  // The shell needs a visible submission action for the inputs.
  if (inputs.length && !actions.some(item => item.Placement === 'Button')) return null
  return { Actions:actions, Inputs:inputs }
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
        !item.Status.trim() || (item.Value !== 'Indeterminate' && (!Number.isFinite(item.Value) || item.Value < 0 || item.Value > 1)) ||
        (item.ValueText !== undefined && !isText(item.ValueText, 100))) return null
    progress = { Title: item.Title, Value: item.Value, Status: item.Status, ValueText: item.ValueText }
  }
  const controls = notificationControls(input)
  if (!controls) return null
  return { Title: input.Title, Body: input.Body, Icon: input.Icon, Image: input.Image, Tag: input.Tag,
    Route: input.LaunchUrl ? appRoute(input.LaunchUrl) : null, Sound: input.Sound, CircularLogo: input.CircularLogo,
    Attribution: input.Attribution, Survey: survey, Progress: progress, ...controls }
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

function notificationActionArguments(data, action) {
  const args = new URLSearchParams({ galleryAction:'control', galleryActionId:action.Id, galleryRoute:data.Route ?? '#/appnotification' })
  if (data.Tag !== undefined) args.set('galleryTag', data.Tag)
  // Constrain activations, including after a cold launch, to the IDs and choice
  // values actually present in the native notification. Never carry labels or
  // user text in the activation arguments.
  args.set('galleryInputSpec', (data.Inputs ?? []).map(item => item.Type === 'Text' ? item.Id : [item.Id, ...item.Items.map(choice => choice.Id)].join(':')).join(','))
  return args.toString()
}

function genericNotificationXml(data, actionIcons) {
  if (!data.Actions?.length) return ''
  const attr = (name, value) => value !== undefined ? ` ${name}="${escapeXml(value)}"` : ''
  const inputs = (data.Inputs ?? []).map(item => {
    const attributes = `id="${escapeXml(item.Id)}" type="${item.Type === 'Text' ? 'text' : 'selection'}"${attr('title',item.Title)}${attr('defaultInput',item.DefaultValue)}`
    if (item.Type === 'Text') return `<input ${attributes}${attr('placeHolderContent',item.Placeholder)}/>`
    return `<input ${attributes}>${item.Items.map(choice => `<selection id="${escapeXml(choice.Id)}" content="${escapeXml(choice.Text)}"/>`).join('')}</input>`
  }).join('')
  const actions = data.Actions.map(item => `<action content="${escapeXml(item.Text)}" arguments="${escapeXml(notificationActionArguments(data,item))}" activationType="foreground"${attr('placement',item.Placement === 'ContextMenu' ? 'contextMenu' : undefined)}${attr('hint-inputId',item.InputId)}${attr('hint-buttonStyle',item.Style !== 'Default' ? item.Style : undefined)}${attr('imageUri',actionIcons?.get(item.Id))}/>`).join('')
  return `<actions>${inputs}${actions}</actions>`
}

function buildNotificationXml(data, { logo, hero, actionIcons } = {}) {
  const route = data.Route ?? (data.Actions?.length ? '#/appnotification' : null)
  const source = route ? 'galleryRoute=' + encodeURIComponent(route) : ''
  const title = `<text>${escapeXml(data.Title)}</text>`
  const body = data.Body ? `<text>${escapeXml(data.Body)}</text>` : ''
  const logoImage = logo ? `<image placement="appLogoOverride"${data.CircularLogo ? ' hint-crop="circle"' : ''} src="${escapeXml(logo)}"/>` : ''
  const heroImage = hero ? `<image placement="hero" src="${escapeXml(hero)}"/>` : ''
  const attribution = data.Attribution ? `<text placement="attribution">${escapeXml(data.Attribution)}</text>` : ''
  const progress = data.Progress ? `<progress title="${escapeXml(data.Progress.Title)}" value="${data.Progress.Value === 'Indeterminate' ? 'indeterminate' : data.Progress.Value}" status="${escapeXml(data.Progress.Status)}"${data.Progress.ValueText !== undefined ? ` valueStringOverride="${escapeXml(data.Progress.ValueText)}"` : ''}/>` : ''
  const actions = data.Survey ? `<actions><input id="satisfaction" type="selection" defaultInput="3">${data.Survey.Ratings.map((label, i) => `<selection id="${i + 1}" content="${escapeXml(label)}"/>`).join('')}</input><input id="comment" type="text" placeHolderContent="${escapeXml(data.Survey.Placeholder)}"/><action content="${escapeXml(data.Survey.Submit)}" arguments="galleryAction=submit-survey" activationType="foreground"/></actions>` : genericNotificationXml(data, actionIcons)
  const audio = data.Sound ? `<audio src="ms-winsoundevent:Notification.${notificationSounds[data.Sound]}"/>` : ''
  const buttonStyle = data.Actions?.some(item => item.Style !== 'Default') ? ' useButtonStyle="true"' : ''
  return `<toast${source ? ` launch="${escapeXml(source)}"` : ''}${buttonStyle}><visual><binding template="ToastGeneric">${title}${body}${logoImage}${heroImage}${attribution}${progress}</binding></visual>${actions}${audio}</toast>`
}

// The renderer already ships these assets. Electron can read virtual ASAR
// paths, but the Windows shell cannot read a protected MSIX WindowsApps path.
// Materialize a real, user-readable copy for the notification service.
function notificationImageFile(directory, src) {
  if (!src) return undefined
  const target = assetPath(directory, src)
  if (!target || !/\.(png|jpe?g|ico)$/i.test(target) || !fs.existsSync(target)) return undefined
  return target
}
function windowsToastImageUri(target, cacheDirectory) {
  if (!target || !cacheDirectory || !/\.(png|jpe?g|ico)$/i.test(target)) return undefined
  try {
    // fs.readFileSync also reads embedded ASAR files, without relying on the
    // package builder to place every possible image in app.asar.unpacked.
    const bytes = fs.readFileSync(target)
    if (!bytes.length) return undefined
    const hash = createHash('sha256').update(bytes).digest('hex')
    fs.mkdirSync(cacheDirectory, { recursive:true })
    const cached = path.join(cacheDirectory, hash + path.extname(target).toLowerCase())
    // Keep cache files available to Notification Center after the app exits;
    // content hashes avoid duplicate files and stale resources after updates.
    if (!fs.existsSync(cached) || !fs.readFileSync(cached).equals(bytes)) fs.writeFileSync(cached, bytes)
    return pathToFileURL(cached).href
  } catch { return undefined }
}
function notificationFeatures(platform, supported, interactive = false, linux = {}) {
  const windows = supported && platform === 'win32' && interactive
  const mac = supported && platform === 'darwin'
  const linuxActions = supported && platform === 'linux' && linux.actions === true
  const actions = windows || mac || linuxActions
  return {
    // macOS UNNotificationAttachment and libnotify's image-data expose a single
    // image (not two independently positioned Windows logo/hero images).
    HeroImage: supported && ['win32', 'darwin', 'linux'].includes(platform),
    Sound: supported && ['win32', 'darwin'].includes(platform),
    Progress: supported && (platform === 'win32' || platform === 'linux' && linux.progress === true),
    IndeterminateProgress: supported && platform === 'win32',
    Controls: windows,
    Actions: actions,
    TextInput: windows || mac,
    SelectionInput: windows,
    ContextMenu: windows,
    MaxActions: actions ? (mac ? 4 : 5) : 0,
  }
}
function notificationControlsSupported(data, features, platform) {
  const actions = data.Actions ?? [], inputs = data.Inputs ?? []
  if ((actions.length && (!features.Actions || actions.length > features.MaxActions)) ||
      inputs.some(item => item.Type === 'Text' ? !features.TextInput : !features.SelectionInput) ||
      actions.some(item => item.Placement === 'ContextMenu' && !features.ContextMenu) ||
      (data.Progress?.Value === 'Indeterminate' && !features.IndeterminateProgress)) return false
  if (platform !== 'win32' && actions.some(item => item.Icon !== undefined || item.Style !== 'Default')) return false
  // Apple exposes one localized system reply action, not a multi-field form.
  if (platform === 'darwin' && inputs.length && (inputs.length !== 1 || actions.length !== 1 ||
      actions[0].InputId !== inputs[0].Id || Boolean(inputs[0].DefaultValue))) return false
  // Linux progress is a daemon-specific output path and has no form/action
  // callback; Electron's ordinary libnotify path handles supported buttons.
  if (platform === 'linux' && data.Progress && (actions.length || inputs.length || data.Image || data.Icon)) return false
  return true
}
const macNotificationSounds = Object.freeze({ IM: 'Ping', Reminder: 'Glass', SMS: 'Pop', Alarm: 'Funk', Call: 'Hero' })
function nativeNotificationOptions(data, { platform, icon, image, logoUri, heroUri, actionIcons }) {
  if (platform === 'win32') {
    if ((data.Icon && !logoUri) || (data.Image && !heroUri) || data.Actions?.some(item => item.Icon && !actionIcons?.get(item.Id))) return null
    return { title: data.Title, body: data.Body ?? '', ...(icon ? {icon} : {}),
      toastXml: buildNotificationXml(data, { logo: logoUri, hero: heroUri, actionIcons }) }
  }
  if ((data.Icon && !icon) || (data.Image && !image)) return null
  // The notification UI already identifies the app; only explicitly supplied
  // rich imagery becomes a content attachment/pixbuf.
  const options = { title: data.Title, body: data.Body ?? '', ...(image || icon ? {icon:image ?? icon} : {}) }
  if (platform === 'darwin') {
    if (data.Tag) options.id = data.Tag
    if (data.Attribution) options.subtitle = data.Attribution
    // Electron accepts named macOS sounds. Default uses the system preference;
    // other choices are equivalents, not copies of the Windows sound files.
    if (data.Sound && data.Sound !== 'Default') options.sound = macNotificationSounds[data.Sound]
  } else if (data.Attribution) options.body = [options.body, data.Attribution].filter(Boolean).join('\n')
  if (data.Actions?.length) {
    const input = platform === 'darwin' && data.Inputs?.[0]
    if (input) {
      options.hasReply = true
      options.replyPlaceholder = input.Placeholder ?? input.Title ?? ''
    } else options.actions = data.Actions.map(item => ({ type:'button', text:item.Text }))
  }
  return options
}
function parseNotificationActivation(details) {
  if (!isRecord(details) || !isText(details.arguments, 8192)) return null
  const args = new URLSearchParams(details.arguments)
  if (args.get('galleryAction') === 'submit-survey') {
    const rating = details.userInputs?.satisfaction
    if (!isText(rating, 1) || !/^[1-5]$/.test(rating)) return null
    const comment = typeof details.userInputs?.comment === 'string'
      ? details.userInputs.comment.slice(0, 500) : ''
    return { Route: '#/appnotification', Survey: { Rating: Number(rating), Comment: comment } }
  }
  if (args.get('galleryAction') === 'control') {
    const allowed = new Set(['galleryAction','galleryActionId','galleryRoute','galleryTag','galleryInputSpec'])
    if ([...args.keys()].some(key => !allowed.has(key) || args.getAll(key).length !== 1)) return null
    const actionId = args.get('galleryActionId'), route = appRoute(args.get('galleryRoute'))
    const tag = args.get('galleryTag'), specification = args.get('galleryInputSpec')
    if (!notificationIdentifier(actionId) || !route || (tag !== null && !isText(tag,160)) || specification === null) return null
    const fields = specification ? specification.split(',').map(field => field.split(':')) : []
    if (fields.length > 5 || fields.some(field => field.length > 6 || new Set(field.slice(1)).size !== field.length-1 || !field.every(notificationIdentifier)) ||
        new Set(fields.map(field => field[0])).size !== fields.length) return null
    const entries = []
    for (const [id,...choices] of fields) {
      if (!isRecord(details.userInputs) || !Object.hasOwn(details.userInputs,id)) continue
      const value = details.userInputs[id]
      if (typeof value !== 'string' || choices.length && !choices.includes(value)) return null
      entries.push([id, value.slice(0,500)])
    }
    return { Route:route, Action:{ ActionId:actionId, Inputs:Object.fromEntries(entries), ...(tag !== null ? {Tag:tag} : {}) } }
  }
  const route = appRoute(args.get('galleryRoute'))
  return route ? { Route: route } : null
}

function localNotificationAction(data, action, userInputs = {}) {
  return action ? parseNotificationActivation({ arguments:notificationActionArguments(data,action), userInputs }) : null
}

module.exports = { APP_URL, appRoute, sampleDocument, samplePopup, standardSampleCaption, startupCenterOffset, waitForStartupFrame, assetPath, notificationPayload, buildNotificationXml, parseNotificationActivation, jumpItems, escapeXml, notificationImageFile, windowsToastImageUri, notificationFeatures, notificationControlsSupported, nativeNotificationOptions, localNotificationAction }
