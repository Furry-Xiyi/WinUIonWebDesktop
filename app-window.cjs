const titleBarModes = new Set(['titlebar-colors', 'titlebar-extend', 'titlebar-theme'])
const titleBarColorKeys = [
  'BackgroundColor','ForegroundColor','ButtonBackgroundColor','ButtonForegroundColor',
  'ButtonHoverBackgroundColor','ButtonHoverForegroundColor','InactiveBackgroundColor','InactiveForegroundColor',
  'ButtonInactiveBackgroundColor','ButtonInactiveForegroundColor','ButtonPressedBackgroundColor','ButtonPressedForegroundColor',
]
const isTitleBarSample = sample => titleBarModes.has(sample.Mode)

// Electron's real caption controls provide normal colors and height only.
function getTitleBarPresentation(sample, focused, systemDark) {
  const colors = sample.Mode === 'titlebar-colors' ? sample.Colors : null
  const dark = sample.PreferredTheme === 'Dark' ||
    (sample.PreferredTheme !== 'Light' && systemDark)
  const expanded = sample.Mode === 'titlebar-extend' && sample.ExtendsContentIntoTitleBar
  const height = expanded && sample.PreferredHeightOption === 'Tall' ? 48 : 32
  const themeBackground = dark ? '#202020' : '#F3F3F3'
  const themeForeground = dark ? '#FFFFFF' : '#1A1A1A'
  return {
    Caption: {
      height, color: colors?.ButtonBackgroundColor ?? (expanded ? '#00000000' : themeBackground),
      symbolColor: colors?.ButtonForegroundColor ?? themeForeground,
    },
    BarHeight: height,
    BarBackground: colors ? colors[focused ? 'BackgroundColor' : 'InactiveBackgroundColor']
      : expanded ? 'Transparent' : themeBackground,
    BarForeground: colors ? colors[focused ? 'ForegroundColor' : 'InactiveForegroundColor'] : themeForeground,
    ContentInset: expanded ? 0 : height,
    ShowLabel: !expanded,
  }
}

