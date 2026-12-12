param([ValidateSet('x64','arm64')][string]$Arch = $(if($env:PROCESSOR_ARCHITECTURE -eq 'ARM64'){'arm64'}else{'x64'}))
$ErrorActionPreference='Stop'
$project=(Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$source=Join-Path $project 'native/snap-caption.cpp'
$target=Join-Path $project ('native/bin/win32-'+$Arch)
[IO.Directory]::CreateDirectory($target) | Out-Null
$dll=Join-Path $target 'snap-caption.dll'
$badgeSource=Join-Path $project 'native/taskbar-badge.cpp'
$badgeDll=Join-Path $target 'taskbar-badge.dll'
function NeedsBuild($output, $sourceFile) {
  return !(Test-Path -LiteralPath $output) -or (Get-Item -LiteralPath $output).LastWriteTimeUtc -lt (Get-Item -LiteralPath $sourceFile).LastWriteTimeUtc
}
$buildSnap=NeedsBuild $dll $source
$buildBadge=NeedsBuild $badgeDll $badgeSource
if (!$buildSnap -and !$buildBadge) { return }
$locator=Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio/Installer/vswhere.exe'
if(!(Test-Path -LiteralPath $locator)){throw 'Install the Visual Studio Desktop development with C++ workload to build the Windows Snap helper.'}
$vs= & $locator -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath | Select-Object -First 1
if(!$vs){throw 'MSVC Desktop development tools were not found.'}
Import-Module (Join-Path $vs 'Common7/Tools/Microsoft.VisualStudio.DevShell.dll')
Enter-VsDevShell -VsInstallPath $vs -SkipAutomaticLocation -DevCmdArguments "-arch=$Arch -host_arch=x64"
Push-Location -LiteralPath $target
try {
  if ($buildSnap) {
    & cl.exe /nologo /LD /O2 /MT /W4 $source /link /NOLOGO /OUT:snap-caption.dll User32.lib Comctl32.lib Dwmapi.lib
    if($LASTEXITCODE -ne 0){throw 'Windows Snap helper compilation failed.'}
  }
  if ($buildBadge) {
    & cl.exe /nologo /LD /O2 /MT /std:c++20 /EHsc /W4 "/I${env:WindowsSdkDir}Include/${env:WindowsSDKVersion}cppwinrt" $badgeSource /link /NOLOGO /OUT:taskbar-badge.dll RuntimeObject.lib WindowsApp.lib
    if($LASTEXITCODE -ne 0){throw 'Windows taskbar badge helper compilation failed.'}
  }
} finally {Pop-Location}
