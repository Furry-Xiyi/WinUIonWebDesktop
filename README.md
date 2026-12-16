# WinUI on Web Gallery 桌面版

这个 Electron 项目只加载旁边的 `WinUIonWebGallery/dist`，不修改也不打包控件源代码。运行时用本地 `gallery://app/WinUIonWeb/`，不需要 Vite 服务器。示例中来自 Microsoft 等站点的远程图片和链接仍需要联网。

[控件库](https://github.com/Furry-Xiyi/WinUIonWeb) · [示例库源码](https://github.com/Furry-Xiyi/WinUIonWeb-Gallery) · [在线示例库](https://furry-xiyi.github.io/WinUIonWeb-Gallery/)

## 构建和启动

把控件库、示例库和桌面壳分别检出为同一父目录下的 `WinUIonWeb`、`WinUIonWebGallery`、`WinUIonWebDesktop`，再在桌面壳目录执行：

```sh
npm --prefix ../WinUIonWeb ci
npm --prefix ../WinUIonWebGallery run pack:controls
npm --prefix ../WinUIonWebGallery install "winuionweb@file:../WinUIonWeb/artifacts/winuionweb.tgz" --force
npm --prefix ../WinUIonWebGallery run build
npm ci
npm test
npm start
```

Windows 上运行 `npm run make:win -- -CertificatePath "<签名 PFX 路径>"`。`npm run package` 和 `npm run make:msix` 使用同一打包流程，会先重新构建 Gallery。`release/` 只保留最新版 Setup.exe 和 MSIX；解包目录只在构建期间临时使用。macOS 用 `npm run make:mac`，Linux 用 `npm run make:linux`。产物不会自动发布。

## 桌面能力

Gallery 复用自身的 TitleBar。Windows 使用 Gallery 绘制的窗口按钮，Linux 使用系统窗口按钮，macOS 保留左侧红黄绿按钮。搜索、返回和菜单按钮不属于可拖区域。

- 桌面应用的通知由 Electron 主进程交给本机系统。Windows 建议用 NSIS 安装后从开始菜单启动，便于系统识别应用身份；macOS 通知要求代码签名。Linux 要有桌面通知服务。
- Windows 的通知走系统通知中心；MSIX 版的数字、状态符号和清除操作走 Windows 原生任务栏徽章。NSIS 和免安装版没有包标识，不用覆盖图标模拟徽章。macOS/Linux 使用各平台提供的应用图标徽章。
- Windows 打包版支持任务栏 Jump List 的 Tasks 节；不支持从网页调用任意系统命令。`SetJumpList([])` 清除应用自己的任务列表。
- TypeScript 契约见 `index.d.ts`。渲染进程非 Node、启用沙盒与上下文隔离；预加载只暴露固定方法，不暴露原始 IPC。

官方参考：[Electron 系统通知](https://www.electronjs.org/docs/latest/tutorial/notifications)、[Windows 任务栏](https://www.electronjs.org/docs/latest/tutorial/windows-taskbar)。

## VS Code 一键调试

用 VS Code 打开 `WinUIonWebDesktop` 这个文件夹。在“运行和调试”中选 **一键调试 · Electron 桌面壳**，按 F5。它会自动重新构建旁边的 Gallery 到 `renderer-debug/`，用独立的调试用户数据启动 Electron，并自动连接主进程和 Gallery 页面。正常打包不包含调试产物及源码映射。

- 在 `main.cjs` 下断点调试通知、徽章、窗口等宿主逻辑；在隔壁 `WinUIonWebGallery/src` 下断点调试 Vue/TypeScript。调试页如果已加载，刷新一次可重新跑初始化代码。
- 第一次仍需要分别安装桌面与 Gallery 的依赖；已经安装时 F5 不会跑 npm 安装，也不需要另外启动 Vite。如果 VS Code 的终端找不到 npm，把 Node.js 所在目录加入 PATH 后重新打开 VS Code。
- 调试用的页面检查端口只监听本机；如果 9222 被占用，先关闭旧调试会话。

Windows 上不装 VS Code 也能双击 `Debug.cmd`，它会自动构建并打开带 DevTools 的壳；可另外附加到本机 `9229` 调试主进程。

Windows 11 22H2 及以上使用 DWM Mica 作为窗口背景，网页主体保留 Gallery 的主题层。旧版 Windows 与其他平台保持原来的背景。

Windows 标题栏三个按钮由 Gallery 绘制，直接调用 Electron 窗口命令，不再依赖原生覆盖层的鼠标分发。Windows 11 的桌面壳会把自绘最大化按钮的悬停交给系统，显示原生贴靠菜单；点击仍调用同一个 Gallery 最大化／还原命令。Windows 打包时 `npm run make:win` 会用 Visual Studio C++ 工具编译贴靠模块；本地调试可先跑 `npm run build:snap`。未构建模块、旧版 Windows 或系统关闭贴靠时，按钮仍可点击。

## Windows 原生任务栏徽章

Windows 安装包和 MSIX 从同一份构建产物生成。MSIX 使用指定的 PFX 签名，打包脚本不修改证书信任。安装后从开始菜单启动；显示名称随系统语言选择中文「WinUI on Web 示例库」或英文「WinUI on Web Gallery」。

MSIX 中的原生适配层用 Windows 的 `BadgeUpdateManager` 发送数字、系统状态和清除操作，实际外观由任务栏决定。此接口没有独立圆点类型；可选择原生的 Activity 状态，网页/PWA 及 macOS 的圆点行为不变。

## Windows Gallery backdrop samples

On Windows 11 22H2 or newer, the window samples can use DWM Mica, Mica Alt
(tabbed), Desktop Acrylic, or none. Base and Thin Acrylic show WinUI's noise
asset at 2% opacity only while effects are allowed.

Thin Acrylic uses a separate Windows Composition layer rather than calling
the unsupported Electron material name. It samples the native host backdrop
and applies WinUI's 30px Gaussian blur and a luminosity blend. Its light-tone color starts from the Windows App SDK Thin controller (#D3D3D3, zero tint). Both light and dark use a lower luminosity mix than Base. This is a
custom implementation, not the Windows App SDK controller. If the Windows
compositor cannot create its effect, the sample keeps its fallback color.

The in-page SystemBackdropElement sample uses an independent Windows
Composition sprite clipped to its own rounded bounds and scroll viewport.
Desktop Acrylic and Thin sample the actual desktop behind the HWND; Mica and
Mica Alt use the system compositor's blurred-wallpaper source with app
tint profiles. Only the existing background fills have a precisely placed
cutout, so page controls and main window material are preserved. This is the
desktop shell implementation, not a projection of WinUI's XAML control.
Unsupported compositors and web browsers use the fallback color. The color
gallery's small color swatches remain local previews.

Only the validated Gallery main document or SystemBackdrops sample may set
the native window material. Only the verified SystemBackdropElement page may
move its single native region. No raw handles or generic IPC are exposed.

### Material layers and color ownership

A regular XAML `Background` remains a fill brush: solid, gradient, or Acrylic
inside the page (e.g. `AcrylicInAppFillColorBaseBrush`). A host system backdrop
is a separate layer. Mica/Mica Alt use DWM's wallpaper material, not a solid
brush or Acrylic effect. Desktop Acrylic Base and Thin use the controls
package's `getDesktopAcrylicBrushProfile` for tint, luminosity, and solid
fallback. The Windows compositor combines host blur, luminosity and tint;
the 2% WinUI texture is a final overlay, never a second color brush.

### Local Windows MSIX refresh
For completed Gallery or desktop changes on the development PC, rebuild the
Gallery, stage it into the desktop host, package a signed MSIX, and install the
new revision. A fresh web build or portable folder does not update Start menu
launches. Keep the same installed MSIX package identity and signing publisher
and use a newer revision for an in-place update that retains app settings.
Verify the installed version and its renderer before reporting it updated.
If an uninstall is necessary, scope it to the old Gallery MSIX and protect app
data first; leave unrelated apps and the independent desktop shortcut alone.

## 许可证

桌面壳自有代码采用 [MIT](LICENSE)。Electron 及其他依赖保留各自的许可证；打包时嵌入的 Gallery 资源见[示例库的第三方声明](https://github.com/Furry-Xiyi/WinUIonWeb-Gallery/blob/master/THIRD_PARTY_NOTICES.md)。

## Desktop backdrops

WinUI on Web exposes the Window.SystemBackdrop declaration for Gallery and other hosts.
On Windows 11, Electron passes Mica and Desktop Acrylic to DWM. On macOS
and GNOME/Ubuntu, the host can supply the current wallpaper to the library's
Mica compositor. The renderer receives a bounded image and viewport geometry
over trusted, main-frame-only IPC, not filesystem access or a screen capture.
Unsupported wallpaper types and desktop environments use the solid fallback.

Desktop Acrylic needs real behind-window blur. On macOS the host uses
AppKit vibrancy through Electron; on KDE X11 it requires an active KWin Blur
effect and xprop. The library's Acrylic brush paints the tint and noise over
that blur. GNOME Wayland, unsupported compositors, and ordinary browsers
do not advertise Desktop Acrylic and use the opaque fallback instead.

The same Window.SystemBackdrop XAML property can declare either material:

    <Window.SystemBackdrop><MicaBackdrop Kind="Base" /></Window.SystemBackdrop>
    <Window.SystemBackdrop><DesktopAcrylicBackdrop /></Window.SystemBackdrop>

Use only one property declaration per Window.