const modes = new Set(['custom','center','overlapped','limits','modal','fullscreen','compact'])
// Native host capabilities, not UI imitations. Wayland delegates placement to its compositor.
function supportedAppWindowModes(platform = process.platform, session = process.env.XDG_SESSION_TYPE) {
  if (platform === 'win32') return [...modes, ...titleBarModes]
  if (platform === 'darwin') return ['custom','center','limits','modal','fullscreen','compact']
  if (platform === 'linux') return session === 'x11'
    ? ['custom','center','limits','modal','fullscreen','compact']
    : ['center','limits','modal','fullscreen']
  return []
}
const integer = (n, min, max) => Number.isInteger(n) && n >= min && n <= max
const text = (s, max) => typeof s === 'string' && s.length > 0 && s.length <= max && !/[\u0000-\u001f]/.test(s)
const parseSample = p => {
  if (!p || !(modes.has(p.Mode) || titleBarModes.has(p.Mode)) || !text(p.Title, 150) || !text(p.Body, 350) || !text(p.Close, 45) || !['zh-CN','en-US'].includes(p.Locale)) return null
  const { Mode, Title, Body, Close, Locale } = p
  const sample = { Mode, Title, Body, Close, Locale }
  if (Mode === 'titlebar-colors') {
    if (!p.Colors || !titleBarColorKeys.every(key => typeof p.Colors[key] === 'string' && /^#[0-9a-f]{6}$/i.test(p.Colors[key]))) return null
    sample.Colors = Object.fromEntries(titleBarColorKeys.map(key => [key, p.Colors[key]]))
  }
  if (Mode === 'titlebar-extend') {
    if (typeof p.ExtendsContentIntoTitleBar !== 'boolean' || !['Standard','Tall','Collapsed'].includes(p.PreferredHeightOption)) return null
    sample.ExtendsContentIntoTitleBar = p.ExtendsContentIntoTitleBar
    sample.PreferredHeightOption = p.PreferredHeightOption
  }
  if (Mode === 'titlebar-theme') {
    if (!['Legacy','UseDefaultAppMode','Light','Dark'].includes(p.PreferredTheme)) return null
    sample.PreferredTheme = p.PreferredTheme
  }
  if (Mode === 'custom') {
    if (!integer(p.Width,200,1000) || !integer(p.Height,200,700) || !integer(p.X,0,800) || !integer(p.Y,0,300)) return null
    Object.assign(sample, { Width:p.Width, Height:p.Height, X:p.X, Y:p.Y })
  }
  if (Mode === 'overlapped') {
    for (const key of ['AlwaysOnTop','Maximizable','Minimizable','Resizable','Border','TitleBar']) {
      if (typeof p[key] !== 'boolean') return null
      sample[key] = p[key]
    }
    if (sample.TitleBar && !sample.Border) return null
  }
  if (Mode === 'limits') {
    for (const key of ['MinWidth','MinHeight','MaxWidth','MaxHeight']) {
      if (!integer(p[key],200,1600)) return null
      sample[key] = p[key]
    }
    if (sample.MinWidth > sample.MaxWidth || sample.MinHeight > sample.MaxHeight) return null
  }
  if (Mode === 'compact') {
    if (!['Small','Medium','Large'].includes(p.Size)) return null
    sample.Size = p.Size
  }
  return sample
}

function buildWindowOptions(sample, workArea, parent, icon, smoke) {
  const {x,y,width,height} = workArea
  const center = (w,h) => ({width:w,height:h,x:x+Math.round((width-w)/2),y:y+Math.round((height-h)/2)})
  const result = { ...center(Math.min(620,width),Math.min(400,height)), title:sample.Title, icon, show:false, autoHideMenuBar:true,
    ...(smoke ? { opacity:0 } : {}),
    webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:!smoke} }
  if (isTitleBarSample(sample)) Object.assign(result, center(Math.min(600,width),Math.min(400,height)))
  if (sample.Mode === 'custom') Object.assign(result, {
    width:Math.min(sample.Width,width),height:Math.min(sample.Height,height),
    x:x+Math.min(sample.X,Math.max(0,width-Math.min(sample.Width,width))),
    y:y+Math.min(sample.Y,Math.max(0,height-Math.min(sample.Height,height))),
  })
  if (sample.Mode === 'overlapped') Object.assign(result, {
    frame:true, titleBarStyle:'default',
    alwaysOnTop:sample.AlwaysOnTop,maximizable:sample.Maximizable,minimizable:sample.Minimizable,resizable:sample.Resizable,
  })
  if (sample.Mode === 'limits') {
    const minWidth=Math.min(sample.MinWidth,width), minHeight=Math.min(sample.MinHeight,height)
    const maxWidth=Math.min(sample.MaxWidth,width), maxHeight=Math.min(sample.MaxHeight,height)
    Object.assign(result,center(Math.min(maxWidth,Math.max(minWidth,620)),Math.min(maxHeight,Math.max(minHeight,400))),
      {minWidth,minHeight,maxWidth,maxHeight,maximizable:false})
  }
  if (sample.Mode === 'modal') Object.assign(result,{parent,modal:true,minimizable:false,maximizable:false})
  if (sample.Mode === 'fullscreen') Object.assign(result,{frame:false,fullscreen:true})
  if (sample.Mode === 'compact') {
    const factor={Small:.05,Medium:.15,Large:.25}[sample.Size]
    const w=Math.min(width,Math.max(320,Math.round(Math.sqrt(width*height*factor*16/9))))
    const h=Math.min(height,Math.round(w*9/16))
    Object.assign(result,{x:x+Math.max(0,width-w-16),y:y+Math.max(0,height-h-16),width:w,height:h,alwaysOnTop:true,maximizable:false,minimizable:false,skipTaskbar:true})
  }
  return result
}

/** BrowserWindow's frame option is creation-only. Update just the sample HWND's
 * non-client style in place; keep the same WebContents, window handle and Mica. */
function loadFrameAdapter() {
  if (process.platform !== 'win32') return null
  try {
    const koffi = require('koffi')
    const user = koffi.load('user32.dll')
    const dwm = koffi.load('dwmapi.dll')
    const get = user.func('long __stdcall GetWindowLongW(void *hwnd, int index)')
    const set = user.func('long __stdcall SetWindowLongW(void *hwnd, int index, long style)')
    const position = user.func('int __stdcall SetWindowPos(void *hwnd, void *after, int x, int y, int cx, int cy, unsigned int flags)')
    const attributes = dwm.func('int __stdcall DwmSetWindowAttribute(void *hwnd, unsigned int attr, void *value, unsigned int size)')
    const caption = 0x00c00000, border = 0x00800000, styleIndex = -16
    const handle = window => {
      const bytes = window.getNativeWindowHandle()
      return bytes.length === 8 ? bytes.readBigUInt64LE() : BigInt(bytes.readUInt32LE())
    }
    return {
      apply(window, showBorder, showTitleBar) {
        const hwnd = handle(window)
        const previous = get(hwnd, styleIndex)
        const next = (previous & ~caption) | (showTitleBar ? caption : showBorder ? border : 0)
        if (next !== previous) set(hwnd, styleIndex, next)
        const color = Buffer.alloc(4)
        color.writeUInt32LE(showBorder ? 0xffffffff : 0xfffffffe)
        attributes(hwnd, 34, color, 4) // default border / DWMWA_COLOR_NONE.
        const ok = position(hwnd, null, 0, 0, 0, 0, 0x37) // FRAMECHANGED | NOACTIVATE | NOZORDER | NOMOVE | NOSIZE.
        return Boolean(ok) && (get(hwnd, styleIndex) & caption) === (next & caption)
      },
      get(window) { return get(handle(window), styleIndex) & caption },
    }
  } catch { return null }
}

function fits(min, max, value) { return Math.max(min, Math.min(max, value)) }
function updateLiveWindow(window, current, sample, workArea, frame) {
  const candidate = buildWindowOptions(sample, workArea, null, undefined, false)
  switch (sample.Mode) {
    case 'custom': {
      if (sample.Title !== current.Title) window.setTitle(sample.Title)
      const bounds = window.getNormalBounds()
      if (sample.Width !== current.Width) bounds.width = candidate.width
      if (sample.Height !== current.Height) bounds.height = candidate.height
      if (sample.X !== current.X) bounds.x = candidate.x
      if (sample.Y !== current.Y) bounds.y = candidate.y
      if ((!window.isMaximized() && !window.isMinimized()) &&
          ['Width','Height','X','Y'].some(key => sample[key] !== current[key])) window.setBounds(bounds)
      break
    }
    case 'overlapped': {
      if (window.isMaximized() && !sample.Maximizable) window.unmaximize()
      if (sample.AlwaysOnTop !== current.AlwaysOnTop) window.setAlwaysOnTop(sample.AlwaysOnTop)
      if (sample.Resizable !== current.Resizable) window.setResizable(sample.Resizable)
      if (sample.Maximizable !== current.Maximizable) window.setMaximizable(sample.Maximizable)
      if (sample.Minimizable !== current.Minimizable) window.setMinimizable(sample.Minimizable)
      if (['Border','TitleBar','Resizable','Maximizable','Minimizable'].some(key => sample[key] !== current[key])) {
        if (!frame?.apply(window, sample.Border, sample.TitleBar)) return false
      }
      break
    }
    case 'limits': {
      const bounds = window.getBounds()
      window.setMaximumSize(0,0)
      window.setMinimumSize(candidate.minWidth,candidate.minHeight)
      window.setMaximumSize(candidate.maxWidth,candidate.maxHeight)
      window.setBounds({ ...bounds,
        width: fits(candidate.minWidth,candidate.maxWidth,bounds.width),
        height: fits(candidate.minHeight,candidate.maxHeight,bounds.height) })
      break
    }
    case 'compact':
      if (sample.Size !== current.Size) {
        const {x,y,width,height} = candidate
        window.setBounds({x,y,width,height})
      }
      break
  }
  return true
}
module.exports = { supportedAppWindowModes, parseSample, buildWindowOptions, updateLiveWindow, loadFrameAdapter, isTitleBarSample, getTitleBarPresentation }
