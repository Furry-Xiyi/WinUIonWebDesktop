param([ValidateSet('x64','arm64')][string]$Arch='x64')
$ErrorActionPreference='Stop'
$root=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$target=Join-Path $root "native/bin/win32-$Arch"
$source=Join-Path $root 'native/thin-acrylic.cpp'
$dll=Join-Path $target 'desktop-acrylic-brush.dll'
if ((Test-Path $dll) -and (Get-Item $dll).LastWriteTimeUtc -ge (Get-Item $source).LastWriteTimeUtc) { return }
$locator=Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio/Installer/vswhere.exe'
$vs=& $locator -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath | Select-Object -First 1
if(!$vs){throw 'MSVC Desktop development tools were not found.'}
Import-Module (Join-Path $vs 'Common7/Tools/Microsoft.VisualStudio.DevShell.dll')
Enter-VsDevShell -VsInstallPath $vs -SkipAutomaticLocation -DevCmdArguments "-arch=$Arch -host_arch=x64"
[IO.Directory]::CreateDirectory($target) | Out-Null
Push-Location $target
try {
  & cl.exe /nologo /LD /O2 /MT /std:c++20 /EHsc /W4 "/I${env:WindowsSdkDir}Include/${env:WindowsSDKVersion}cppwinrt" $source /link /NOLOGO /OUT:desktop-acrylic-brush.dll RuntimeObject.lib WindowsApp.lib CoreMessaging.lib Dwmapi.lib User32.lib
  if($LASTEXITCODE){throw 'Windows Thin Acrylic helper compilation failed.'}
} finally {Pop-Location}
