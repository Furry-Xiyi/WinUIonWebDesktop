param(
  [string]$OutputDirectory = 'release/native-badges',
  [string]$Publisher,
  [ValidateRange(0,65535)][int]$Revision = 1,
  [string]$CertificateThumbprint,
  [string]$CertificatePath,
  [ValidateSet('x64','arm64')][string]$Arch = 'x64',
  [switch]$SkipBuild
)
$ErrorActionPreference='Stop'
$root=(Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$output=[IO.Path]::GetFullPath([IO.Path]::Combine($root,$OutputDirectory))
$release=[IO.Path]::GetFullPath((Join-Path $root 'release'))+[IO.Path]::DirectorySeparatorChar
if (!$output.StartsWith($release,[StringComparison]::OrdinalIgnoreCase)) { throw 'Choose an output directory under release.' }
Push-Location -LiteralPath $root
try {
  if (!$SkipBuild) {
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/build-snap.ps1 -Arch $Arch
    if($LASTEXITCODE){throw 'Native helper build failed.'}
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/build-thin-acrylic.ps1 -Arch $Arch
    if($LASTEXITCODE){throw 'Thin Acrylic helper build failed.'}
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/build-clipboard-options.ps1 -Arch $Arch
    if($LASTEXITCODE){throw "Clipboard options helper build failed."}
    & npm.cmd run stage:gallery
    if($LASTEXITCODE){throw 'Gallery staging failed.'}
    & node.exe node_modules/electron-builder/out/cli/cli.js --win --dir "--$Arch" --publish never "--config.directories.output=$output"
    if($LASTEXITCODE){throw 'Electron packaging failed.'}
  }
  $unpacked=Join-Path $output $(if($Arch -eq 'x64'){'win-unpacked'}else{'win-arm64-unpacked'})
  $meta=Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $root 'package.json') | ConvertFrom-Json
  $name=$meta.build.productName
  $exe="$name.exe"
  if (!(Test-Path -LiteralPath (Join-Path $unpacked $exe)) -or !(Test-Path -LiteralPath (Join-Path $unpacked "resources/native-snap/win32-$Arch/taskbar-badge.dll"))){
    throw 'Desktop executable or native badge helper missing.'
  }
  if($CertificateThumbprint -and $CertificatePath){ throw 'Choose one signing certificate source.' }
  if($CertificatePath){
    $CertificatePath=(Resolve-Path -LiteralPath $CertificatePath).Path
    if (!(Test-Path -LiteralPath $CertificatePath -PathType Leaf)) { throw 'Signing PFX is missing.' }
    $pfxCertificates=[Security.Cryptography.X509Certificates.X509Certificate2Collection]::new()
    $pfxCertificates.Import($CertificatePath,[string]::Empty,[Security.Cryptography.X509Certificates.X509KeyStorageFlags]::EphemeralKeySet)
    $cert=@($pfxCertificates | Where-Object HasPrivateKey)
    if($cert.Count -ne 1){throw 'The PFX must contain exactly one certificate with a private key.'}
    if (!$Publisher){ $Publisher=$cert[0].Subject }
    if ($Publisher -ne $cert[0].Subject) { throw 'MSIX Publisher must equal the signing certificate subject.' }
    foreach($entry in $pfxCertificates){$entry.Dispose()}
  } elseif($CertificateThumbprint){
    $cert=Get-Item -LiteralPath "Cert:/CurrentUser/My/$CertificateThumbprint"
    if (!$cert.HasPrivateKey) { throw 'The specified signing certificate has no private key.' }
    if (!$Publisher){ $Publisher=$cert.Subject }
    if ($Publisher -ne $cert.Subject) { throw 'MSIX Publisher must equal the signing certificate subject.' }
  } elseif (!$Publisher) {
    # The Microsoft unsigned-package publisher marker permits opt-in developer sideloading.
    $Publisher='CN=Furry-Xiyi, OID.2.25.311729368913984317654407730594956997722=1'
  }
  $sdk=(Get-ItemProperty 'HKLM:/SOFTWARE/WOW6432Node/Microsoft/Windows Kits/Installed Roots').KitsRoot10
  $kit=Get-ChildItem -LiteralPath (Join-Path $sdk 'bin') -Directory |
    Where-Object { $_.Name -match '^[0-9]+\.' -and (Test-Path -LiteralPath (Join-Path $_.FullName 'x64/makeappx.exe')) } |
    Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1
  if (!$kit){ throw 'Windows SDK MakeAppx.exe was not found.' }
  $stage=Join-Path $output ('msix-layout-'+[Guid]::NewGuid().ToString('N'))
  [IO.Directory]::CreateDirectory($stage)|Out-Null
  $assets=Join-Path $stage 'assets'
  [IO.Directory]::CreateDirectory($assets)|Out-Null
  Add-Type -AssemblyName System.Drawing
  $source=[Drawing.Image]::FromFile((Join-Path $root 'assets/AppIcon.png'))
  try {
    foreach($size in 44,50,150) {
      $bitmap=New-Object Drawing.Bitmap($size,$size)
      $graphics=[Drawing.Graphics]::FromImage($bitmap)
      try {
        $graphics.InterpolationMode=[Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $graphics.DrawImage($source,0,0,$size,$size)
        $bitmap.Save((Join-Path $assets "Logo$size.png"),[Drawing.Imaging.ImageFormat]::Png)
      } finally { $graphics.Dispose(); $bitmap.Dispose() }
    }
  } finally { $source.Dispose() }
  $identity='28AE62C8.FurryXiyi.WinUIonWebGallery'
  $version="$($meta.version).$Revision"
  $publisherXml=[Security.SecurityElement]::Escape($Publisher)
  $manifest=@"
<?xml version="1.0" encoding="utf-8"?>
<Package xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
 xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"
 xmlns:desktop="http://schemas.microsoft.com/appx/manifest/desktop/windows10"
 xmlns:com="http://schemas.microsoft.com/appx/manifest/com/windows10"
 xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
 IgnorableNamespaces="uap desktop com rescap">
 <Identity Name="$identity" Publisher="$publisherXml" Version="$version" ProcessorArchitecture="$Arch" />
 <Properties><DisplayName>ms-resource:AppDisplayName</DisplayName><PublisherDisplayName>惜忆想睡觉</PublisherDisplayName><Logo>assets\Logo50.png</Logo></Properties>
 <Dependencies><TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.19041.0" MaxVersionTested="10.0.26100.0" /></Dependencies>
 <Resources><Resource Language="en-US"/><Resource Language="zh-CN"/></Resources>
 <Applications><Application Id="Gallery" Executable="$exe" EntryPoint="Windows.FullTrustApplication">
  <uap:VisualElements DisplayName="ms-resource:AppDisplayName" Description="ms-resource:AppDisplayName" BackgroundColor="transparent" Square150x150Logo="assets\Logo150.png" Square44x44Logo="assets\Logo44.png"/>
  <Extensions>
   <desktop:Extension Category="windows.toastNotificationActivation"><desktop:ToastNotificationActivation ToastActivatorCLSID="D69DE4EA-8CE9-48FA-907B-408C5726193C"/></desktop:Extension>
   <com:Extension Category="windows.comServer"><com:ComServer><com:ExeServer Executable="$exe" DisplayName="$name" Arguments="--toast-activated"><com:Class Id="D69DE4EA-8CE9-48FA-907B-408C5726193C"/></com:ExeServer></com:ComServer></com:Extension>
  </Extensions>
 </Application></Applications>
 <Capabilities>
  <Capability Name="internetClientServer"/>
  <rescap:Capability Name="runFullTrust"/>
  <DeviceCapability Name="microphone"/>
  <DeviceCapability Name="webcam"/>
 </Capabilities>
</Package>
"@
  # Compile both language strings into one PRI so the package identity stays the same.
  $makePri = Join-Path $kit.FullName 'x64/makepri.exe'
  if (!(Test-Path -LiteralPath $makePri)) { throw 'Windows SDK MakePri.exe was not found.' }
  $resourceConfig = Join-Path $output ('priconfig-'+[Guid]::NewGuid().ToString('N')+'.xml')
  & $makePri createconfig /cf $resourceConfig /dq en-US /o
  if ($LASTEXITCODE) { throw 'MakePri configuration failed.' }
  [xml]$cfg = Get-Content -LiteralPath $resourceConfig -Raw
  foreach ($node in @($cfg.SelectNodes('/resources/packaging'))) { [void]$node.ParentNode.RemoveChild($node) }
  $cfg.Save($resourceConfig)
  & $makePri new /pr (Join-Path $root 'assets/msix-strings') /cf $resourceConfig /in $identity /of (Join-Path $stage 'resources.pri') /o
  if ($LASTEXITCODE) { throw 'MakePri localization failed.' }
  $map=Join-Path $stage 'mapping.txt'
  [IO.File]::WriteAllText((Join-Path $stage 'AppxManifest.xml'),$manifest,[Text.UTF8Encoding]::new($false))
  $mapping=@('[Files]')
  foreach($folder in $unpacked,$stage) {
    foreach($file in Get-ChildItem -LiteralPath $folder -Recurse -File) {
      if ($file.FullName -eq $map){continue}
      $relative=$file.FullName.Substring($folder.Length+1)
      $mapping+=('"'+$file.FullName+'" "'+$relative+'"')
    }
  }
  [IO.File]::WriteAllLines($map,[string[]]$mapping,[Text.UnicodeEncoding]::new($false,$true))
  $msix=Join-Path $output "$name $version $Arch.msix"
  & (Join-Path $kit.FullName 'x64/makeappx.exe') pack /f $map /p $msix /o
  if($LASTEXITCODE){throw 'MSIX packaging failed.'}
  if($CertificatePath){
    & (Join-Path $kit.FullName 'x64/signtool.exe') sign /fd SHA256 /f $CertificatePath $msix
    if($LASTEXITCODE){ throw 'MSIX signing failed.' }
  } elseif($CertificateThumbprint){
    & (Join-Path $kit.FullName 'x64/signtool.exe') sign /fd SHA256 /sha1 $CertificateThumbprint $msix
    if($LASTEXITCODE){throw 'MSIX signing failed.'}
  }
  Write-Output $msix
} finally { Pop-Location }
