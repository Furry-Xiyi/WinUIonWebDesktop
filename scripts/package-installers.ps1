
param(
  [Parameter(Mandatory)][string]$CertificatePath,
  [ValidateRange(0,65535)][int]$Revision=0,
  [ValidateSet('x64','arm64')][string]$Arch='x64',
  [switch]$KeepPreviousUntilInstalled
)
$ErrorActionPreference='Stop'
$root=(Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$release=Join-Path $root 'release'
if (!(Test-Path -LiteralPath $release)) { [void][IO.Directory]::CreateDirectory($release) }
$release=(Resolve-Path -LiteralPath $release).Path
$prefix=$release+[IO.Path]::DirectorySeparatorChar
$version=(Get-Content -Encoding UTF8 -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version + ".$Revision"
$name='WinUI on Web Gallery'
$out=Join-Path $release $version
$scratch=Join-Path $release ('_staging-'+[Guid]::NewGuid().ToString('N'))
if(Test-Path -LiteralPath $out){throw "Output already exists: $out"}

Push-Location -LiteralPath $root
try {
  node.exe scripts/stage-gallery.cjs
  if($LASTEXITCODE){throw 'Gallery staging failed.'}

  $builder='node_modules/electron-builder/out/cli/cli.js'
  node.exe $builder --win --dir "--$Arch" --publish never "--config.directories.output=$scratch" "--config.buildNumber=$Revision" "--config.buildVersion=$version" '--config.electronDist=node_modules/electron/dist'
  if($LASTEXITCODE){throw 'Unpacked desktop build failed.'}
  $unpacked=Join-Path $scratch $(if($Arch -eq 'x64'){'win-unpacked'}else{'win-arm64-unpacked'})
  $setupName="$name Setup $version $Arch.exe"
  node.exe $builder --win nsis "--$Arch" --publish never --prepackaged $unpacked "--config.directories.output=$scratch" "--config.buildNumber=$Revision" "--config.buildVersion=$version" "--config.artifactName=$setupName"
  if($LASTEXITCODE){throw 'Setup.exe build failed.'}

  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/package-msix.ps1 -OutputDirectory $scratch -Revision $Revision -Arch $Arch -CertificatePath $CertificatePath -SkipBuild
  if($LASTEXITCODE){throw 'Signed MSIX build failed.'}
  $msixName="$name $version $Arch.msix"
  $setup=Join-Path $scratch $setupName
  $msix=Join-Path $scratch $msixName
  if (!(Test-Path -LiteralPath $setup -PathType Leaf) -or !(Test-Path -LiteralPath $msix -PathType Leaf)){throw 'Expected two installer files.'}

  $sdk=(Get-ItemProperty 'HKLM:/SOFTWARE/WOW6432Node/Microsoft/Windows Kits/Installed Roots').KitsRoot10
  $kit=Get-ChildItem -LiteralPath (Join-Path $sdk 'bin') -Directory |
    Where-Object { $_.Name -match '^[0-9]+\.' -and (Test-Path -LiteralPath (Join-Path $_.FullName 'x64/signtool.exe')) } |
    Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1
  if(!$kit){throw 'Windows SDK SignTool not found.'}
  & (Join-Path $kit.FullName 'x64/signtool.exe') verify /pa $msix
  if($LASTEXITCODE){throw 'Signed MSIX validation failed.'}

  [void][IO.Directory]::CreateDirectory($out)
  Copy-Item -LiteralPath $setup,$msix -Destination $out -ErrorAction Stop
  Get-ChildItem -LiteralPath $out -File | Select-Object Name,Length

  if (!$KeepPreviousUntilInstalled) {
    foreach ($previous in Get-ChildItem -LiteralPath $release -Directory) {
      if ($previous.Name -notmatch '^\d+\.\d+\.\d+\.\d+$' -or [version]$previous.Name -ge [version]$version) { continue }
      if ($previous.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
      $prior=(Resolve-Path -LiteralPath $previous.FullName).Path
      if ([IO.Path]::GetDirectoryName($prior) -ne $release) { throw 'Refusing to remove an output outside release.' }
      $entries=@(Get-ChildItem -LiteralPath $prior -Force)
      if ($entries.Count -ne 2 -or @($entries | Where-Object {
        $_.PSIsContainer -or ($_.Attributes -band [IO.FileAttributes]::ReparsePoint)
      }).Count) { continue }
      $priorName=[regex]::Escape($previous.Name)
      $setupFile=$entries | Where-Object Name -Match ('^WinUI on Web Gallery Setup '+$priorName+' (x64|arm64)\.exe$')
      $msixFile=$entries | Where-Object Name -Match ('^WinUI on Web Gallery '+$priorName+' (x64|arm64)\.msix$')
      if (!$setupFile -or !$msixFile) { continue }
      Remove-Item -LiteralPath $setupFile.FullName,$msixFile.FullName
      Remove-Item -LiteralPath $prior
    }
  }
} finally {
  Pop-Location
  if (Test-Path -LiteralPath $scratch) {
    $resolved=(Resolve-Path -LiteralPath $scratch).Path
    if(!$resolved.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase) -or
       (Split-Path $resolved -Leaf) -notmatch '^_staging-[a-f0-9]{32}$' -or
       ((Get-Item -LiteralPath $resolved).Attributes -band [IO.FileAttributes]::ReparsePoint)){
      throw 'Refusing to delete a path outside this packaging stage.'
    }
    Remove-Item -LiteralPath $resolved -Recurse -Force
  }
}
